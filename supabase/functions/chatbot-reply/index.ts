import {
  AssistantReplyError,
  buildSystemInstruction,
  chronologicalWindow,
  hasUnansweredPatientMessage,
  HISTORY_LIMIT,
  hostedPromptFromConfig,
  toConversationInput,
} from '../_shared/assistant.ts'
import {
  ASSISTANT_SWITCH_FUNCTION,
  readAssistantSwitch,
} from '../_shared/assistant-switch.ts'
import { AuthError, callerClient, requireCaller, serviceClient } from '../_shared/auth.ts'
import { loadClinicPrompt, PROMPT_KEY, type PromptStore } from '../_shared/clinic-prompt.ts'
import { handlePreflight, jsonResponse } from '../_shared/cors.ts'
import {
  CRITICAL_ALERT_MESSAGE,
  type CriticalEscalationStore,
  EscalationError,
  escalateCriticalConcern,
} from '../_shared/critical-escalation.ts'
import {
  ProviderError,
  ProviderReplyError,
  type ProviderTimings,
  requestOpenAIReply,
} from '../_shared/openai-call.ts'
import {
  type ConversationRow,
  contextStates,
  loadPatientContext,
  parseReplyRequest,
  type PatientContext,
  renderPatientContext,
  resolveConversationPatient,
  topicsForQuestion,
} from '../_shared/patient-context.ts'
import { patientRecordStore, type RecordClient } from '../_shared/patient-record-store.ts'
import { clinicForRecords, recordsForInstruction } from '../_shared/demo-label.ts'
import {
  ReplyIdConflictError,
  replyIdFor,
  saveReplyOnce,
} from '../_shared/reply-once.ts'
import {
  codeForStatus,
  DB_TIMEOUT_MS,
  providerDeadlineMs,
  type ReplyErrorCode,
  type ReplyLogEntry,
  replyLogLine,
  type ReplyPhase,
} from '../_shared/reply-outcome.ts'
import {
  answerOrRequestReview,
  requestReview,
  reviewFailureLogLine,
  reviewMessageFor,
  type ReviewRequestStore,
} from '../_shared/escalation.ts'

/**
 * Recovery guidance assistant - modules 8.1, 8.2 and 8.3.
 *
 * Provider: OpenAI, Responses API, through the official SDK
 * (_shared/openai-call.ts). The browser never calls OpenAI. Three separate
 * reasons force that, and only the first is about the key:
 *
 *   - the provider credential must not ship in a client bundle;
 *   - module 8.7 lets an administrator set the system prompt, and a prompt
 *     the client supplies is one the client can replace - including the
 *     safety half of it;
 *   - module 8.2 requires critical-concern detection to raise a doctor
 *     alert, and a check performed in the patient's browser is a check the
 *     patient's browser can skip.
 *
 * Order of operations matters here. The caller is authenticated, then the
 * conversation is proved to be theirs, and only then is anything sent to the
 * provider. Building the request earlier would mean a failed authorisation
 * had already leaked the transcript.
 *
 * If OpenAI is unconfigured, unreachable, rate limited, slow, or returns
 * something that does not satisfy the schema, this returns an error status
 * and the UI says the assistant is unavailable. The patient's own message is
 * already persisted by then and is never lost, and their doctor is asked to
 * review the conversation (see _shared/escalation.ts). It never falls back
 * to a canned or partial reply.
 *
 * A reply that raises a critical concern is escalated - the conversation
 * flagged, the doctor alerted - BEFORE it is saved, and is saved only once
 * that has succeeded (_shared/critical-escalation.ts). A saved reply ends
 * every retry, so escalating afterwards could lose a concern for good. When
 * the escalation itself fails, the review request says a concern was
 * detected, not that the assistant could not answer.
 *
 * Time: one budget for the whole request (_shared/reply-outcome.ts). Every
 * database call has its own deadline, and OpenAI is given what is left of
 * the budget, at most PROVIDER_TIMEOUT_MS, covering its headers and its body.
 *
 * Each clinic writes its own guidance (migration 31): the prompt is the
 * patient's clinic's, and the built-in guidance when that cannot be read.
 *
 * The assistant can be switched off for the platform or for a clinic
 * (migration 38): asked right after the conversation is proved the caller's,
 * and refused with `disabled` before any of it is read.
 *
 * Patient records (_shared/patient-context.ts): when the patient's latest
 * question is about their medicines, appointments, treatment plan or recovery
 * roadmap, those records are read and attached to the system instruction.
 * They are read with the PATIENT'S OWN token (`callerClient`), not the
 * service key, so Row Level Security applies to every row exactly as in the
 * app, and every query is also filtered by - and every row checked against -
 * the patient id of the conversation proved theirs. Nothing in the request
 * body can name a patient. Only the state of each kind of record is logged.
 *
 * Configuration (Supabase secrets; never sent to the browser):
 *   OPENAI_API_KEY         required
 *   OPENAI_MODEL           required - the model every request names
 *   OPENAI_HOSTED_PROMPT_ENABLED  optional - "true" to use the hosted prompt;
 *                          anything else, or unset, means none
 *   OPENAI_PROMPT_ID       optional - the hosted prompt, used only when enabled
 *   OPENAI_PROMPT_VERSION  required with it - the reviewed version, pinned
 * Every instruction the assistant follows is assembled here, in code
 * (_shared/assistant.ts). The hosted prompt is an addition, never a
 * dependency: without it, or when OpenAI refuses it, the request is answered
 * from the code's instructions alone (_shared/openai-call.ts).
 *
 * Deploy:
 *   supabase functions deploy chatbot-reply
 */

