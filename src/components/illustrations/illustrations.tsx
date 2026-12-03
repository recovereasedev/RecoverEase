import type { ReactNode, SVGProps } from 'react'

import { cn } from '@/lib/utils'

/**
 * RecoverEase's illustration set (the CEO design, page 2): one flat-vector
 * style across the app.
 *
 * - **Style:** a 3px navy outline with round caps and joins, flat fills from the
 *   illustration palette below, a soft circle backdrop, adult proportions,
 *   calm faces.
 * - **Never:** photos, 3D, mascots, red, needles or hospital scenes.
 * - **Where:** banners and empty states only, never on a dense data screen.
 *
 * Each subject is decorative by default (`aria-hidden`), because the text
 * beside it says the same thing. Pass `title` only where the picture adds
 * meaning; it then becomes an image with that name.
 *
 * The backdrop and skin tones are CSS variables, so the dark theme can deepen
 * the backdrop (`--illo-backdrop`) without a second set of drawings.
 */

const C = {
  outline: '#0F2747',
  blue: '#2563EB',
  cyan: '#38BDF8',
  teal: '#14B8A6',
  aqua: '#5EEAD4',
  mint: '#8BE0CF',
  sky: '#BFE0FA',
  skin: '#F2C09A',
  skinShade: '#E3A57B',
  skinDeep: '#B9805A',
  hair: '#2A3358',
  coat: '#FFFFFF',
} as const

const BACKDROP = 'var(--illo-backdrop, #DCEBFC)'
const BACKDROP_MINT = 'var(--illo-backdrop-mint, #DDF5EF)'

type IllustrationProps = Omit<SVGProps<SVGSVGElement>, 'children'> & {
  /** Names the picture for assistive technology; omit when it is decorative. */
  title?: string
}

/** Shared frame: 200×160, outline stroke defaults, a11y. */
function Frame({
  title,
  className,
  children,
  ...props
}: IllustrationProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 200 160"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      stroke={C.outline}
      strokeWidth={3}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('h-auto w-full', className)}
      {...(title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true })}
      focusable="false"
      {...props}
    >
      {title ? <title>{title}</title> : null}
      {children}
    </svg>
  )
}

/* ---- Shared parts ------------------------------------------------------ */

/** A head and shoulders in a coat, at (x, y) = top of the head's centre. */
function DoctorFigure({ x, y, scale = 1 }: { x: number; y: number; scale?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      {/* coat and shirt */}
      <path d="M-46 88 C-46 62 -30 50 0 50 C30 50 46 62 46 88" fill={C.coat} />
      <path d="M-12 51 L0 70 L12 51 Z" fill={C.teal} />
      <path d="M-12 51 L-4 88 M12 51 L4 88" />
      {/* stethoscope */}
      <path d="M-14 56 C-20 70 -12 80 -2 80" />
      <circle cx="2" cy="80" r="5" fill={C.sky} />
      {/* badge */}
      <circle cx="28" cy="72" r="7" fill={C.blue} />
      <path d="M28 68.5 V75.5 M24.5 72 H31.5" stroke={C.coat} strokeWidth={2.5} />
      {/* neck, head, ears */}
      <path d="M-7 40 V50 H7 V40" fill={C.skinShade} />
      <circle cx="-20" cy="20" r="6" fill={C.skin} />
      <circle cx="20" cy="20" r="6" fill={C.skin} />
      <ellipse cx="0" cy="18" rx="20" ry="23" fill={C.skin} />
      {/* hair */}
      <path d="M-20 14 C-22 -8 22 -8 20 14 C14 4 -14 4 -20 14 Z" fill={C.hair} />
      {/* face */}
      <circle cx="-7" cy="19" r="1.8" fill={C.outline} stroke="none" />
      <circle cx="7" cy="19" r="1.8" fill={C.outline} stroke="none" />
      <path d="M-6 28 C-2 32 2 32 6 28" />
    </g>
  )
}

