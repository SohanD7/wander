import { PilotBudgetBody } from './PilotBudgetBody'
import { SavedPlacesBody } from './SavedPlacesBody'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { checklistItems } from '../../collab/checklists.mjs'
import {
  countdownText,
  countdownTick,
  deadlineLabel,
  instantToZoned,
  isSettableDeadline,
  pollDateBounds,
  pollDeadline,
  pollWaiting,
  reminderText,
  zonedTimeToInstant,
  type PollDeadlineSource,
} from '../../collab/poll-deadline.mjs'
import { amountText, tripFinances } from '../../collab/pilot-budget.mjs'
import { useTrip, useYMap, useYArray } from '../../collab/TripProvider'
import type { BudgetWidget, ChecklistWidget, MapWidget, NoteWidget, VoteWidget } from '../../collab/types'
import { Button } from '../../components/ui/Button'
import { Icon } from '../../components/ui/Icon'
import { useSession } from '../../lib/session'
import { money, total } from '../../lib/settle'
import { DealsModal } from '../budget/DealsModal'

/* Figma: "vote" / "budget" / "note" / "checklist" / "map" widgets on the Trip Space canvas. */

export function VoteBody({ w }: { w: VoteWidget }) {
  const { room, actions } = useTrip()
  const { session } = useSession()
  const votes = useYMap(room.votes)
  const members = useYMap(room.members)
  const [draft, setDraft] = useState('')

  const mine = (o: string) => !!votes[`${w.id}|${o}|${session?.id}`]
  const count = (o: string) => Object.keys(votes).filter((k) => k.startsWith(`${w.id}|${o}|`)).length
  const voters = new Set(
    Object.keys(votes)
      .filter((k) => k.startsWith(`${w.id}|`))
      .map((k) => k.split('|')[2]),
  ).size
  const max = Math.max(1, ...w.options.map((o) => count(o.id)))

  const memberIds = Object.keys(members)
  const waitingIds = pollWaiting(w.id, memberIds, memberIds, Object.keys(votes)) ?? []

  return (
    <div className="space-y-3">
      <input
        value={w.question}
        onChange={(e) => actions.patchWidget(w.id, { question: e.target.value })}
        placeholder="vote on..."
        aria-label="vote question"
        className="w-full bg-transparent text-lg font-semibold lowercase leading-snug placeholder:text-ink/40"
      />
      <ul className="space-y-2">
        {w.options.map((o, i) => {
          const n = count(o.id)
          return (
            <VoteOption
              key={o.id}
              n={n}
              max={max}
              mine={mine(o.id)}
              label={o.text || `option ${i + 1}`}
              names={Object.keys(votes)
                .filter((k) => k.startsWith(w.id + '|' + o.id + '|'))
                .map((k) => members[k.split('|')[2]]?.name ?? 'Trip member')
                .join(', ')}
              toggle={() => actions.toggleVote(w.id, o.id)}
              remove={() => actions.removeVoteOption(w.id, o.id)}
            >
              <input
                value={o.text}
                onChange={(e) =>
                  actions.patchWidget(w.id, {
                    options: w.options.map((x) => (x.id === o.id ? { ...x, text: e.target.value } : x)),
                  })
                }
                placeholder={`option ${['one', 'two', 'three', 'four', 'five'][i] ?? i + 1}`}
                aria-label={`option ${i + 1}`}
                className="relative min-w-0 flex-1 bg-transparent text-sm font-semibold lowercase placeholder:text-ink/40"
              />
            </VoteOption>
          )
        })}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          const text = draft.trim()
          if (!text) return
          actions.patchWidget(w.id, { options: [...w.options, { id: `o_${Date.now().toString(36)}`, text }] })
          setDraft('')
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="add an option"
          className="h-9 min-w-0 flex-1 rounded-pill bg-white/70 px-4 text-sm"
        />
        <Button small variant="cream" type="submit" aria-label="add option">
          <Icon name="plus" size={14} />
        </Button>
      </form>
      {w.nativePoll && (
        <NativePollStatus
          state={w.nativePoll.state}
          unsupported={w.nativePoll.reason === 'poll_unsupported'}
        />
      )}
      <p className="text-xs text-ink/55">
        {voters} of {Math.max(w.eligible, voters)} voted · {w.closes}
      </p>
      <PollDeadline
        poll={w}
        question={w.question}
        waiting={waitingIds.map((id) => (id === session?.id ? 'you' : (members[id]?.name ?? 'Trip member')))}
        reminderNames={waitingIds.filter((id) => id !== session?.id).map((id) => members[id]?.name ?? 'Trip member')}
        link={location.origin + location.pathname}
        onDue={(value, timeZone) => actions.setPollDue(w.id, value, timeZone)}
      />
    </div>
  )
}