/** A row of `chat_message`, as `select('*')` returns it. */
type ChatMessageRow = {
  chat_message_id: string
  chat_session_id: string
  chat_message_role: string | null
  chat_message_content: string
  chat_message_created_at: string
}

/** The columns of `chat_message` the history query reads. */
type HistoryRow = {
  chat_message_id: string
  chat_message_role: string | null
  chat_message_content: string | null
  chat_message_created_at: string
}

/**
 * A refusal or failure, with the code the browser uses to tell the patient
 * what happened and whether trying again can help (`_shared/reply-outcome.ts`).
 */
class ReplyError extends AuthError {
  readonly code: ReplyErrorCode

  constructor(message: string, status: number, code: ReplyErrorCode) {
    super(message, status)
    this.code = code
  }
}

/** A fresh deadline for one database call. */
const dbDeadline = () => AbortSignal.timeout(DB_TIMEOUT_MS)

type Admin = ReturnType<typeof serviceClient>

/**
 * The database side of the prompt lookup (_shared/clinic-prompt.ts): the
 * patient's doctor's clinic, and that clinic's prompt. With the service key,
 * since a patient cannot read settings; every query names the clinic.
 */
function promptStore(admin: Admin): PromptStore {
  return {
    async clinicOfDoctor(docId) {
      const { data, error } = await admin
        .from('doctor')
        .select('clinic_id')
        .eq('doc_id', docId)
        .abortSignal(dbDeadline())
        .maybeSingle()
      if (error) throw new Error(error.message)
      return (data?.clinic_id as string | null | undefined) ?? null
    },
    async clinicPrompt(clinicId) {
      const { data, error } = await admin
        .from('system_setting')
        .select('system_setting_value')
        .eq('clinic_id', clinicId)
        .eq('system_setting_key', PROMPT_KEY)
        .abortSignal(dbDeadline())
        .maybeSingle()
      if (error) throw new Error(error.message)
      return (data?.system_setting_value as string | null | undefined) ?? null
    },
  }
}

/**
 * The database side of a review request (_shared/escalation.ts), for one
 * conversation and the patient's assigned doctor. Written with the service
 * key, like every other write here. A deactivated doctor is not asked, and
 * nobody is asked in their place (`requestReview`).
 */