/** A patient with long hair, resting, at (x, y) = top of the head's centre. */
function PatientFigure({
  x,
  y,
  scale = 1,
  skin = C.skinShade,
}: {
  x: number
  y: number
  scale?: number
  skin?: string
}) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      {/* hair behind */}
      <path d="M-24 18 C-26 -12 26 -12 24 18 L26 46 H-26 Z" fill={C.hair} />
      {/* body */}
      <path d="M-40 84 C-40 60 -24 50 0 50 C24 50 40 60 40 84" fill={C.blue} />
      <path d="M-7 40 V50 H7 V40" fill={skin} />
      <ellipse cx="0" cy="20" rx="19" ry="22" fill={skin} />
      <path d="M-19 14 C-14 0 14 0 19 14 C10 8 -6 6 -19 14 Z" fill={C.hair} />
      {/* calm closed-eye smile */}
      <path d="M-10 20 C-8 17 -5 17 -3 20 M3 20 C5 17 8 17 10 20" />
      <path d="M-5 29 C-2 32 2 32 5 29" />
    </g>
  )
}

/** A blanket across the bottom of a figure. */
function Blanket({ x, y, w }: { x: number; y: number; w: number }) {
  return (
    <path
      d={`M${x} ${y + 30} V${y + 6} C${x + w * 0.3} ${y - 4} ${x + w * 0.7} ${y + 8} ${x + w} ${y} V${y + 30}`}
      fill={C.mint}
    />
  )
}

/** A four-pane window, top-left of a home scene. */
function HomeWindow({ x, y }: { x: number; y: number }) {
  return (
    <g>
      <rect x={x} y={y} width="30" height="30" rx="3" fill={C.coat} />
      <path d={`M${x + 15} ${y} V${y + 30} M${x} ${y + 15} H${x + 30}`} />
    </g>
  )
}

/** The calendar used for appointments. */
function CalendarShape({ x, y, w = 56 }: { x: number; y: number; w?: number }) {
  const h = w * 0.82
  const dots = [0, 1, 2].flatMap((col) =>
    [0, 1].map((row) => ({
      cx: x + w * (0.27 + col * 0.23),
      cy: y + h * (0.55 + row * 0.22),
    })),
  )
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx="6" fill={C.coat} />
      <path d={`M${x} ${y + h * 0.3} H${x + w}`} />
      <path
        d={`M${x + 1.5} ${y + h * 0.3 - 1.5} V${y + 6} Q${x + 1.5} ${y + 1.5} ${x + 6} ${y + 1.5} H${x + w - 6} Q${x + w - 1.5} ${y + 1.5} ${x + w - 1.5} ${y + 6} V${y + h * 0.3 - 1.5} Z`}
        fill={C.blue}
        stroke="none"
      />
      <path d={`M${x + w * 0.3} ${y - 5} V${y + 6} M${x + w * 0.7} ${y - 5} V${y + 6}`} />
      {dots.map((dot) => (
        <circle key={`${dot.cx}-${dot.cy}`} cx={dot.cx} cy={dot.cy} r="2.6" fill={C.sky} stroke="none" />
      ))}
    </g>
  )
}

/* ---- The nine subjects -------------------------------------------------- */

/** Friendly doctor: the patient's welcome banner. */
export function FriendlyDoctorIllustration(props: IllustrationProps) {
  return (
    <Frame {...props}>
      <circle cx="100" cy="80" r="62" fill={BACKDROP} stroke="none" />
      <DoctorFigure x={100} y={44} />
    </Frame>
  )
}

/** Healthcare assistant: Guidance chat. Friendly, not a mascot. */
export function HealthcareAssistantIllustration(props: IllustrationProps) {
  return (
    <Frame {...props}>
      <circle cx="104" cy="82" r="60" fill={BACKDROP_MINT} stroke="none" />
      {/* speech bubble */}
      <path d="M30 28 H62 Q68 28 68 34 V46 Q68 52 62 52 H44 L36 60 V52 H30 Q24 52 24 46 V34 Q24 28 30 28 Z" fill={C.coat} />
      <circle cx="37" cy="40" r="2.4" fill={C.blue} stroke="none" />
      <circle cx="46" cy="40" r="2.4" fill={C.blue} stroke="none" />
      <circle cx="55" cy="40" r="2.4" fill={C.blue} stroke="none" />
      {/* antenna */}
      <path d="M104 26 V36" />
      <circle cx="104" cy="21" r="6" fill={C.coat} />
      <path d="M104 18 V24 M101 21 H107" stroke={C.teal} strokeWidth={2.5} />
      {/* body and arms */}
      <path d="M78 148 V112 Q78 100 90 100 H118 Q130 100 130 112 V148" fill={C.blue} />
      <path d="M104 112 V132 M94 122 H114" stroke={C.coat} strokeWidth={5} />
      <path d="M78 112 Q66 120 70 140" />
      <path d="M130 108 Q146 96 148 78" />
      <circle cx="149" cy="73" r="7" fill={C.coat} />
      {/* head */}
      <rect x="72" y="36" width="64" height="58" rx="22" fill={C.coat} />
      <rect x="66" y="56" width="8" height="18" rx="3" fill={C.teal} />
      <rect x="134" y="56" width="8" height="18" rx="3" fill={C.teal} />
      <rect x="82" y="47" width="44" height="36" rx="14" fill={C.hair} />
      <circle cx="95" cy="62" r="4" fill={C.aqua} stroke="none" />
      <circle cx="113" cy="62" r="4" fill={C.aqua} stroke="none" />
      <path d="M96 72 C101 76 107 76 112 72" stroke={C.aqua} />
    </Frame>
  )
}