/** The viewer's own IANA time zone (falls back to UTC if the browser won't say). */
const viewerTimeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** Re-render on a schedule that matches the countdown's precision (every second in the last hour). */
function useCountdown(at: number | undefined) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (at === undefined) return
    const delay = countdownTick(at, now)
    if (delay === null) return
    const t = setTimeout(() => setNow(Date.now()), delay)
    return () => clearTimeout(t)
  }, [at, now])
  return now
}

/**
 * Deadline (date + time, in the viewer's time zone) with a live countdown, who hasn't voted, and a
 * copy-to-clipboard reminder for the group chat. Nothing is sent automatically: the organizer pastes the
 * reminder into the chat themselves.
 */
export function PollDeadline({
  poll,
  waiting,
  reminderNames,
  question,
  link,
  onDue,
}: {
  poll: PollDeadlineSource
  waiting: string[]
  reminderNames: string[]
  question: string
  link?: string
  /** ISO instant (or '' to clear) plus the setter's zone. May return or resolve to an error message. */
  onDue: (dueAt: string, timeZone: string) => unknown
}) {
  const [copied, setCopied] = useState(false)
  const [manualCopy, setManualCopy] = useState(false)
  const [draft, setDraft] = useState<{ date: string; time: string } | null>(null)
  const [problem, setProblem] = useState('')
  const zone = viewerTimeZone()
  const deadline = pollDeadline(poll)
  const now = useCountdown(deadline?.at)
  const closed = !!deadline && deadline.at <= now
  const { today, max } = pollDateBounds(now)
  const shown = draft ?? (deadline ? instantToZoned(deadline.at, zone) : { date: '', time: '' })
  const exact = deadline ? deadlineLabel(deadline, zone) : ''
  const setterZone = deadline && deadline.timeZone !== zone && !deadline.legacy ? deadlineLabel(deadline) : ''
  const reminder = reminderText({ question, poll, names: reminderNames, link })
  const change = async (next: { date: string; time: string }) => {
    setProblem('')
    if (!next.date || !next.time) return setDraft(next)
    const at = zonedTimeToInstant(next.date, next.time, zone)
    if (!isSettableDeadline(at)) {
      setDraft(next)
      return setProblem(at <= Date.now() ? 'Pick a time that’s still ahead.' : 'Pick a deadline within two years.')
    }
    setDraft(null)
    const error = await onDue(new Date(at).toISOString(), zone)
    if (typeof error === 'string' && error) setProblem(error)
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reminder)
      setManualCopy(false)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
      setManualCopy(true)
    }
  }
  return (
    <div className="space-y-1.5 text-xs text-ink/55">
      {deadline && (
        <p title={exact + (setterZone ? ' · set as ' + setterZone : '')}>
          <span className={'font-semibold ' + (closed ? 'text-sunset' : 'text-ink/80')} aria-live="polite">
            {countdownText(deadline.at, now)}
          </span>{' '}
          · {exact}
        </p>
      )}
      <fieldset className="flex flex-wrap items-center gap-2">
        <legend className="sr-only">Poll deadline</legend>
        <span>{deadline ? 'change deadline' : 'set a deadline'}</span>
        <input
          type="date"
          value={shown.date}
          min={today}
          max={max}
          onChange={(e) => void change({ date: e.target.value, time: shown.time || '18:00' })}
          aria-label="deadline date"
          className="h-7 rounded-pill bg-white/70 px-2 text-xs text-ink"
        />
        <input
          type="time"
          value={shown.time}
          onChange={(e) => void change({ date: shown.date, time: e.target.value })}
          aria-label="deadline time"
          className="h-7 rounded-pill bg-white/70 px-2 text-xs text-ink"
        />
        {deadline && (
          <button
            type="button"
            onClick={() => {
              setDraft(null)
              setProblem('')
              void onDue('', zone)
            }}
            className="rounded-pill px-2 py-0.5 font-semibold text-ink/60 hover:bg-white/70"
          >
            clear
          </button>
        )}
      </fieldset>
      {problem && (
        <p role="alert" className="text-sunset">
          {problem}
        </p>
      )}
      {waiting.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {closed ? 'didn’t vote' : 'waiting on'} {waiting.join(', ')}
          </span>
          {reminderNames.length > 0 && !closed && (
            <button
              type="button"
              onClick={() => void copy()}
              className="rounded-pill bg-white/70 px-2.5 py-0.5 font-semibold text-ink/80 hover:bg-white"
            >
              {copied ? 'copied ✓' : 'copy reminder'}
            </button>
          )}
        </div>
      )}
      {manualCopy && reminderNames.length > 0 && (
        <label className="block space-y-1">
          <span>Copy this reminder manually</span>
          <textarea
            readOnly
            value={reminder}
            onFocus={(event) => event.currentTarget.select()}
            className="w-full rounded-card bg-white/70 p-2 text-ink"
          />
        </label>
      )}
    </div>
  )
}

