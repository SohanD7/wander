import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import connectorUrl from '../../assets/landing/stop-connector.svg'
import { Pin } from '../../components/brand/Pin'
import { Logo, Sprite, Wordmark } from '../../components/brand/Wordmark'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Icon } from '../../components/ui/Icon'
import type { IconName } from '../../icons/figmaIcons'
import type { Day, Member, Stop } from '../../collab/types'
import type { Expense } from '../../lib/settle'
import { lastName, useSession, type Tone } from '../../lib/session'
import { saveTrip, tripSlug } from '../../lib/trips'
import { DESTINATIONS } from './destinations'
import { Globe, type GlobePerson, type GlobeRoute, type GlobeTag, type LonLat } from './Globe'
import { LaunchLoader } from './LaunchLoader'
import { BudgetView } from '../budget/Budget'
import { PlanView } from '../plan/Plan'

/**
 * Figma frame 79:2 "wander — Landing Page":
 * top nav → hero → group-chat → features (the app-preview whiteboard + feature cards) → vibes → cta → footer.
 * The hero's art is the spinning globe (Globe.tsx, from the Figma "Globe page"); the whiteboard is
 * drawn at Figma size and scaled to fit, everything else reflows on smaller screens.
 */
export function Landing() {
  const { session, signIn } = useSession()
  const nav = useNavigate()
  const guest = () => {
    if (!session) signIn({ name: lastName() || 'guest', guest: true })
  }
  return (
    <LandingPage
      onStart={() => nav('/start', { state: { showAuth: true } })}
      onGuest={() => { guest(); nav('/trips') }}
      onDestination={(place) => {
        if (!place) {
          nav('/start', { state: { showAuth: true } })
          return
        }
        guest()
        const id = tripSlug(place)
        saveTrip({ id, name: place, type: 'flight trip', place, start: '', end: '', owned: true })
        nav(`/t/${id}`)
      }}
    />
  )
}

export function LandingPage({ onStart, onGuest, onDestination, entry }: {
  onStart: () => void
  onGuest?: () => void
  onDestination: (place: string) => void
  entry?: ReactNode
}) {
  const [launch, setLaunch] = useState<(() => void) | null>(null)
  const launchThen = (action: () => void) => {
    if (entry) action()
    else setLaunch(() => action)
  }
  return (
    <main className="overflow-x-clip bg-sun text-ink lg:[zoom:0.75]">
      {launch && <LaunchLoader onDone={launch} />}
      <TopNav onStart={() => launchThen(onStart)} hosted={!!entry} />
      <GlobeHero onDestination={(place) => launchThen(() => onDestination(place))} entry={entry} />
      <GroupChat />
      <Features />
      <Vibes />
      <Cta onGuest={onGuest} onStart={onStart} />
      <Footer />
    </main>
  )
}

/* ── top nav: jumps to sections on this page ──────────────────── */

const NAV_LINKS: { label: string; target: string }[] = [
  { label: 'How it works', target: 'features' },
  { label: 'Wanda AI', target: 'vibes' },
]
const NAV_ITEM = 'py-2 text-sm font-medium whitespace-nowrap decoration-2 underline-offset-[6px] hover:underline sm:text-lg'
// sections a nav link lands on stop just below the sticky nav instead of under it
const NAV_TARGET = 'scroll-mt-[80px]'

function TopNav({ onStart, hosted }: { onStart: () => void; hosted: boolean }) {
  // the link whose section is currently in view is underlined
  const [active, setActive] = useState<string | null>(null)
  useEffect(() => {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) setActive(e.target.id)
        else setActive((cur) => (cur === e.target.id ? null : cur))
      }
    }, { rootMargin: '-35% 0px -55% 0px' }) // a band across the middle of the screen
    NAV_LINKS.forEach(({ target }) => { const el = document.getElementById(target); if (el) io.observe(el) })
    return () => io.disconnect()
  }, [])
  const jump = (id: string) => (e: MouseEvent) => {
    e.preventDefault()
    setActive(id)
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  return (
    <header className="sticky top-0 z-50 border-b border-ink/10 bg-sun/95 backdrop-blur">
      <div className="flex h-topbar items-center justify-between gap-2 px-3 sm:gap-4 sm:px-10">
        <Logo height={40} />
        <nav aria-label="Main navigation" className="flex items-center gap-2 sm:gap-9">
          {NAV_LINKS.map(({ label, target }) => (
            <a
              key={target}
              href={`#${target}`}
              onClick={jump(target)}
              aria-current={active === target ? 'location' : undefined}
              className={`${NAV_ITEM} ${active === target ? 'underline' : ''}`}
            >
              {label}
            </a>
          ))}
          <button type="button" onClick={onStart}
            className="rounded-pill bg-sunset px-4 py-2 text-sm font-semibold whitespace-nowrap text-cream transition hover:brightness-105 sm:px-6 sm:py-2.5 sm:text-lg">
            {hosted ? 'Get started' : 'Sign up'}
          </button>
        </nav>
      </div>
    </header>
  )
}