function reviewStore(admin: Admin, docId: string, chatSessionId: string): ReviewRequestStore {
  return {
    async assignedDoctorUserId() {
      const { data, error } = await admin
        .from('doctor')
        .select('user_id, doc_is_active')
        .eq('doc_id', docId)
        .abortSignal(dbDeadline())
        .maybeSingle()
      if (error) throw error
      return data?.doc_is_active ? (data.user_id as string) : null
    },
    async hasUnreadReviewRequest(doctorUserId, message) {
      const { data, error } = await admin
        .from('notification')
        .select('notification_id')
        .eq('user_id', doctorUserId)
        .eq('chat_session_id', chatSessionId)
        .eq('notification_type', 'chat_critical')
        .eq('notification_message', message)
        .eq('notification_is_read', false)
        .limit(1)
        .abortSignal(dbDeadline())
      if (error) throw error
      return (data?.length ?? 0) > 0
    },
    async insertReviewRequest(doctorUserId, message) {
      const { error } = await admin
        .from('notification')
        .insert({
          user_id: doctorUserId,
          chat_session_id: chatSessionId,
          // The chat alert type, so it opens the conversation like one does
          // (module 8.5). One of two fixed messages: that a reply is missing,
          // or that a concern was detected and its escalation failed. Nothing
          // is flagged here either way.
          notification_type: 'chat_critical',
          notification_message: message,
        })
        .abortSignal(dbDeadline())
      if (error) throw error
    },
  }
}

/**
 * The database side of critical-concern escalation
 * (_shared/critical-escalation.ts). Every step throws on failure, so a
 * concern is either fully escalated or the reply is not saved.
 */
function criticalStore(admin: Admin, docId: string, chatSessionId: string): CriticalEscalationStore {
  return {
    async flagConversation(summary) {
      const { error } = await admin
        .from('chat_session')
        .update({ chat_session_has_critical_flag: true, chat_session_summary: summary })
        .eq('chat_session_id', chatSessionId)
        .abortSignal(dbDeadline())
      if (error) throw error
    },
    async doctorUserId() {
      const { data, error } = await admin
        .from('doctor')
        .select('user_id')
        .eq('doc_id', docId)
        .abortSignal(dbDeadline())
        .maybeSingle()
      if (error) throw error
      return (data?.user_id as string | null | undefined) ?? null
    },
    async hasConcernAlertSince(doctorUserId, since) {
      let query = admin
        .from('notification')
        .select('notification_id')
        .eq('user_id', doctorUserId)
        .eq('chat_session_id', chatSessionId)
        .eq('notification_type', 'chat_critical')
        .eq('notification_message', CRITICAL_ALERT_MESSAGE)
      if (since) query = query.gte('notification_created_at', since)
      const { data, error } = await query.limit(1).abortSignal(dbDeadline())
      if (error) throw error
      return (data?.length ?? 0) > 0
    },
    async insertConcernAlert(doctorUserId) {
      // No clinical detail: the doctor opens the conversation, and an
      // administrator must not learn anything from a notification row.
      const { error } = await admin
        .from('notification')
        .insert({
          user_id: doctorUserId,
          chat_session_id: chatSessionId,
          notification_type: 'chat_critical',
          notification_message: CRITICAL_ALERT_MESSAGE,
        })
        .abortSignal(dbDeadline())
      if (error) throw error
    },
  }
}