export function NativePollStatus({ state, unsupported }: { state: string; unsupported?: boolean }) {
  return (
    <p className="text-xs text-ink/55" role="status">
      {state === 'sent'
        ? 'iMessage poll accepted · select all that apply'
        : state === 'failed'
          ? unsupported
            ? 'Native polls unavailable on this line · vote here'
            : 'iMessage poll failed · vote here'
          : state === 'uncertain'
            ? 'iMessage delivery unconfirmed · vote here'
            : 'Sending iMessage poll…'}
      <span className="block">iMessage votes sync here. Canvas edits and votes stay on this board.</span>
    </p>
  )
}

export function BudgetBody({ w }: { w: BudgetWidget }) {
  return w.purpose === 'preferences' ? <PilotBudgetBody /> : <LegacyBudgetBody />
}
function LegacyBudgetBody() {
  const { room } = useTrip()
  const meta = useYMap(room.meta)
  const expenses = Object.values(useYMap(room.expenses))
  const memberCount = Object.keys(useYMap(room.members)).length
  const { spending } = tripFinances(meta, expenses)
  if (spending.some(({ currency }) => currency !== 'USD')) {
    return (
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Expenses</h3>
        {spending.map((entry) => (
          <div key={entry.currency}>{amountText(entry)}</div>
        ))}
        <Link to="budget" className="text-sm underline">
          See expenses
        </Link>
      </div>
    )
  }
  const members = new Set(expenses.flatMap((e) => e.splitAmong ?? [])).size || memberCount || 1
  const spent = total(expenses)
  const budget = Number(meta.budget) || 0
  return <ExpenseWidget spent={spent} budget={budget} members={members} />
}

export function ExpenseWidget({
  spent,
  budget,
  members,
  onOpen,
}: {
  spent: number
  budget: number
  members: number
  onOpen?: () => void
}) {
  const [deals, setDeals] = useState(false)

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold">Expenses</h3>
        <div className="text-3xl font-semibold tabular-nums">{money(spent)}</div>
        <div className="text-sm text-ink/60">{budget ? `of ${money(budget)} budget` : 'spent so far'}</div>
      </div>
      {budget > 0 && (
        <div className="h-3 overflow-hidden rounded-full bg-white/70">
          <div
            className="h-full rounded-full bg-sunset transition-all"
            style={{ width: `${Math.min(100, (spent / budget) * 100)}%` }}
          />
        </div>
      )}
      <div className="flex justify-between text-sm">
        <span className="text-ink/60">about each</span>
        <b className="tabular-nums">{money(spent / members)}</b>
      </div>
      <div className="flex gap-2">
        {onOpen ? (
          <Button small variant="sea" className="flex-1" onClick={onOpen}>
            see full budget
          </Button>
        ) : (
          <Link to="budget" className="flex-1">
            <Button small variant="sea" className="w-full">
              see full budget
            </Button>
          </Link>
        )}
        <Button small variant="cream" onClick={() => setDeals(true)}>
          find deals
        </Button>
      </div>
      <DealsModal open={deals} onOpenChange={setDeals} />
    </div>
  )
}

export function NoteBody({ w }: { w: NoteWidget }) {
  const { room, actions } = useTrip()
  const members = useYMap(room.members)
  const author = w.source?.senderId ? (members[w.source.senderId]?.name ?? w.author) : w.author
  return (
    <div>
      <NoteField value={w.text} onChange={(e) => actions.patchWidget(w.id, { text: e.target.value })} />
      <p className="mt-1 text-xs text-ink/55">— {author}</p>
    </div>
  )
}

export function ChecklistBody({ w }: { w: ChecklistWidget }) {
  const { room, actions } = useTrip()
  const checks = useYMap(room.checks)
  const members = useYMap(room.members)
  useYMap(room.doc.getMap('checklistModels'))
  useYMap(room.doc.getMap('checklistItems'))
  useYArray(room.doc.getArray<string>(`checklistOrder:${w.id}`))
  const items = checklistItems(room.doc, w)
  const [draft, setDraft] = useState('')
  const done = items.filter((i) => checks[`${w.id}|${i.id}`]).length
  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between">
        <input
          value={w.title}
          onChange={(e) => actions.patchWidget(w.id, { title: e.target.value })}
          placeholder="list title..."
          aria-label="list title"
          className="min-w-0 flex-1 bg-transparent text-lg font-semibold lowercase placeholder:text-ink/40"
        />
        <span className="text-xs text-ink/55">
          {done}/{items.length}
        </span>
      </div>
      <ul className="space-y-1.5">
        {items.map((i) => {
          const on = !!checks[`${w.id}|${i.id}`]
          return (
            <CheckItem
              key={i.id}
              on={on}
              label={`check off ${i.text || 'item'}`}
              toggle={() => actions.toggleCheck(w.id, i.id)}
              remove={() => actions.removeChecklistItem(w.id, i.id)}
            >
              <input
                value={i.text}
                onChange={(e) => actions.editChecklistItem(w.id, i.id, e.target.value)}
                placeholder="first item"
                aria-label="list item"
                className={`min-w-0 flex-1 bg-transparent placeholder:text-ink/40 ${on ? 'text-ink/40 line-through' : ''}`}
              />
            </CheckItem>
          )
        })}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          const text = draft.trim()
          if (!text) return
          actions.addChecklistItem(w.id, text)
          setDraft('')
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="add item"
          className="h-9 min-w-0 flex-1 rounded-pill bg-white/70 px-4 text-sm"
        />
        <Button small variant="cream" type="submit" aria-label="add item">
          <Icon name="plus" size={14} />
        </Button>
      </form>
      {w.source && (
        <p className="text-xs text-ink/55">— {members[w.source.senderId]?.name ?? w.source.author}</p>
      )}
    </div>
  )
}