/** Recovering at home: recovery and treatment plan. */
export function RecoveringAtHomeIllustration(props: IllustrationProps) {
  return (
    <Frame {...props}>
      <circle cx="104" cy="80" r="60" fill={BACKDROP} stroke="none" />
      <HomeWindow x={42} y={26} />
      <PatientFigure x={104} y={46} skin={C.skinShade} />
      {/* a warm mug */}
      <rect x="108" y="112" width="18" height="16" rx="3" fill={C.coat} />
      <path d="M126 116 Q132 116 132 121 Q132 126 126 126" />
      <circle cx="104" cy="122" r="5" fill={C.skinShade} />
      <Blanket x={60} y={122} w={92} />
    </Frame>
  )
}

/** Medicine: Medications. A bottle, a blister pack and a capsule. */
export function MedicineIllustration(props: IllustrationProps) {
  return (
    <Frame {...props}>
      <circle cx="100" cy="82" r="60" fill={BACKDROP} stroke="none" />
      <circle cx="58" cy="70" r="2.5" fill={C.blue} stroke="none" />
      <path d="M150 52 V64 M144 58 H156" stroke={C.teal} />
      <circle cx="146" cy="86" r="2.5" fill={C.teal} stroke="none" />
      {/* bottle */}
      <rect x="78" y="34" width="44" height="16" rx="5" fill={C.teal} />
      <path d="M88 38 V46 M96 38 V46 M104 38 V46 M112 38 V46" stroke={C.coat} strokeWidth={2} />
      <rect x="74" y="50" width="52" height="74" rx="10" fill={C.coat} />
      <rect x="74" y="66" width="52" height="34" fill={C.blue} />
      <path d="M100 74 V92 M91 83 H109" stroke={C.coat} strokeWidth={5} />
      {/* blister pack */}
      <rect x="44" y="104" width="44" height="30" rx="6" fill={C.coat} />
      <circle cx="56" cy="114" r="4.5" fill={C.sky} />
      <circle cx="66" cy="114" r="4.5" fill={C.sky} />
      <circle cx="76" cy="114" r="4.5" fill={C.sky} />
      <circle cx="56" cy="124" r="4.5" fill={C.sky} />
      <circle cx="66" cy="124" r="4.5" fill={C.sky} />
      <circle cx="76" cy="124" r="4.5" fill={C.sky} />
      {/* capsule */}
      <g transform="rotate(-35 140 120)">
        <rect x="122" y="112" width="38" height="16" rx="8" fill={C.coat} />
        <path d="M141 112 V128" />
        <path d="M141 113.5 H152 A6.5 6.5 0 0 1 152 126.5 H141 Z" fill={C.teal} stroke="none" />
      </g>
    </Frame>
  )
}