Deno.serve(async (request) => {
  const preflight = handlePreflight(request)
  if (preflight) return preflight

  const origin = request.headers.get('origin')
  const requestId = crypto.randomUUID()
  const startedAt = Date.now()

  // What is known about this request for its one log line: timings, sizes
  // and statuses - never what was asked or answered.
  const phases: Partial<Record<ReplyPhase, number | null>> = {}
  const facts: Omit<ReplyLogEntry, 'requestId' | 'status' | 'code' | 'durationMs' | 'phases'> = {
    model: Deno.env.get('OPENAI_MODEL')?.trim(),
  }
  const timed = async <T>(phase: ReplyPhase, run: () => Promise<T>): Promise<T> => {
    const from = Date.now()
    try {
      return await run()
    } finally {
      phases[phase] = Date.now() - from
    }
  }
  const recordProvider = (timings: ProviderTimings) => {
    phases.provider_headers = timings.headersMs
    phases.provider_body = timings.bodyMs
    phases.validation = timings.validationMs
  }

  const respond = (body: Record<string, unknown>, status: number, code: ReplyErrorCode | null) => {
    console.log(
      replyLogLine({
        requestId,
        status,
        code,
        durationMs: Date.now() - startedAt,
        phases,
        ...facts,
      }),
    )
    return jsonResponse(code ? { ...body, code } : body, status, origin)
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405, origin)
  }

  const admin = serviceClient()

  try {
    // 1. Who is calling. Verified against Supabase Auth, never taken from the
    //    request body.
    const caller = await timed('auth', () => requireCaller(request))
    // The conversation id is the only thing read from the body. A patient id
    // or anything else the browser adds is ignored (parseReplyRequest).
    let requestBody: unknown
    try {
      requestBody = await request.json()
    } catch {
      throw new AuthError('chatSessionId is required', 400)
    }
    const { chatSessionId } = parseReplyRequest(requestBody)

    // 2. Is this conversation theirs. Without this check any patient could
    //    pass another patient's session id and read that transcript back
    //    through the model's reply.
    const { data: session, error: sessionError } = await timed('ownership', async () =>
      await admin
        .from('chat_session')
        .select(
          'chat_session_id, pat_id, ' +
            'patient!inner ( pat_id, user_id, doc_id, pat_care_status, pat_care_discharged_at )',
        )
        .eq('chat_session_id', chatSessionId)
        .abortSignal(dbDeadline())
        .maybeSingle(),
    )

    if (sessionError) throw new AuthError('Could not load the conversation', 500)

    // A patient, and this conversation's patient - or refused. The patient id
    // every later query uses comes from here and nowhere else.
    const patient = resolveConversationPatient(
      caller,
      (session ?? null) as unknown as ConversationRow | null,
    )

    // 2a. A discharged patient's chat is read-only (migration 75). The
    //     database refuses their new messages; this refuses a reply to one
    //     sent before the discharge, since this function writes as the
    //     service role.
    if (patient.careStatus === 'discharged') {
      throw new ReplyError('Your care has ended, so the guidance chat is read-only.', 403, 'not_allowed')
    }

    // 2b. Is the assistant switched on - for the platform, and for this
    //     patient's clinic (migration 38). Asked before anything of the
    //     conversation is read, and so before the provider is called. Only an
    //     explicit yes goes ahead; an answer that cannot be read - including
    //     one that ran out of time - is treated as no.
    const assistantSwitch = readAssistantSwitch(
      await timed('switch', async () =>
        await admin
          .rpc(ASSISTANT_SWITCH_FUNCTION, { target_doc_id: patient.docId })
          .abortSignal(dbDeadline()),
      ),
    )
    if (assistantSwitch === 'off') {
      throw new ReplyError('The guidance assistant is turned off.', 403, 'disabled')
    }
    if (assistantSwitch === 'unknown') {
      throw new ReplyError('The guidance assistant is unavailable.', 503, 'unavailable')
    }

    // 3. Only now is any content read, and only this conversation's: its
    //    newest HISTORY_LIMIT messages, newest first so the limit keeps the
    //    end of the conversation, then put back in order. The id breaks ties
    //    between identical timestamps, so the window is the same every time.
    const { data: historyRows, error: historyError } = await timed('history', async () =>
      await admin
        .from('chat_message')
        .select('chat_message_id, chat_message_role, chat_message_content, chat_message_created_at')
        .eq('chat_session_id', chatSessionId)
        .order('chat_message_created_at', { ascending: false })
        .order('chat_message_id', { ascending: false })
        .limit(HISTORY_LIMIT)
        .abortSignal(dbDeadline()),
    )

    if (historyError) throw new AuthError('Could not load the conversation', 500)
    const newestFirst = (historyRows ?? []) as HistoryRow[]
    if (newestFirst.length === 0) {
      throw new ReplyError('There is nothing to reply to', 400, 'bad_request')
    }
    facts.historyMessages = newestFirst.length
    const history = chronologicalWindow(newestFirst)

    // `toConversationInput` is the data-minimisation boundary: it takes the
    // role and the text off each row and drops everything else, so the
    // provider receives this conversation and no other patient data at all.
    const turns = toConversationInput(history)
    if (!hasUnansweredPatientMessage(turns)) {
      // The latest message already has its reply - typically a retry after a
      // reply that was saved but never reached the browser. Not a failure.
      throw new ReplyError('There is nothing to reply to', 400, 'already_answered')
    }

    // The message being answered: the newest, which is the patient's. Its id
    // decides the reply's id (_shared/reply-once.ts). It never reaches the
    // provider - `toConversationInput` above passes on role and text only.
    const answering = newestFirst[0]!.chat_message_id

    // When the conversation was last answered - server time, since only this
    // function writes assistant messages. Escalation sends at most one alert
    // per unanswered stretch after it (_shared/critical-escalation.ts).
    const latestReplyAt =
      newestFirst.find((row) => row.chat_message_role === 'assistant')?.chat_message_created_at ??
      null

    // 4. From here the patient is owed an answer: their message is saved and
    //    nobody has replied. If the assistant cannot give one - for any
    //    reason, from an unconfigured key to a reply whose escalation or save
    //    fails - their doctor is asked to review the conversation, and the
    //    patient still gets the failure, never a stand-in reply. What the
    //    doctor is asked with depends on the failure (`reviewMessageFor`).
    //
    //    Configuration is checked in here rather than at the top of the
    //    handler, so that an unconfigured deployment still answers "not
    //    yours" to a caller reaching for someone else's conversation.
    const { parsed, inserted, answeredElsewhere, critical } = await answerOrRequestReview(
      async () => {
        // The patient's clinic's guidance; the built-in one if it cannot be
        // read. The clinic comes from the conversation proved theirs above.
        const prompt = await timed('prompt', () => loadClinicPrompt(promptStore(admin), patient.docId))

        // The patient's own records, only the kinds the question is about,
        // read as the patient (see the header). Never throws: a kind that
        // cannot be read is marked unavailable, not missing.
        const topics = topicsForQuestion(
          newestFirst
            .filter((row) => row.chat_message_role === 'patient')
            .map((row) => row.chat_message_content ?? ''),
        )
        let records: PatientContext | null = null
        // The patient's clinic, from their doctor (never from the request):
        // RecoverEase Clinic's demo records are read without their label
        // (_shared/demo-label.ts). Unknown on failure, which keeps the text.
        let clinicId: string | null = null
        if (topics.size > 0) {
          clinicId = await clinicForRecords(promptStore(admin), patient.docId)
          const asPatient = callerClient(request) as unknown as RecordClient
          records = await timed('context', () =>
            loadPatientContext({
              store: patientRecordStore(asPatient, patient.patId, patient.docId, dbDeadline, clinicId),
              topics,
              patient,
              now: new Date(),
            }),
          )
        }
        facts.recordSections = contextStates(records)

        // Clinic guidance, then the safety rules, then the record rules, then
        // the records: all from code, whether or not a hosted prompt is set.
        const instructions = buildSystemInstruction(
          prompt,
          records ? recordsForInstruction(clinicId, renderPatientContext(records)) : null,
        )

        // One deadline for the whole exchange, any retry without the hosted
        // prompt included: what is left of the request's budget, at most
        // PROVIDER_TIMEOUT_MS.
        let outcome: Awaited<ReturnType<typeof requestOpenAIReply>>
        try {
          outcome = await requestOpenAIReply({
            apiKey: Deno.env.get('OPENAI_API_KEY'),
            model: Deno.env.get('OPENAI_MODEL'),
            instructions,
            turns,
            // Off unless deliberately switched on with a pinned version.
            hostedPrompt: hostedPromptFromConfig((name) => Deno.env.get(name)),
            timeoutMs: providerDeadlineMs(Date.now() - startedAt),
          })
        } catch (error) {
          if (error instanceof ProviderError) {
            recordProvider(error.timings)
            facts.providerStatus = error.providerStatus
            throw new ReplyError(error.message, error.status, error.code)
          }
          if (error instanceof ProviderReplyError) {
            recordProvider(error.timings)
            facts.providerStatus = error.providerStatus
            facts.responseBytes = error.responseBytes
          }
          throw error
        }
        recordProvider(outcome.timings)
        facts.providerStatus = outcome.providerStatus
        facts.responseBytes = outcome.responseBytes
        facts.requestBytes = outcome.requestBytes
        facts.hostedPrompt = outcome.usedHostedPrompt
        const parsed = outcome.reply

        // Modules 8.2 and 8.3, before the reply is saved: a concern is flagged
        // and its alert written, or the reply is not saved at all.
        let escalation: Awaited<ReturnType<typeof escalateCriticalConcern>>
        try {
          escalation = await timed('escalation', () =>
            escalateCriticalConcern(
              criticalStore(admin, patient.docId, chatSessionId),
              parsed,
              latestReplyAt,
            ),
          )
        } catch (error) {
          if (error instanceof EscalationError) {
            facts.escalationStep = error.step
            console.error(JSON.stringify({ event: 'critical_escalation_failed', step: error.step }))
          }
          // Passed on as it is: the review request below tells the doctor a
          // concern was detected because this is an EscalationError, and the
          // handler's catch turns it into the patient's response.
          throw error
        }

        // One reply per question, enforced by the database rather than by a
        // check a concurrent request could slip past: the reply is saved
        // under an id derived from the message it answers, so a second reply
        // to the same message collides on the primary key and adopts the
        // first instead of being saved beside it (_shared/reply-once.ts).
        const replyId = await replyIdFor(
          answering,
          Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
        )
        let saved: Awaited<ReturnType<typeof saveReplyOnce<ChatMessageRow>>>
        try {
          saved = await timed('persistence', () =>
            saveReplyOnce<ChatMessageRow>(
              {
                async insert() {
                  const { data, error: insertError } = await admin
                    .from('chat_message')
                    .insert({
                      chat_message_id: replyId,
                      chat_session_id: chatSessionId,
                      chat_message_role: 'assistant',
                      chat_message_content: parsed.message,
                    })
                    .select()
                    .abortSignal(dbDeadline())
                    .single()

                  // 23505: the id is taken - the reply has already been saved.
                  if (insertError?.code === '23505') return { duplicate: true }
                  if (insertError) {
                    // The code only: the database's wording is not for a log
                    // line a patient's data could end up beside.
                    console.error(
                      JSON.stringify({ event: 'reply_save_failed', db_code: insertError.code ?? null }),
                    )
                    throw new ReplyError(
                      "The guidance assistant's reply could not be saved.",
                      500,
                      'save_failed',
                    )
                  }
                  return { row: data as ChatMessageRow }
                },
                async find() {
                  const { data, error } = await admin
                    .from('chat_message')
                    .select('*')
                    .eq('chat_message_id', replyId)
                    .abortSignal(dbDeadline())
                    .maybeSingle()
                  if (error) {
                    throw new ReplyError(
                      "The guidance assistant's reply could not be saved.",
                      500,
                      'save_failed',
                    )
                  }
                  return (data as ChatMessageRow | null) ?? null
                },
              },
              chatSessionId,
            ),
          )
        } catch (error) {
          if (!(error instanceof ReplyIdConflictError)) throw error
          console.error(JSON.stringify({ event: 'reply_id_conflict' }))
          throw new ReplyError(
            "The guidance assistant's reply could not be saved.",
            500,
            'save_failed',
          )
        }

        return {
          parsed,
          inserted: saved.row,
          answeredElsewhere: !saved.savedHere,
          critical: escalation !== 'not_critical',
        }
      },
      (error) => requestReview(reviewStore(admin, patient.docId, chatSessionId), reviewMessageFor(error)),
      (error) => console.error(reviewFailureLogLine(error, facts.escalationStep)),
      (line) => console.error(line),
    )

    // Another request saved its reply first; that reply is the one shown,
    // and that request escalated it if it needed escalating.
    if (answeredElsewhere) {
      return respond({ message: inserted, raisedCriticalConcern: false }, 200, null)
    }

    return respond(
      {
        message: inserted,
        raisedCriticalConcern: critical,
        safetyLevel: parsed.safety_level,
        shouldContactProvider: parsed.should_contact_provider,
      },
      200,
      null,
    )
  } catch (error) {
    if (error instanceof AuthError) {
      return respond(
        { error: error.message },
        error.status,
        error instanceof ReplyError ? error.code : codeForStatus(error.status),
      )
    }

    if (error instanceof EscalationError) {
      // A concern was detected and could not be fully escalated, so the reply
      // was not saved. The patient is told what they were told before - the
      // assistant is unavailable - and can ask again.
      return respond(
        { error: 'The guidance assistant is unavailable.' },
        503,
        'escalation_failed',
      )
    }

    if (error instanceof AssistantReplyError) {
      // The model answered but not in a shape we can trust. Saying nothing is
      // the safe outcome; a half-parsed reply is not something to show a
      // recovering patient.
      return respond(
        { error: 'The guidance assistant could not produce a usable reply.' },
        502,
        'invalid_reply',
      )
    }

    console.error(
      JSON.stringify({
        event: 'chatbot_reply_failed',
        error: error instanceof Error ? error.name : 'unknown',
      }),
    )
    return respond(
      { error: 'The guidance assistant is unavailable.' },
      503,
      'unavailable',
    )
  }
})