/** Keyless Google Maps embed of a free-text place; anyone can retype the place for the whole group. */
export function MapBody({ w }: { w: MapWidget }) {
  return w.purpose === 'saved-places' ? <SavedPlacesBody /> : <LegacyMapBody w={w} />
}
function LegacyMapBody({ w }: { w: MapWidget }) {
  const { actions } = useTrip()
  return <PlaceMap place={w.place} save={(place) => actions.patchWidget(w.id, { place })} />
}
export function PlaceMap({ place, save }: { place: string; save: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft !== null && draft.trim() !== place) save(draft.trim())
    setDraft(null)
  }
  return (
    <>
      <form
        className="mb-3 flex shrink-0 items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          commit()
        }}
      >
        <Icon name="pin" size={18} className="text-sea" />
        <input
          value={draft ?? place}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          placeholder="search a place"
          className="h-9 min-w-0 flex-1 rounded-pill bg-white/70 px-4 text-sm lowercase"
        />
      </form>
      {place ? (
        <iframe
          title={`map of ${place}`}
          loading="lazy"
          className="min-h-0 w-full flex-1 rounded-2xl border-0 bg-white/70"
          src={`https://maps.google.com/maps?q=${encodeURIComponent(place)}&z=11&output=embed`}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center rounded-2xl bg-white/70 text-sm text-ink/50">
          type a place to drop a pin
        </div>
      )}
    </>
  )
}

export function VoteOption({
  n,
  max,
  mine,
  names,
  label,
  toggle,
  remove,
  children,
}: {
  n: number
  max: number
  mine: boolean
  names: string
  label: string
  toggle: () => void
  remove: () => void
  children: React.ReactNode
}) {
  return (
    <li
      className={`group relative flex h-12 items-center gap-1 overflow-hidden rounded-pill border-2 pr-1.5 pl-4 transition ${mine ? 'border-sea bg-white' : 'border-transparent bg-white/70 hover:border-sea/40'}`}
    >
      <span
        className="pointer-events-none absolute inset-y-0 left-0 bg-sea/25 transition-all"
        style={{ width: `${(n / max) * 100}%` }}
      />
      {children}
      <button
        onClick={() => toggle()}
        title={names || 'No votes yet'}
        aria-pressed={mine}
        aria-label={`vote for ${label}`}
        className="relative flex h-8 items-center gap-1 rounded-pill px-2.5 text-sm font-semibold tabular-nums hover:bg-sea/20"
      >
        {mine && <Icon name="check" size={16} />}
        {n}
      </button>
      <button
        onClick={() => remove()}
        aria-label={`delete ${label}`}
        className="relative rounded-full px-2 text-ink/35 hover:bg-ink/10 hover:text-ink sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
      >
        ×
      </button>
    </li>
  )
}

export function CheckItem({
  on,
  label,
  toggle,
  remove,
  children,
}: {
  on: boolean
  label: string
  toggle: () => void
  remove: () => void
  children: React.ReactNode
}) {
  return (
    <li className="group flex items-center gap-3 text-sm">
      <input
        type="checkbox"
        checked={on}
        onChange={() => toggle()}
        aria-label={label}
        className="h-5 w-5 shrink-0 cursor-pointer accent-sea"
      />
      {children}
      <button
        onClick={() => remove()}
        aria-label={`delete ${label}`}
        className="rounded-full px-2 text-ink/35 hover:bg-ink/10 hover:text-ink sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
      >
        ×
      </button>
    </li>
  )
}

export function NoteField(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      placeholder="write something for the crew…"
      rows={5}
      className="w-full resize-none rounded-2xl bg-transparent text-base leading-relaxed placeholder:text-ink/40"
    />
  )
}