/** Recovery milestones: the roadmap. Done, current, next. */
export function RecoveryMilestonesIllustration(props: IllustrationProps) {
  return (
    <Frame {...props}>
      <path d="M36 124 L78 104 L118 84" stroke={C.aqua} strokeWidth={8} />
      <path d="M118 84 L160 56" stroke={C.sky} strokeWidth={6} strokeDasharray="2 10" />
      {/* done */}
      <circle cx="36" cy="124" r="11" fill={C.teal} />
      <path d="M31 124 L35 128 L42 120" stroke={C.coat} strokeWidth={3} />
      <circle cx="78" cy="104" r="11" fill={C.teal} />
      <path d="M73 104 L77 108 L84 100" stroke={C.coat} strokeWidth={3} />
      {/* current, with the patient above it */}
      <circle cx="118" cy="84" r="17" fill="none" stroke={C.sky} strokeWidth={5} />
      <circle cx="118" cy="84" r="11" fill={C.coat} />
      <path d="M118 90 C112 85 112 79 115.5 79 C117 79 118 80.5 118 81.5 C118 80.5 119 79 120.5 79 C124 79 124 85 118 90 Z" fill={C.blue} stroke={C.blue} strokeWidth={1.5} />
      <circle cx="118" cy="46" r="6" fill={C.skinShade} />
      <path d="M112 44 Q118 36 124 44" fill={C.hair} />
      <path d="M111 64 Q111 54 118 54 Q125 54 125 64 Z" fill={C.blue} />
      {/* next */}
      <circle cx="162" cy="54" r="12" fill={C.blue} />
      <path d="M158 61 V47 L167 49.5 L158 53" stroke={C.coat} strokeWidth={2.5} />
      <path d="M178 30 V40 M173 35 H183" stroke={C.teal} />
      <circle cx="178" cy="52" r="2.5" fill={C.teal} stroke="none" />
    </Frame>
  )
}

/** Doctor and patient: Appointments. */
export function DoctorAndPatientIllustration(props: IllustrationProps) {
  return (
    <Frame {...props}>
      <circle cx="62" cy="82" r="48" fill={BACKDROP} stroke="none" />
      <circle cx="142" cy="82" r="48" fill={BACKDROP} stroke="none" />
      <HomeWindow x={124} y={24} />
      <DoctorFigure x={58} y={52} scale={0.78} />
      <PatientFigure x={148} y={56} scale={0.74} skin={C.skin} />
      <Blanket x={118} y={120} w={66} />
      <CalendarShape x={78} y={96} w={44} />
      <circle cx="113" cy="126" r="7" fill={C.teal} />
      <path d="M109.5 126 L112 128.5 L116.5 123.5" stroke={C.coat} strokeWidth={2.5} />
    </Frame>
  )
}

/** Empty: notifications. "You're all caught up." */
export function EmptyNotificationsIllustration(props: IllustrationProps) {
  return (
    <Frame {...props}>
      <circle cx="96" cy="84" r="50" fill={BACKDROP} stroke="none" />
      <circle cx="96" cy="38" r="5" fill={C.coat} />
      <path d="M68 106 C72 98 72 90 72 76 C72 58 82 46 96 46 C110 46 120 58 120 76 C120 90 120 98 124 106 Z" fill={C.coat} />
      <path d="M62 108 H130" />
      <path d="M88 114 Q96 124 104 114" fill={C.coat} />
      <path d="M128 38 H140 L128 50 H140" stroke={C.blue} />
      <path d="M144 24 H152 L144 32 H152" stroke={C.blue} strokeWidth={2.5} />
    </Frame>
  )
}

/** Empty: appointments. "No appointments yet." */
export function EmptyAppointmentsIllustration(props: IllustrationProps) {
  return (
    <Frame {...props}>
      <circle cx="98" cy="84" r="50" fill={BACKDROP_MINT} stroke="none" />
      <CalendarShape x={66} y={52} w={64} />
      {/* a small plant */}
      <path d="M134 124 L138 140 H150 L154 124 Z" fill={C.coat} />
      <path d="M144 124 C136 114 138 102 144 96 C150 102 152 114 144 124 Z" fill={C.teal} />
    </Frame>
  )
}

/** Empty: nothing to do. "Nothing due right now." */
export function EmptyTasksIllustration(props: IllustrationProps) {
  return (
    <Frame {...props}>
      <circle cx="100" cy="84" r="50" fill={BACKDROP_MINT} stroke="none" />
      <path d="M60 52 V64 M54 58 H66" stroke={C.teal} />
      <rect x="74" y="42" width="52" height="76" rx="8" fill={C.coat} />
      <rect x="88" y="36" width="24" height="12" rx="4" fill={C.teal} />
      <path d="M86 64 H114 M86 76 H114 M86 88 H104" stroke={C.sky} strokeWidth={4} />
      <circle cx="124" cy="112" r="14" fill={C.blue} />
      <path d="M117 112 L122 117 L131 107" stroke={C.coat} strokeWidth={3.5} />
    </Frame>
  )
}
