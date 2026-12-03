import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * Migration 75 makes a discharged patient's guidance chat read-only in the
 * database. The reply function writes as the service role, which that guard
 * does not stop, so it must refuse a discharged patient itself - before it
 * reads the transcript or calls the provider, and so before it writes a reply.
 */
const source = () => readFile(join(process.cwd(), 'supabase/functions/chatbot-reply/index.ts'), 'utf8')

describe('chatbot-reply for a discharged patient', () => {
  it('refuses once the patient is known, before the transcript is read or the provider called', async () => {
    const code = await source()
    const handler = code.indexOf('Deno.serve(')
    const ownership = code.indexOf('resolveConversationPatient(', handler)
    const refusal = code.indexOf("patient.careStatus === 'discharged'", handler)
    const transcript = code.indexOf(".from('chat_message')", handler)
    const provider = code.indexOf('requestOpenAIReply({', handler)

    expect(refusal).toBeGreaterThan(ownership)
    expect(refusal).toBeLessThan(transcript)
    expect(refusal).toBeLessThan(provider)
    expect(code.slice(refusal, refusal + 300)).toMatch(/throw new ReplyError\([^)]*403, 'not_allowed'\)/)
  })
})