/** Draws children at a fixed design size and scales them down to the available width. */
function FitWidth({ width, height, className = '', children }: { width: number; height: number; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [s, setS] = useState(1)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setS(Math.min(1, el.clientWidth / width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [width])
  return (
    <div ref={ref} className={className} style={{ height: height * s }}>
      <div className="relative" style={{ width, height, transform: `scale(${s})`, transformOrigin: 'top left' }}>{children}</div>
    </div>
  )
}

/** iMessage-style curled tail on a bubble's bottom corner (the bubble squares that corner off). */
function Tail({ size, fill, side = 'left' }: { size: number; fill: string; side?: 'left' | 'right' }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 20 20" className={`absolute bottom-0 ${fill} ${side === 'right' ? '-scale-x-100' : ''}`} style={{ [side]: -size / 2 }}>
      <path d="M10 0H20V20H0C6 18 10 12 10 0Z" />
    </svg>
  )
}

const PILL_BTN = 'inline-flex items-center justify-center rounded-pill px-7 py-4 text-lg font-semibold transition'

/* ── hero (79:14) ─────────────────────────────────────────────── */

// hero is one centred column like wanda.com: globe on top, then the headline and the search bar
const HERO_COL = 'mx-auto flex max-w-[1512px] flex-col items-center px-6 pt-6 pb-20 text-center sm:px-12 lg:pb-24'

function HeroCopy({ onDestination }: { onDestination: (place: string) => void }) {
  const [place, setPlace] = useState('')
  return (
    <div className="flex w-full flex-col items-center gap-5">
      <h1 className="text-[48px] font-bold leading-[1.02] sm:text-[72px] xl:text-[88px]">Where do we want to go?</h1>
      <p className="max-w-[680px] text-lg leading-[1.4] sm:text-[22px]">
        The trip planner for friends who can never agree.
      </p>
      <form onSubmit={(e) => { e.preventDefault(); onDestination(place.trim()) }}
        className="mt-2 flex w-full max-w-[680px] items-center gap-2 rounded-pill border-2 border-ink bg-cream p-2 pl-7 shadow-[0_14px_34px_rgb(66_47_14/0.16)]">
        <input value={place} onChange={(e) => setPlace(e.target.value)} list="wander-destinations" placeholder="Enter a destination" maxLength={60} aria-label="where to?"
          className="min-w-0 flex-1 bg-transparent text-left text-xl placeholder:text-ink/45 focus:outline-none" />
        <datalist id="wander-destinations">{DESTINATIONS.map((d) => <option key={d.id} value={d.name} />)}</datalist>
        <button type="submit" className={`${PILL_BTN} shrink-0 bg-sunset py-3 text-cream hover:brightness-105`}>Let’s go!</button>
      </form>
    </div>
  )
}

type Tone4 = GlobePerson['tone']
const home = (key: string, initial: string, tone: Tone4, at: LonLat): GlobePerson => ({ key, initial, tone, at })
const pinAt = (id: string) => DESTINATIONS.find((d) => d.id === id)!

/* the hero globe (Figma "Globe page"): the invite → vote → plan → budget stops, acted out on a spinning globe */

const STORY_CREW = [
  home('maya', 'M', 'sunset', [-122.42, 37.77]), home('jordan', 'J', 'sea', [-74, 40.71]),
  home('priya', 'P', 'ink', [-0.13, 51.5]), home('sam', 'S', 'sun', [-87.63, 41.88]),
]
const LISBON = pinAt('lisbon').at
const STORY_ROUTES: GlobeRoute[] = [
  ...STORY_CREW.map((m) => ({ key: 'r-' + m.key, from: m.at, to: LISBON })),
  { key: 'r-porto', from: LISBON, to: pinAt('porto').at },
]
const BEATS: { caption: string; focus: LonLat; people?: boolean; routes?: boolean; highlight?: string[]; tags?: GlobeTag[] }[] = [
  {
    caption: 'the crew joins from four cities', focus: [-50, 40], people: true,
    tags: [['San Francisco', STORY_CREW[0]], ['New York', STORY_CREW[1]], ['London', STORY_CREW[2]], ['Chicago', STORY_CREW[3]]].map(([text, m]) => ({ key: 'home-' + (m as GlobePerson).key, at: (m as GlobePerson).at, text: text as string })),
  },
  {
    caption: 'lisbon wins, 3 votes to 1', focus: [-4, 40], people: true, highlight: ['lisbon', 'barcelona'],
    tags: [{ key: 't-lis', at: LISBON, text: 'Lisbon', strong: true, nudge: [-40, 0] }, { key: 't-bcn', at: pinAt('barcelona').at, text: 'Barcelona', nudge: [44, -4] }],
  },
  { caption: 'everyone flies in: 4 days, lisbon → porto', focus: [-42, 42], people: true, routes: true, highlight: ['lisbon', 'porto'],
    tags: [{ key: 't-lis', at: LISBON, text: 'Lisbon', strong: true, nudge: [-18, 0] }, { key: 't-opo', at: pinAt('porto').at, text: 'Porto', nudge: [30, -34] }] },
  { caption: '$310 each, all in, nobody does the math', focus: [-9, 39], people: true, routes: true, highlight: ['lisbon'], tags: [{ key: 't-lis', at: LISBON, text: 'Lisbon', strong: true, nudge: [-18, 0] }] },
]

/** Steps through `count` beats every `ms`; picking one by hand pauses the autoplay for a while. */
function useBeat(count: number, ms: number) {
  const [beat, setBeat] = useState(0)
  const [heldUntil, setHeldUntil] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => { if (Date.now() > heldUntil) setBeat((b) => (b + 1) % count) }, ms)
    return () => window.clearInterval(t)
  }, [count, ms, heldUntil])
  return [beat, (i: number) => { setBeat(i); setHeldUntil(Date.now() + 12000) }] as const
}

function GlobeHero({ onDestination, entry }: { onDestination: (place: string) => void; entry?: ReactNode }) {
  // the globe acts out the invite → vote → plan → budget story on its own
  const [beat] = useBeat(BEATS.length, 3200)
  const b = BEATS[beat]
  return (
    <section className={HERO_COL}>
      <div className="w-full max-w-[560px]">
        <Globe pins={DESTINATIONS} focus={b.focus} highlight={b.highlight} people={b.people ? STORY_CREW : []}
          routes={b.routes ? STORY_ROUTES : []} tags={b.tags} ariaLabel="a crew planning a trip to lisbon on a spinning globe" />
      </div>
      <HeroCopy onDestination={onDestination} />
      {entry}
    </section>
  )
}

/* ── group chat (79:90) ───────────────────────────────────────── */

const CHAT = [
  { who: 'jordan', text: 'wait, which weekend are we doing??', bg: 'bg-sunset text-cream', fill: 'fill-sunset', side: 'left' as const, pos: 'lg:top-[14%] lg:right-[5%]' },
  { who: 'sam', text: 'can someone resend the airbnb link', bg: 'bg-sea', fill: 'fill-sea', side: 'right' as const, pos: 'lg:top-[30%] lg:left-[4%]' },
  { who: 'priya', text: 'how much do i owe you for gas 😅', bg: 'bg-sun', fill: 'fill-sun', side: 'left' as const, pos: 'lg:top-[58%] lg:right-[3%]' },
  { who: 'maya', text: 'ok but who’s actually driving', bg: 'bg-cream', fill: 'fill-cream', side: 'right' as const, pos: 'lg:top-[72%] lg:left-[7%]' },
]
const HEADLINE = 'the group chat\nisn’t a trip plan.'
const TYPE_MS = 75 // per character
const POP_EVERY = 600 // a new bubble pops up every 600ms while the headline types
const BUBBLE_HOLD = 1100 // how long each bubble stays before fading

/**
 * Every time the section scrolls into view, the headline types itself out and, while it
 * types, the chat bubbles pop up one by one and fade away. Scrolling away resets it.
 */
function GroupChat() {
  const section = useRef<HTMLElement>(null)
  const bubbles = useRef<(HTMLDivElement | null)[]>([])
  const [reduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [typed, setTyped] = useState(reduced ? HEADLINE.length : 0)

  useEffect(() => {
    const el = section.current
    if (!el || reduced) return
    const timers: number[] = []
    const reset = () => {
      timers.splice(0).forEach((t) => clearTimeout(t))
      bubbles.current.forEach((b) => b?.getAnimations().forEach((a) => a.cancel()))
      setTyped(0)
    }
    const play = () => {
      reset()
      for (let n = 1; n <= HEADLINE.length; n++) timers.push(window.setTimeout(() => setTyped(n), 300 + n * TYPE_MS))
      bubbles.current.forEach((b, i) => {
        // bubbles sit straight, pop up, hold, then fade away
        b?.animate(
          [
            { opacity: 0, transform: 'translateY(24px) scale(0.6)', offset: 0 },
            { opacity: 1, transform: 'translateY(-6px) scale(1.06)', offset: 0.12 },
            { opacity: 1, transform: 'translateY(0) scale(1)', offset: 0.18 },
            { opacity: 1, transform: 'translateY(0) scale(1)', offset: 0.7 },
            { opacity: 0, transform: 'translateY(-10px) scale(0.98)', offset: 1 },
          ],
          { duration: BUBBLE_HOLD / 0.7, delay: 300 + i * POP_EVERY, easing: 'ease-out', fill: 'both' },
        )
      })
    }
    const io = new IntersectionObserver(([e]) => (e.isIntersecting ? play() : reset()), { threshold: 0.45 })
    io.observe(el)
    return () => { io.disconnect(); timers.splice(0).forEach((t) => clearTimeout(t)) }
  }, [reduced])

  const lines = HEADLINE.split('\n')
  const typing = typed > 0 && typed < HEADLINE.length
  return (
    <section ref={section} className="relative overflow-hidden bg-ink px-6 py-24 sm:px-12 lg:min-h-[780px] lg:py-0">
        <div aria-hidden className="pointer-events-none absolute inset-x-4 top-16 flex flex-col items-center gap-3 lg:inset-0 lg:block">
          {CHAT.map((c, i) => (
            <div
              key={c.who}
              ref={(el) => { bubbles.current[i] = el }}
              style={{ opacity: 0 }}
              className={`${c.bg} ${c.side === 'left' ? 'rounded-bl-none' : 'rounded-br-none'} ${c.pos} relative flex max-w-full flex-col gap-1 rounded-[40px] pt-6 pr-9 pb-[26px] pl-8 shadow-[0_14px_30px_rgb(66_47_14/0.3)] lg:absolute`}
            >
              <span className="text-[15px] font-medium">{c.who}</span>
              <span className="text-xl font-semibold sm:text-[30px] sm:whitespace-nowrap">{c.text}</span>
              <Tail size={26} fill={c.fill} side={c.side} />
            </div>
          ))}
        </div>
        <div className="relative mx-auto flex min-h-[520px] max-w-[760px] flex-col items-center justify-center gap-6 text-center lg:min-h-[780px]">
          <h2 aria-label={HEADLINE.replace('\n', ' ')} className="text-5xl font-bold leading-[1.05] text-sun sm:text-[76px]">
            {lines.map((line, li) => {
              const offset = li === 0 ? 0 : lines[0].length + 1
              return (
                <span key={li} aria-hidden className="block whitespace-nowrap">
                  {[...line].map((ch, ci) => {
                    const idx = offset + ci
                    return (
                      <span key={ci} className={idx < typed ? '' : 'text-transparent'}>
                        {ch}
                        {typing && idx === typed - 1 && <span className="relative"><span className="absolute top-[0.12em] left-[0.04em] h-[0.85em] w-[0.06em] animate-pulse bg-sun" /></span>}
                      </span>
                    )
                  })}
                </span>
              )
            })}
          </h2>
          <p className="max-w-[560px] text-lg leading-[1.45] text-cream sm:text-[22px]">
            Wander keeps all your travel plans in one place and keeps everyone involved.
          </p>
          {/* a chat-bubble button, like the ones floating around this section; takes you to how it works */}
          <button type="button" onClick={() => document.getElementById('features')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            className="relative mt-2 rounded-[28px] rounded-bl-none bg-sea px-8 pt-3 pb-3.5 text-2xl font-semibold text-ink shadow-[0_14px_30px_rgb(0_0_0/0.3)] transition hover:-translate-y-0.5 hover:brightness-105">
            how?
            <Tail size={20} fill="fill-sea" side="left" />
          </button>
        </div>
    </section>
  )
}

/* ── features (82:2) ──────────────────────────────────────────── */

const CARD_SHADOW = 'shadow-[0_20px_44px_rgb(66_47_14/0.22)]'

function WidgetHead({ icon, circle, label, ink }: { icon: IconName; circle: string; label: string; ink: string }) {
  return (
    <div className="flex items-center gap-3">
      <span className={`flex size-10 items-center justify-center rounded-full ${circle} ${ink}`}><Icon name={icon} size={22} /></span>
      <span className="text-xl font-semibold">{label}</span>
    </div>
  )
}

function Bar({ pct, lead }: { pct: number; lead?: boolean }) {
  return (
    <div className="relative h-2.5 w-full overflow-hidden rounded-[5px] bg-ink">
      <div className={`absolute inset-y-0 left-0 rounded-[5px] ${lead ? 'bg-sea' : 'bg-ink opacity-35'}`} style={{ width: `${pct}%` }} />
    </div>
  )
}

const VOTE_OPTS = [
  { t: 'cliffside cabin', n: '4 votes', pct: 100, lead: true },
  { t: 'glamping tents', n: '2 votes', pct: 50 },
  { t: 'beach motel', n: '1 vote', pct: 25 },
]
const CREW = [
  { n: 'Maya', bg: 'bg-sunset text-cream', status: 'organizer', pill: 'bg-sunset text-cream' },
  { n: 'Jordan', bg: 'bg-sea', status: 'joined', pill: 'bg-sea' },
  { n: 'Priya', bg: 'bg-ink text-sun', status: 'joined', pill: 'bg-sea' },
  { n: 'Sam', bg: 'bg-sun border-[1.5px] border-ink', status: 'invited', pill: 'border-[1.5px] border-ink' },
]
const DAY_STOPS: { time: string; icon: IconName; circle: string; title: string; sub: string }[] = [
  { time: '8:30a', icon: 'camera', circle: 'bg-sunset text-cream', title: 'bixby bridge', sub: 'photo stop' },
  { time: '11:00a', icon: 'mountain', circle: 'bg-sea', title: 'mcway falls', sub: 'short hike' },
  { time: '4:00p', icon: 'sun', circle: 'bg-sunset text-cream', title: 'pfeiffer beach', sub: 'purple sand + keyhole rock' },
  { time: '7:30p', icon: 'food', circle: 'bg-sea', title: 'nepenthe', sub: 'sunset dinner' },
]
const BUDGET_ROWS = [['lodging', '$640'], ['gas', '$180'], ['food', '$320'], ['activities', '$100']]
const PACKING = [
  { t: 'sunscreen', done: true },
  { t: 'hiking boots', done: true },
  { t: 'national park pass' },
  { t: 'car snacks' },
  { t: 'aux cord + road trip playlist' },
]
const NOTE = 'don’t forget: grab a national park pass, and book nepenthe for a saturday sunset dinner 🌅'

function InviteCard() {
  return (
    <div className={`flex w-[380px] flex-col gap-[14px] rounded-card bg-cream p-[22px] text-ink ${CARD_SHADOW}`}>
      <span className="text-[22px] font-semibold">invite your crew</span>
      <div className="flex items-center gap-2.5">
        <span className="flex-1 rounded-pill border-2 border-ink bg-sun px-4 py-3 text-[15px]">friend@email.com</span>
        <span className="rounded-pill bg-sunset px-[18px] py-3 text-[15px] font-semibold text-cream">send</span>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-sm">wander.app/t/pch-roadtrip</span>
        <span className="rounded-pill bg-sea px-3 py-[5px] text-[13px] font-medium">copy link</span>
      </div>
      <span className="text-[13px] font-medium">the crew</span>
      {CREW.map((c) => (
        <div key={c.n} className="flex items-center justify-between">
          <span className="flex items-center gap-3 text-base font-semibold">
            <span className={`flex size-[34px] items-center justify-center rounded-full text-[14.28px] ${c.bg}`}>{c.n[0]}</span>{c.n}
          </span>
          <span className={`rounded-pill px-3 py-[5px] text-[13px] font-medium ${c.pill}`}>{c.status}</span>
        </div>
      ))}
    </div>
  )
}

function VoteCard() {
  return (
    <div className={`flex w-[360px] flex-col gap-4 rounded-[24px] bg-cream p-5 text-ink ${CARD_SHADOW}`}>
      <WidgetHead icon="vote" circle="bg-sea" ink="text-ink" label="vote" />
      <span className="text-[17px] font-semibold">where should we stay in big sur?</span>
      {VOTE_OPTS.map((o) => (
        <div key={o.t} className="flex flex-col gap-2">
          <div className="flex items-center justify-between"><span className="text-[15px] font-medium">{o.t}</span><span className="text-[13px]">{o.n}</span></div>
          <Bar pct={o.pct} lead={o.lead} />
        </div>
      ))}
      <span className="text-[13px]">7 of 8 voted · closes friday</span>
    </div>
  )
}

function PlanCard() {
  return (
    <div className={`flex w-[400px] flex-col rounded-card bg-cream p-6 text-ink ${CARD_SHADOW}`}>
      <div className="flex flex-col gap-1.5 pb-5">
        <div className="flex items-center gap-2.5">
          <span className="rounded-pill bg-sea px-3 py-[5px] text-sm font-semibold">day 2</span>
          <span className="text-[15px] font-medium">sun, jul 13</span>
        </div>
        <span className="text-2xl font-semibold">big sur</span>
      </div>
      {DAY_STOPS.map((s, i) => (
        <div key={s.title}>
          {i > 0 && <div className="flex gap-3"><span className="w-16" /><img src={connectorUrl} alt="" width={44} height={20} /></div>}
          <div className="flex items-center gap-3">
            <span className="flex h-[26px] w-16 shrink-0 items-center justify-center rounded-pill bg-ink text-[13px] font-medium text-sun">{s.time}</span>
            <span className={`flex size-11 shrink-0 items-center justify-center rounded-full ${s.circle}`}><Icon name={s.icon} size={22} /></span>
            <span className="flex min-w-0 flex-col gap-px">
              <span className="text-[17px] font-semibold">{s.title}</span>
              <span className="text-[13px]">{s.sub}</span>
            </span>
          </div>
        </div>
      ))}
    </div>
  )
}

function BudgetCard() {
  return (
    <div className={`flex w-[360px] flex-col gap-4 rounded-[24px] bg-cream p-5 text-ink ${CARD_SHADOW}`}>
      <WidgetHead icon="budget" circle="bg-sea" ink="text-ink" label="budget" />
      <div className="flex items-baseline gap-2"><span className="text-[40px] font-bold">$1,240</span><span className="text-base">of $1,600</span></div>
      <Bar pct={77.5} lead />
      {BUDGET_ROWS.map(([k, v]) => (
        <div key={k} className="flex items-center justify-between text-[15px]"><span>{k}</span><span className="font-semibold">{v}</span></div>
      ))}
      <span className="self-start rounded-pill bg-sun px-3 py-[5px] text-sm font-medium">≈ $310 per person</span>
    </div>
  )
}

function LittleThingsCard() {
  return (
    <div className="relative w-[400px]">
      <div className={`flex w-[340px] flex-col gap-[14px] rounded-[24px] bg-cream p-5 text-ink ${CARD_SHADOW}`}>
        <WidgetHead icon="checklist" circle="bg-sunset" ink="text-cream" label="packing list" />
        {PACKING.map((p) => (
          <div key={p.t} className="flex items-center gap-3">
            {p.done
              ? <span className="flex size-6 items-center justify-center rounded-lg bg-sea text-cream"><Icon name="check" size={16} /></span>
              : <span className="size-6 rounded-lg border-2 border-ink" />}
            <span className={`text-base ${p.done ? 'line-through' : ''}`}>{p.t}</span>
          </div>
        ))}
        <span className="text-[13px]">2 of 5 packed</span>
      </div>
      <div className={`absolute top-[210px] left-[90px] flex w-[300px] rotate-[-5deg] flex-col gap-[14px] rounded-[24px] bg-cream p-5 text-ink ${CARD_SHADOW}`}>
        <WidgetHead icon="note" circle="bg-ink" ink="text-sun" label="note" />
        <p className="text-[17px]">{NOTE}</p>
        <span className="text-sm font-medium">— Priya</span>
      </div>
    </div>
  )
}

/** the five tools; each one is a button on the whiteboard's bottom bar and a card in the side stack */
const FEATURES: { tool: string; icon: IconName; tone: string; tag: string; title: string; body: string; card: ReactNode }[] = [
  { tool: 'invite', icon: 'invite', tone: 'bg-sunset text-cream', tag: 'invite', title: 'bring the whole crew',
    body: 'send one link and everyone’s in. no app download needed.', card: <InviteCard /> },
  { tool: 'vote', icon: 'vote', tone: 'bg-sea text-ink', tag: 'vote', title: 'decide without the debate',
    body: 'drop in options, let everyone vote, and watch the winner rise to the top.', card: <VoteCard /> },
  { tool: 'plan', icon: 'cal', tone: 'bg-ink text-sun', tag: 'plan', title: 'plan every day, stop by stop',
    body: 'turn the winning ideas into a day-by-day route everyone can follow.', card: <PlanCard /> },
  { tool: 'budget', icon: 'budget', tone: 'border-2 border-ink bg-cream text-ink', tag: 'budget', title: 'split it, fairly',
    body: 'log an expense once and we’ll do the math on who owes who.', card: <BudgetCard /> },
  { tool: 'notes', icon: 'note', tone: 'border-2 border-ink bg-sun text-ink', tag: 'notes · checklists · notifications', title: 'the little things, too',
    body: 'packing lists, shared notes, and a heads-up whenever plans change.', card: <LittleThingsCard /> },
]
const FEATURE_BEAT_MS = 3800

function Features() {
  // the whiteboard "clicks" through its bottom bar on its own; clicking a tool or a card takes over for a bit
  const [active, pick] = useBeat(FEATURES.length, FEATURE_BEAT_MS)
  return (
    <section id="features" className={`${NAV_TARGET} px-6 py-24 sm:px-12 lg:pt-[120px] lg:pb-[144px] xl:px-16`}>
      <div className="mx-auto mb-[72px] flex max-w-[1320px] flex-col items-center gap-4 text-center">
        <h2 className="text-4xl font-bold leading-[1.05] sm:text-[64px]">everything your trip needs,<br />in one shared space.</h2>
        <p className="text-lg sm:text-[22px]">a shared whiteboard for your crew, from the first idea to the last receipt.</p>
      </div>
      <div className="mx-auto flex max-w-[1680px] flex-col gap-8 lg:flex-row lg:items-start lg:gap-10">
        <Whiteboard active={active} onPick={pick} className="min-w-0 flex-1" />
        <FeatureStack active={active} onPick={pick} />
      </div>
    </section>
  )
}

/** the five cards, shrunk to slim rows down the side; the one the whiteboard just "clicked" opens up */
function FeatureStack({ active, onPick }: { active: number; onPick: (i: number) => void }) {
  return (
    <div className="flex w-full flex-col gap-2.5 lg:w-[420px] lg:shrink-0">
      {FEATURES.map((f, i) => {
        const open = i === active
        return (
          // collapsed rows all share the light yellow "little things" look; only the open one takes its own colour
          <div key={f.tool} className={`overflow-hidden rounded-[28px] transition-colors duration-500 ${open ? (f.tone.includes('border') ? f.tone : `border-2 border-transparent ${f.tone}`) : 'border-2 border-ink bg-sun text-ink'}`}>
            <button type="button" onClick={() => onPick(i)} aria-expanded={open}
              className="flex w-full items-center gap-3 px-7 py-4 text-left">
              <Icon name={f.icon} size={26} />
              <span className="flex-1 text-2xl font-bold">{f.title}</span>
            </button>
            <div className={`grid transition-[grid-template-rows] duration-500 ease-out ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
              <div className="min-h-0 overflow-hidden">
                <div className="flex h-[410px] flex-col gap-3 px-7">
                  <span className="self-start rounded-pill border-2 border-current px-4 py-1.5 text-base font-semibold">{f.tag}</span>
                  <p className="text-lg leading-[1.4]">{f.body}</p>
                  <div className={`mt-1 self-center [zoom:0.8] ${i % 2 ? '-rotate-2' : 'rotate-2'}`}>{f.card}</div>
                </div>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

/* ── wanda ai: "say hi to your new travel friend" ─────────────── */

const PHONE_HOLD_MS = 800 // how long the headline sits alone before the phone arrives
const PHONE_MOVE_MS = 1700
// the section is laid out in stage px: headline on the left margin (lined up with the nav logo), phone beside it,
// board on the right margin, with the leftover space split evenly between them. The stage is the section's full
// width, and scales down when that's under STAGE_MIN_W.
const STAGE_H = 760
const STAGE_MARGIN = 40 // same as the nav bar's side padding
const HEADLINE_W = 700 // two lines at 72px
const PHONE_W = 320
const BOARD_W = 800
const STAGE_MIN_GAP = 72
const STAGE_MIN_W = STAGE_MARGIN * 2 + HEADLINE_W + PHONE_W + BOARD_W + STAGE_MIN_GAP * 2 + 56
const PAIR_GAP = 56 // phone and board sit close together, as one pair
const PAIR_NUDGE = 12 // the pair sits a hair right of centre (≈9 screen px at the page's 0.75 zoom)
/** where the phone and board sit for a given stage width: the pair is centred in the space right of the headline */
const stageLayout = (w: number) => {
  const free = w - STAGE_MARGIN * 2 - HEADLINE_W - (PHONE_W + PAIR_GAP + BOARD_W)
  const phone = STAGE_MARGIN + HEADLINE_W + free / 2 + PAIR_NUDGE
  return { phone, board: phone + PHONE_W + PAIR_GAP }
}
// the phone's left edge, in stage px: in from off the left edge (passing over the headline) to rest next to it
const PHONE_FROM = -380
/* the conversation: each Wanda reply lands on the whiteboard at the same moment (as in Pitch Deck #5) */
type ChatWho = 'maya' | 'jordan' | 'priya' | 'sam' | 'wanda'
type ChatMsg = { id: string; who: ChatWho; text?: string; card?: 'trip' | 'poll' }
type BoardTab = 'trip space' | 'itinerary' | 'expenses'
type BoardTool = 'vote' | 'budget' | 'note' | 'list' | 'map'
type Board = { open: boolean; packing: boolean; link: boolean; vote: boolean; budget: boolean; votes: [number, number]; tab: BoardTab; tool: BoardTool | null }
const BOARD_START: Board = { open: false, packing: false, link: false, vote: false, budget: false, votes: [0, 0], tab: 'trip space', tool: null }
// the trip space's add bar (same tools as the app); the one wanda just used lights up
const BOARD_TOOLS: { tool: BoardTool; icon: IconName }[] = [
  { tool: 'vote', icon: 'vote' }, { tool: 'budget', icon: 'budget' }, { tool: 'note', icon: 'note' }, { tool: 'list', icon: 'checklist' }, { tool: 'map', icon: 'map' },
]
const CHAT_TONE: Record<Exclude<ChatWho, 'wanda'>, Tone> = { maya: 'sunset', jordan: 'sea', priya: 'ink', sam: 'sun' }
const CHAT_START_MS = PHONE_HOLD_MS + PHONE_MOVE_MS + 300 // the chat starts once the phone has settled
const SPLIT_MS = 600 // board arriving (and the headline making room for its subtitle)
const SUBTITLE_RISE = 59 // the subtitle's height + margin, so the headline starts exactly where it always sat
const CHAT_EVENTS: { at: number; msg?: ChatMsg; board?: Partial<Board>; split?: boolean }[] = [
  { at: 0, msg: { id: 'm1', who: 'maya', text: '@wanda start a trip: pacific coast road trip' } },
  { at: 800, msg: { id: 'w1', who: 'wanda', card: 'trip' } },
  { at: 1700, board: { open: true }, split: true },
  { at: 3300, msg: { id: 'm2', who: 'maya', text: 'wanda, make a packing list with sunscreen and hiking boots' } },
  { at: 4100, msg: { id: 'w2', who: 'wanda', text: 'created a packing list with 2 items.' }, board: { packing: true, tool: 'list' } },
  { at: 5900, msg: { id: 'j1', who: 'jordan', text: 'big sur day trip? 🌲 visitcalifornia.com/big-sur' } },
  { at: 6700, msg: { id: 'w3', who: 'wanda', text: 'saved to your trip board.' }, board: { link: true, tool: 'note' } },
  { at: 8500, msg: { id: 'p1', who: 'priya', text: '@wanda can we vote on our first stop: santa cruz or monterey?' } },
  { at: 9300, msg: { id: 'w4', who: 'wanda', card: 'poll' }, board: { vote: true, tool: 'vote' } },
  { at: 10300, board: { votes: [1, 0] } },
  { at: 10900, board: { votes: [1, 1] } },
  { at: 11500, board: { votes: [1, 2] } },
  { at: 12100, board: { votes: [1, 3] } },
  { at: 13700, msg: { id: 's1', who: 'sam', text: '@wanda i paid $240 for the rental car' } },
  { at: 14500, msg: { id: 'w5', who: 'wanda', text: 'added rental car: $240, split evenly. that’s $60 each.' }, board: { budget: true, tool: 'budget' } },
  { at: 16300, board: { tab: 'itinerary' } },
  { at: 18300, board: { tab: 'expenses' } },
]
const POLL = ['santa cruz', 'monterey'] as const
const BOARD_H = 640 // same height as the phone

function ChatPoll({ votes }: { votes: [number, number] }) {
  const total = votes[0] + votes[1]
  return (
    <div className="w-[210px] rounded-[18px] bg-cream p-3 text-ink">
      <span className="block text-[10px] font-semibold tracking-wide text-ink/55 uppercase">group poll</span>
      <span className="mb-2 block text-[13px] font-semibold">which should be our first stop?</span>
      {POLL.map((o, i) => (
        <div key={o} className={`mb-1.5 flex items-center justify-between rounded-[10px] px-2.5 py-1.5 text-[12px] font-medium transition-colors ${total && votes[i] === Math.max(...votes) ? 'bg-sea/30' : 'bg-sun'}`}>
          {o}<span className="tabular-nums">{votes[i]}</span>
        </div>
      ))}
      <span className="text-[11px] text-ink/55">{total} of 4 voted</span>
    </div>
  )
}

/** the group chat on the phone; new messages pop in at the bottom and push the old ones up */
function WandaPhone({ msgs, votes }: { msgs: ChatMsg[]; votes: [number, number] }) {
  return (
    <div className="flex h-[640px] w-[320px] flex-col overflow-hidden rounded-[52px] border-[10px] border-cream bg-sun text-ink shadow-[0_30px_70px_rgb(0_0_0/0.4)]">
      <div className="flex flex-col items-center gap-1.5 border-b border-ink/10 bg-cream/70 px-4 pt-7 pb-3">
        <div className="flex -space-x-2">
          {PREVIEW_CREW.map((c) => <Avatar key={c.n} name={c.n} tone={c.tone} size={30} ring />)}
          <span className="flex size-[30px] items-center justify-center rounded-full bg-cream ring-2 ring-cream"><Pin size={24} /></span>
        </div>
        <span className="text-sm font-semibold">pacific coast crew 🌊</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col justify-end gap-2.5 overflow-hidden px-3.5 pb-3">
        {msgs.map((m) => {
          const me = m.who === 'maya'
          return (
            <div key={m.id} className={`animate-pop flex shrink-0 items-end gap-2 ${me ? 'flex-row-reverse' : ''}`}>
              {!me && (m.who === 'wanda'
                ? <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-cream"><Pin size={22} /></span>
                : <Avatar name={m.who} tone={CHAT_TONE[m.who]} size={28} />)}
              {m.card === 'poll' ? <ChatPoll votes={votes} /> : m.card === 'trip' ? (
                <div className="w-[200px] rounded-[18px] bg-cream p-3">
                  <span className="flex items-center gap-1.5 text-[11px] font-semibold text-ink/60"><Pin size={14} />wander board</span>
                  <span className="mt-1 block text-[15px] font-bold">pacific coast road trip</span>
                  <span className="mt-1 block text-[12px] font-semibold text-sunset">open trip board ↗</span>
                </div>
              ) : (
                <div className={`max-w-[210px] rounded-[18px] px-3 py-2 text-[13px] leading-snug ${me ? 'bg-sunset text-cream' : m.who === 'wanda' ? 'bg-sea text-ink' : 'bg-cream'}`}>
                  {!me && <span className="block text-[11px] font-semibold opacity-70">{m.who}</span>}
                  {m.text}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="mx-3 mb-4 flex h-10 shrink-0 items-center rounded-pill bg-cream px-4 text-sm text-ink/40">message</div>
    </div>
  )
}

/** same chrome as a trip space widget (TripSpace's DraggableWidget), narrower so three fit across the board */
function BoardCard({ x, y, sun, children }: { x: number; y: number; sun?: boolean; children: ReactNode }) {
  return (
    <section className={`animate-pop absolute w-[240px] rounded-card p-4 shadow-card ${sun ? 'bg-sun' : 'bg-cream'}`} style={{ left: x, top: y }}>
      <div className="mb-2 flex items-center"><span className="-ml-1 px-1 text-ink/35">⋮⋮</span></div>
      {children}
    </section>
  )
}

/* demo data for the real itinerary and expenses pages, rendered inside the board */
const BOARD_MEMBERS: Record<string, Member> = {
  maya: { id: 'maya', name: 'Maya', tone: 'sunset', status: 'organizer' },
  jordan: { id: 'jordan', name: 'Jordan', tone: 'sea', status: 'joined' },
  priya: { id: 'priya', name: 'Priya', tone: 'ink', status: 'joined' },
  sam: { id: 'sam', name: 'Sam', tone: 'sun', status: 'joined' },
}
const BOARD_DAYS: Day[] = [
  { id: 'd1', n: 1, date: 'thu, mar 12', title: 'santa cruz → monterey' },
  { id: 'd2', n: 2, date: 'fri, mar 13', title: 'big sur' },
]
const BOARD_STOPS: Stop[] = [
  { id: 's1', dayId: 'd1', order: 0, time: '10:00a', title: 'pick up rental car', sub: 'santa cruz', icon: 'car' },
  { id: 's2', dayId: 'd1', order: 1, time: '1:00p', title: 'monterey bay aquarium', sub: 'cannery row', icon: 'ticket' },
  { id: 's3', dayId: 'd1', order: 2, time: '6:30p', title: 'dinner on the wharf', sub: 'old fisherman’s wharf', icon: 'food' },
  { id: 's4', dayId: 'd2', order: 0, time: '8:30a', title: 'bixby bridge', sub: 'photo stop', icon: 'camera' },
  { id: 's5', dayId: 'd2', order: 1, time: '11:00a', title: 'mcway falls', sub: 'short hike', icon: 'mountain' },
  { id: 's6', dayId: 'd2', order: 2, time: '4:00p', title: 'pfeiffer beach', sub: 'purple sand + keyhole rock', icon: 'pin' },
]
const BOARD_EXPENSES: Expense[] = [
  { id: 'e1', title: 'rental car', currency: 'USD', minor: 24000, category: 'other', paidBy: 'sam', date: 'mar 12', createdAt: 0 },
]
const noop = () => {}
const BOARD_TAB_ICON: Record<BoardTab, IconName> = { 'trip space': 'tabGrid', itinerary: 'tabPlan', expenses: 'dollar' }

/** the trip board beside the phone (TripLayout's header + the real pages), built up by wanda as the chat goes */
function WandaBoard({ board, width }: { board: Board; width: number }) {
  const total = board.votes[0] + board.votes[1]
  const empty = !board.packing && !board.link && !board.vote && !board.budget
  return (
    // a picture of the app: not focusable or clickable
    <div inert className="pointer-events-none flex flex-col overflow-hidden rounded-card bg-cream text-ink shadow-[0_30px_70px_rgb(0_0_0/0.4)]" style={{ width, height: BOARD_H }}>
      {/* TripLayout header */}
      <header className="relative z-10 flex h-16 shrink-0 items-center gap-3 bg-cream px-4 whitespace-nowrap shadow-card">
        <Icon name="back" size={18} />
        <Pin size={28} />
        <span className="text-base font-semibold lowercase">pacific coast road trip</span>
        <nav className="mx-auto flex gap-1 rounded-pill bg-sun p-1">
          {(['trip space', 'itinerary', 'expenses'] as BoardTab[]).map((t) => (
            <span key={t} className={`inline-flex h-9 items-center gap-1.5 rounded-pill px-3 text-sm font-semibold lowercase transition-colors duration-300 ${board.tab === t ? 'bg-sea text-cream' : 'text-ink/70'}`}>
              <Icon name={BOARD_TAB_ICON[t]} size={16} />{t}
            </span>
          ))}
        </nav>
        <div className="flex items-center gap-2.5">
          <div className="flex -space-x-2">{PREVIEW_CREW.map((c) => <Avatar key={c.n} name={c.n} tone={c.tone} size={26} ring />)}</div>
          <Button small variant="sea" tabIndex={-1}><Icon name="invite" size={14} />invite</Button>
        </div>
      </header>
      <div className="relative min-h-0 flex-1 bg-sun">
        {board.tab === 'trip space' && (
          <div className="bg-dot-grid absolute inset-0">
            {empty && (
              <div className="animate-pop absolute top-1/2 left-1/2 flex w-[300px] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2 rounded-card bg-cream p-6 text-center shadow-card">
                <span className="text-lg font-semibold lowercase">a blank canvas</span>
                <span className="text-sm text-ink/60">ask wanda in the group chat and it shows up here.</span>
              </div>
            )}
            {board.packing && (
              <BoardCard x={24} y={24}>
                <div className="space-y-3">
                  <div className="flex items-baseline justify-between"><span className="text-lg font-semibold lowercase">packing list</span><span className="text-xs text-ink/55">0/2</span></div>
                  <ul className="space-y-1.5">
                    {['sunscreen', 'hiking boots'].map((t) => <li key={t} className="flex items-center gap-3 text-sm"><span className="h-5 w-5 rounded border border-ink/50 bg-white" />{t}</li>)}
                  </ul>
                </div>
              </BoardCard>
            )}
            {board.link && (
              <BoardCard x={280} y={24} sun>
                <p className="text-sm text-sea underline">visitcalifornia.com/big-sur</p>
                <p className="mt-2 text-base leading-relaxed">big sur day trip? 🌲</p>
                <p className="mt-1 text-xs text-ink/55">— jordan</p>
              </BoardCard>
            )}
            {board.vote && (
              <BoardCard x={536} y={24}>
                <div className="space-y-3">
                  <p className="text-lg leading-snug font-semibold lowercase">which should be our first stop?</p>
                  <ul className="space-y-2">
                    {POLL.map((o, i) => (
                      <li key={o} className="relative flex h-11 items-center justify-between overflow-hidden rounded-pill bg-white/70 px-4 text-sm font-semibold lowercase">
                        <span className="absolute inset-y-0 left-0 bg-sea/25 transition-[width] duration-500" style={{ width: `${(board.votes[i] / 4) * 100}%` }} />
                        <span className="relative">{o}</span>
                        <span className="relative tabular-nums">{board.votes[i]}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-ink/55">{total} of 4 voted</p>
                </div>
              </BoardCard>
            )}
            {board.budget && (
              <BoardCard x={280} y={210}>
                <div className="space-y-3">
                  <div><div className="text-3xl font-semibold tabular-nums">$240</div><div className="text-sm text-ink/60">of $1,600 budget</div></div>
                  <div className="h-3 overflow-hidden rounded-full bg-white/70"><div className="h-full w-[15%] rounded-full bg-sunset" /></div>
                  <div className="flex justify-between text-sm"><span className="text-ink/60">about each</span><b className="tabular-nums">$60</b></div>
                </div>
              </BoardCard>
            )}
            {/* bottom add bar; the tool wanda just used lights up */}
            <div className="absolute inset-x-0 bottom-4 flex justify-center">
              <div className="flex items-center gap-1 rounded-pill bg-cream p-1.5 shadow-float">
                {BOARD_TOOLS.map((t) => (
                  <span key={t.tool} className={`inline-flex h-10 items-center gap-1.5 rounded-pill px-4 text-sm font-semibold lowercase transition-colors duration-300 ${board.tool === t.tool ? 'bg-sunset text-cream' : 'text-ink/80'}`}>
                    <Icon name={t.icon} size={18} />{t.tool}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
        {/* the actual itinerary and expenses pages, with demo data */}
        {board.tab === 'itinerary' && (
          <div className="animate-pop absolute inset-0">
            <PlanView days={BOARD_DAYS} stops={BOARD_STOPS} actions={{ addDay: noop, addStop: noop, moveStop: noop, removeStop: noop }} />
          </div>
        )}
        {board.tab === 'expenses' && (
          <div className="animate-pop absolute inset-0">
            <BudgetView expenses={BOARD_EXPENSES} members={BOARD_MEMBERS} paid={{}} meId="maya" tripCurrency="USD"
              actions={{ addExpense: noop, removeExpense: noop, togglePaid: noop }} />
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * "Meet Wanda, your new travel friend.": the headline sits bottom-left and stays put; a phone sweeps in over it
 * and settles beside it. Then (like Pitch Deck #5) the trip board opens to the phone's right and the group chat
 * with wanda plays out, every reply updating the board at the same moment.
 * Plays each time the section scrolls into view, e.g. from the nav's "Wanda AI".
 */
function Vibes() {
  const card = useRef<HTMLElement>(null)
  const phone = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLDivElement>(null)
  const subtitle = useRef<HTMLParagraphElement>(null)
  const boardEl = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(0) // how many CHAT_EVENTS have happened
  const [stageW, setStageW] = useState(STAGE_MIN_W)
  useLayoutEffect(() => {
    const el = card.current
    if (!el) return
    const ro = new ResizeObserver(() => setStageW(Math.max(STAGE_MIN_W, el.clientWidth)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const layout = stageLayout(stageW)
  const phoneTo = useRef(layout.phone)
  useEffect(() => { phoneTo.current = layout.phone })

  useEffect(() => {
    const el = card.current, ph = phone.current, bd = boardEl.current, txt = words.current, sub = subtitle.current
    if (!el || !ph || !bd || !txt || !sub) return
    let running: Animation[] = []
    let timers: number[] = []
    const reset = () => {
      running.forEach((a) => a.cancel()); running = []
      timers.forEach((t) => clearTimeout(t)); timers = []
      setShown(0)
    }
    // the board slides in beside the phone (the headline stays put the whole time)
    const split = () => {
      const t = { duration: SPLIT_MS, fill: 'forwards' as const, easing: 'cubic-bezier(.5,0,.25,1)' }
      running.push(bd.animate([{ opacity: 0, transform: 'translateX(80px)' }, { opacity: 1, transform: 'translateX(0)' }], t))
      running.push(txt.animate([{ transform: `translateY(${SUBTITLE_RISE}px)` }, { transform: 'translateY(0)' }], t))
      running.push(sub.animate([{ opacity: 0 }, { opacity: 1 }], { ...t, delay: SPLIT_MS / 3 }))
    }
    const play = () => {
      reset()
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
      const timing = { duration: reduced ? 1 : PHONE_MOVE_MS, delay: reduced ? 0 : PHONE_HOLD_MS, fill: 'both' as const, easing: 'cubic-bezier(.5,0,.25,1)' }
      running = [ph.animate([{ left: `${PHONE_FROM}px` }, { left: `${phoneTo.current}px` }], timing)]
      CHAT_EVENTS.forEach((e, i) => {
        timers.push(window.setTimeout(() => { setShown(i + 1); if (e.split) split() }, (reduced ? 0 : CHAT_START_MS) + e.at))
      })
    }
    let played = false
    const io = new IntersectionObserver(([e]) => {
      if (e.intersectionRatio >= 0.45 && !played) { played = true; play() }
      else if (!e.isIntersecting && played) { played = false; reset() } // replay next time it comes into view
    }, { threshold: [0, 0.25, 0.5, 0.75, 1] })
    io.observe(el)
    return () => { io.disconnect(); reset() }
  }, [])

  const happened = CHAT_EVENTS.slice(0, shown)
  const msgs = happened.flatMap((e) => (e.msg ? [e.msg] : []))
  const board = happened.reduce<Board>((b, e) => (e.board ? { ...b, ...e.board } : b), BOARD_START)

  return (
    <section ref={card} id="vibes" className={`${NAV_TARGET} overflow-hidden bg-ink text-sun`}>
      <FitWidth width={stageW} height={STAGE_H} className="w-full">
        {/* once the board is up, the headline rises a little and the subtitle fades in under it */}
        <div ref={words} className="absolute bottom-16" style={{ left: STAGE_MARGIN, transform: `translateY(${SUBTITLE_RISE}px)` }}>
          <h2 className="text-[72px] whitespace-nowrap leading-[0.95] font-semibold tracking-[-0.03em]">
            Meet Wanda, your new<br />travel friend.
          </h2>
          <p ref={subtitle} className="mt-5 text-[28px] leading-snug text-cream opacity-0">
            Plan with Wanda in your group chat, then bring the trip into Wander.
          </p>
        </div>
        <div ref={boardEl} aria-hidden inert className="absolute top-[60px] opacity-0" style={{ left: layout.board }}>
          <WandaBoard board={board} width={BOARD_W} />
        </div>
        <div ref={phone} aria-hidden inert className="absolute top-[60px] z-10" style={{ left: PHONE_FROM }}>
          <WandaPhone msgs={msgs} votes={board.votes} />
        </div>
      </FitWidth>
      <p className="px-6 pb-10 text-center text-lg text-cream">
        Add Wanda at{' '}
        <a href="sms:+16192183598" className="font-semibold text-sun underline underline-offset-4">+1 (619) 218-3598</a>
        {' '}to your iMessage group.
      </p>
    </section>
  )
}

/* ── whiteboard (from app preview 83:2) — a still of the live Trip Space (demo trip), drawn at app scale ─── */

const PREVIEW_W = 1440
const CANVAS_H = 800
const PREVIEW_H = 40 + 80 + CANVAS_H
const PREVIEW_CREW: { n: string; tone: Tone }[] = [
  { n: 'Maya', tone: 'sunset' }, { n: 'Jordan', tone: 'sea' }, { n: 'Priya', tone: 'ink' }, { n: 'Sam', tone: 'sun' },
]
const PREVIEW_TABS: { label: string; icon: IconName; on?: boolean }[] = [
  { label: 'trip space', icon: 'tabGrid', on: true }, { label: 'itinerary', icon: 'tabPlan' }, { label: 'expenses', icon: 'dollar' },
]

/** same chrome as TripSpace's DraggableWidget */
function MockWidget({ x, y, sun, children }: { x: number; y: number; sun?: boolean; children: ReactNode }) {
  return (
    <section className={`absolute w-[360px] rounded-card p-4 shadow-card ${sun ? 'bg-sun' : 'bg-cream'}`} style={{ left: x, top: y }}>
      <div className="mb-2 flex items-center"><span className="-ml-1 px-1 text-ink/35">⋮⋮</span></div>
      {children}
    </section>
  )
}

function MockAdd({ placeholder }: { placeholder: string }) {
  return (
    <div className="flex gap-2">
      <span className="flex h-9 flex-1 items-center rounded-pill bg-white/70 px-4 text-sm text-ink/40">{placeholder}</span>
      <Button small variant="cream" tabIndex={-1} aria-hidden><Icon name="plus" size={14} /></Button>
    </div>
  )
}

/** the Trip Space still; its bottom bar is the five FEATURES, with the active one pilled in orange */
function Whiteboard({ active, onPick, className = '' }: { active: number; onPick: (i: number) => void; className?: string }) {
  // a pointer glides to whichever tool is active, as if someone is clicking through them
  const tools = useRef<(HTMLButtonElement | null)[]>([])
  const [cursorX, setCursorX] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = tools.current[active]
    if (el) setCursorX(el.offsetLeft + el.offsetWidth / 2)
  }, [active])
  return (
      <FitWidth width={PREVIEW_W} height={PREVIEW_H} className={`pointer-events-none select-none ${className}`}>
        <div aria-hidden className="absolute inset-0 overflow-hidden rounded-card bg-cream text-ink shadow-[0_28px_60px_rgb(66_47_14/0.3)]">
          <div className="flex h-10 items-center gap-2 pl-5">
            <span className="size-3 rounded-full bg-sunset" /><span className="size-3 rounded-full bg-sea" /><span className="size-3 rounded-full bg-ink" />
          </div>

          {/* TripLayout header */}
          <header className="relative z-10 flex h-topbar items-center gap-5 bg-cream px-6 shadow-card">
            <span className="p-2"><Icon name="back" size={22} /></span>
            <Pin size={40} />
            <span className="px-2 text-xl font-semibold lowercase">pacific coast road trip</span>
            <nav className="mx-auto flex gap-1 rounded-pill bg-sun p-1">
              {PREVIEW_TABS.map((t) => (
                <span key={t.label} className={`inline-flex h-10 items-center gap-2 rounded-pill px-4 text-sm font-semibold lowercase ${t.on ? 'bg-sea text-cream' : 'text-ink/70'}`}>
                  <Icon name={t.icon} size={18} />{t.label}
                </span>
              ))}
            </nav>
            <div className="flex items-center gap-3">
              <span className="h-2.5 w-2.5 rounded-full bg-sea" />
              <div className="flex -space-x-2">{PREVIEW_CREW.map((c) => <Avatar key={c.n} name={c.n} tone={c.tone} size={32} ring />)}</div>
              <Button small variant="sea" tabIndex={-1}><Icon name="invite" size={16} />invite</Button>
              <span className="relative p-2"><Icon name="bell" size={22} /><span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-sunset" /></span>
            </div>
          </header>

          {/* TripSpace canvas with the demo trip's widgets at their seeded positions */}
          <div className="bg-dot-grid relative bg-sun" style={{ height: CANVAS_H }}>
            <MockWidget x={176} y={48}>
              <div className="space-y-3">
                <p className="text-lg leading-snug font-semibold lowercase">where should we stay in big sur?</p>
                <ul className="space-y-2">
                  {VOTE_OPTS.map((o) => (
                    <li key={o.t} className="relative flex h-12 items-center justify-between overflow-hidden rounded-pill border-2 border-transparent bg-white/70 px-4 text-sm font-semibold lowercase">
                      <span className="absolute inset-y-0 left-0 bg-sea/25" style={{ width: `${o.pct}%` }} />
                      <span className="relative">{o.t}</span>
                      <span className="relative tabular-nums">{parseInt(o.n)}</span>
                    </li>
                  ))}
                </ul>
                <MockAdd placeholder="add an option" />
                <p className="text-xs text-ink/55">7 of 8 voted · closes friday</p>
              </div>
            </MockWidget>

            <MockWidget x={572} y={48}>
              <div className="space-y-3">
                <div>
                  <div className="text-3xl font-semibold tabular-nums">$1,240</div>
                  <div className="text-sm text-ink/60">of $1,600 budget</div>
                </div>
                <div className="h-3 overflow-hidden rounded-full bg-white/70"><div className="h-full w-[77.5%] rounded-full bg-sunset" /></div>
                <div className="flex justify-between text-sm"><span className="text-ink/60">about each</span><b className="tabular-nums">$310</b></div>
                <div className="flex gap-2">
                  <Button small variant="sea" className="flex-1" tabIndex={-1}>see full budget</Button>
                  <Button small variant="cream" tabIndex={-1}>find deals</Button>
                </div>
              </div>
            </MockWidget>

            <MockWidget x={968} y={48} sun>
              <p className="min-h-[140px] text-base leading-relaxed">{NOTE}</p>
              <p className="mt-1 text-xs text-ink/55">— Priya</p>
            </MockWidget>

            <MockWidget x={176} y={468}>
              <div className="space-y-3">
                <div className="flex items-baseline justify-between">
                  <span className="text-lg font-semibold lowercase">packing list</span>
                  <span className="text-xs text-ink/55">2/5</span>
                </div>
                <ul className="space-y-1.5">
                  {PACKING.map((p) => (
                    <li key={p.t} className="flex items-center gap-3 text-sm">
                      {p.done
                        ? <span className="flex h-5 w-5 items-center justify-center rounded bg-sea text-cream"><Icon name="check" size={14} /></span>
                        : <span className="h-5 w-5 rounded border border-ink/50 bg-white" />}
                      <span className={p.done ? 'text-ink/40 line-through' : ''}>{p.t}</span>
                    </li>
                  ))}
                </ul>
                <MockAdd placeholder="add item" />
              </div>
            </MockWidget>

            {/* bottom bar: one button per feature, auto-"clicked" in turn */}
            <div className="absolute inset-x-0 bottom-4 flex justify-center">
              <div className="relative flex items-center gap-1 rounded-pill bg-cream p-2 shadow-float">
                {FEATURES.map((f, i) => (
                  <button key={f.tool} type="button" tabIndex={-1} ref={(el) => { tools.current[i] = el }} onClick={() => onPick(i)}
                    className={`pointer-events-auto inline-flex h-14 items-center gap-2 rounded-pill px-6 text-lg font-semibold lowercase transition-colors duration-300 ${i === active ? 'bg-sunset text-cream' : 'text-ink/80 hover:bg-sun'}`}>
                    <Icon name={f.icon} size={24} />{f.tool}
                  </button>
                ))}
                {cursorX !== null && (
                  <svg width="34" height="40" viewBox="0 0 17 20" className="pointer-events-none absolute top-[55%] drop-shadow-md transition-[left] duration-500 ease-in-out" style={{ left: cursorX }}>
                    <path d="M1 1L1 16L5 12.5L8 19L11 17.7L8 11.4H13.5Z" className="fill-ink stroke-cream" strokeWidth="1.4" strokeLinejoin="round" />
                  </svg>
                )}
              </div>
            </div>

            {/* "plan it for me" mascot */}
            <div className="absolute right-6 bottom-6 flex flex-col items-end gap-1">
              <span className="relative rounded-pill bg-cream px-4 py-2 text-sm font-semibold lowercase shadow-float">
                plan it for me
                <span className="absolute right-6 -bottom-1.5 h-3 w-3 rotate-45 bg-cream [clip-path:polygon(100%_0,100%_100%,0_100%)]" />
              </span>
              <Pin size={72} className="mr-2 drop-shadow-md" />
            </div>
          </div>
        </div>
      </FitWidth>
  )
}

/* ── cta (83:231) ─────────────────────────────────────────────── */

function Cta({ onGuest, onStart }: { onGuest?: () => void; onStart: () => void }) {
  return (
    <section id="get-started" className={`${NAV_TARGET} relative flex flex-col items-center gap-7 px-6 py-24 text-center sm:px-12 lg:min-h-[640px] lg:justify-center lg:py-0`}>
      <h2 className="flex flex-wrap items-baseline justify-center gap-x-[0.11em] text-[56px] font-bold sm:text-[80px] lg:text-[104px]">
        ready to
        <span className="flex items-baseline">
          <Wordmark height={0} className="mr-[0.02em] !h-auto w-[3.42em]" />?
        </span>
      </h2>
      <p className="text-lg sm:text-2xl">Start your first trip in under a minute.</p>
      <div className="flex flex-wrap justify-center gap-[14px]">
        <button type="button" onClick={onStart} className={`${PILL_BTN} bg-sunset px-[30px] py-[18px] text-cream hover:brightness-105`}>start a trip</button>
        {onGuest && <button type="button" onClick={onGuest} className={`${PILL_BTN} border-2 border-ink px-[30px] py-[18px] hover:bg-ink/5`}>continue as guest</button>}
      </div>
      <Sprite size={200} className="absolute right-16 bottom-12 hidden lg:block" />
    </section>
  )
}

/* ── footer (83:244) ──────────────────────────────────────────── */

function Footer() {
  return (
    <footer className="bg-sea px-6 py-16 sm:px-12 lg:h-[240px] lg:px-24">
      <div className="mx-auto flex max-w-[1320px] flex-col gap-8 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex flex-col gap-4">
          <Logo height={52} className="self-start" />
          <p className="text-lg">from the group chat to the destination.</p>
        </div>
        <div className="flex flex-col gap-4 lg:items-end lg:pt-[14px]">
          <p className="text-[15px]">© 2026 · all rights reserved</p>
        </div>
      </div>
    </footer>
  )
}
