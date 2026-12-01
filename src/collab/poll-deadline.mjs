/**
 * Poll deadlines and the "who hasn't voted" list, shared by the canvas, the hosted server and Wanda.
 *
 * A poll's deadline is an absolute instant: `dueAt` (ISO 8601 UTC, e.g. "2026-12-04T02:00:00.000Z")
 * plus `dueTz`, the IANA time zone of the person who set it (used for labels and for reading legacy data).
 *
 * Older polls stored only `due`, a calendar date (YYYY-MM-DD). Those stay readable: a legacy date means
 * the end of that day (23:59:59.999) in `dueTz` when known, otherwise in UTC. Nothing is rewritten.
 *
 * Polls without a deadline behave exactly as before: `closes` keeps its free text ("no deadline").
 * Setting a deadline also rewrites `closes` (e.g. "reply by fri, dec 4, 6:00 pm pst") so every existing
 * place that shows `closes` stays correct.
 */
const ISO = /^\d{4}-\d{2}-\d{2}$/
const DAY = 86400000

/** A real calendar date (rejects 2026-13-45 and Feb 30). */
export function isPollDate(value) {
  if (typeof value !== 'string' || !ISO.test(value)) return false
  const t = Date.parse(value + 'T00:00:00Z')
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value
}

/** A usable IANA time zone name ("America/New_York", "UTC"). */
export function isTimeZone(value) {
  if (typeof value !== 'string' || !value || value.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(value)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** Deadlines may be set up to two years out (same bound as the original date-only picker). */
export function pollDateBounds(now = Date.now()) {
  const max = new Date(now)
  const month = max.getUTCMonth()
  max.setUTCFullYear(max.getUTCFullYear() + 2)
  if (max.getUTCMonth() !== month) max.setUTCDate(0)
  return { today: new Date(now).toISOString().slice(0, 10), max: max.toISOString().slice(0, 10) }
}

/** Latest instant a deadline may be set to: the end of the max day, in UTC. */
export function maxDeadline(now = Date.now()) {
  return Date.parse(pollDateBounds(now).max + 'T23:59:59.999Z')
}

/** Legacy check, still used for date-only input from older clients. */
export function isSettablePollDate(value, now = Date.now()) {
  if (!isPollDate(value)) return false
  const { today, max } = pollDateBounds(now)
  return today <= value && value <= max
}

/** A deadline instant (ms) that is in the future and within the max bound. */
export function isSettableDeadline(at, now = Date.now()) {
  return Number.isFinite(at) && at > now && at <= maxDeadline(now)
}

// ---- time zone arithmetic (no dependencies; Intl only) ----

function zonedParts(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  }).formatToParts(new Date(ms))
  const get = (type) => parts.find((p) => p.type === type)?.value
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    second: Number(get('second')),
    weekday: get('weekday'),
  }
}

/** Offset of `timeZone` from UTC at instant `ms`, in ms (e.g. -8h for PST). */
function offsetAt(ms, timeZone) {
  const p = zonedParts(ms, timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return asUtc - Math.floor(ms / 1000) * 1000
}

/**
 * The instant at which the wall clock in `timeZone` reads `date` (YYYY-MM-DD) `time` (HH:MM).
 * DST: a time skipped by a spring-forward gap resolves to the same wall time shifted forward by the gap
 * (02:30 → 03:30); an ambiguous fall-back time resolves to its first occurrence.
 */
export function zonedTimeToInstant(date, time, timeZone) {
  if (!isPollDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time ?? '') || !isTimeZone(timeZone)) return NaN
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  const wall = Date.UTC(y, m - 1, d, hh, mm)
  // Try both offsets around the wall time and keep the earliest that reads back correctly.
  const candidates = [...new Set([offsetAt(wall - DAY / 2, timeZone), offsetAt(wall + DAY / 2, timeZone)])]
    .map((offset) => wall - offset)
    .sort((a, b) => a - b)
  for (const at of candidates) {
    const p = zonedParts(at, timeZone)
    if (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) === wall) return at
  }
  // Spring-forward gap: no instant shows this wall time. Use the pre-gap offset (moves it forward).
  return wall - offsetAt(wall - DAY / 2, timeZone)
}

/** Wall-clock date and time of `ms` in `timeZone`, for prefilling date/time inputs. */
export function instantToZoned(ms, timeZone) {
  const p = zonedParts(ms, timeZone)
  const pad = (n) => String(n).padStart(2, '0')
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` }
}

// ---- reading a poll's deadline ----

/**
 * The poll's deadline as `{ at, timeZone, legacy }`, or null when it has none.
 * Accepts a widget-like object ({ dueAt, dueTz, due }) or, for old callers, a bare legacy date string.
 */
export function pollDeadline(poll) {
  if (typeof poll === 'string') poll = { due: poll }
  if (!poll || typeof poll !== 'object') return null
  const timeZone = isTimeZone(poll.dueTz) ? poll.dueTz : 'UTC'
  if (typeof poll.dueAt === 'string') {
    const at = Date.parse(poll.dueAt)
    if (Number.isFinite(at) && /Z$/.test(poll.dueAt)) return { at, timeZone, legacy: false }
  }
  if (isPollDate(poll.due)) {
    // End of the legacy day: one ms before the next day starts in that zone.
    const next = new Date(Date.parse(poll.due + 'T00:00:00Z') + DAY).toISOString().slice(0, 10)
    return { at: zonedTimeToInstant(next, '00:00', timeZone) - 1, timeZone, legacy: true }
  }
  return null
}

/** "Fri, Dec 4, 6:00 PM PST" in `timeZone` (defaults to the deadline's own zone). */
export function deadlineLabel(deadline, timeZone = deadline?.timeZone, locale = 'en-US') {
  if (!deadline) return ''
  const zone = isTimeZone(timeZone) ? timeZone : 'UTC'
  return new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })
    .format(new Date(deadline.at))
    .replace(/ /g, ' ')
    .replace(/, (\d{1,2}:\d{2})/, ', $1')
    .replace(/ at /, ', ')
}

/**
 * Live countdown text. Units step down as the deadline approaches:
 * "2d 4h left" (≥ 1 day) → "3h 12m left" (≥ 1 hour) → "closing in 5 min" (< 1 hour) → "closed".
 */
export function countdownText(at, now = Date.now()) {
  const left = at - now
  if (!Number.isFinite(left) || left <= 0) return 'closed'
  const minutes = Math.floor(left / 60000)
  if (left < 3600000) return 'closing in ' + Math.max(1, Math.ceil(left / 60000)) + ' min'
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  if (days >= 1) return days + 'd ' + hours + 'h left'
  return hours + 'h ' + (minutes % 60) + 'm left'
}

/** How soon the countdown text can next change, so the client can tick efficiently. */
export function countdownTick(at, now = Date.now()) {
  const left = at - now
  if (left <= 0) return null
  return left < 3600000 ? 1000 : 30000
}

/** A formatted reply-by line for `closes`, or null when there is no deadline. */
export function replyByText(poll) {
  const deadline = pollDeadline(poll)
  return deadline ? 'reply by ' + deadlineLabel(deadline).toLowerCase() : null
}

/** True once the deadline has passed. */
export function isPastDue(poll, now = Date.now()) {
  const deadline = pollDeadline(poll)
  return !!deadline && deadline.at <= now
}

/**
 * Fields to write onto a poll widget for a new deadline (or to clear it with `at` null).
 * Clearing restores the original "no deadline" text. Legacy `due` is dropped once replaced.
 */
export function deadlineFields(widget, at, timeZone) {
  const rest = { ...widget }
  delete rest.due
  delete rest.dueAt
  delete rest.dueTz
  if (at === null) return { ...rest, closes: 'no deadline' }
  const zone = isTimeZone(timeZone) ? timeZone : 'UTC'
  const next = { ...rest, dueAt: new Date(at).toISOString(), dueTz: zone }
  return { ...next, closes: replyByText(next) }
}

/**
 * Validate a deadline edit from a browser: `{ value, tz }` where value is an ISO instant, a legacy
 * YYYY-MM-DD date from an older client, or '' to clear. Returns `{ at, timeZone }`, `{ clear: true }`
 * or `{ error }`.
 */
export function parseDeadlineEdit(value, tz, now = Date.now()) {
  if (value === '' || value === null) return { clear: true }
  const timeZone = isTimeZone(tz) ? tz : 'UTC'
  let at
  if (isPollDate(value)) at = pollDeadline({ due: value, dueTz: timeZone }).at
  else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/.test(value))
    at = Date.parse(value)
  else return { error: 'Pick a date and time for the deadline.' }
  if (!Number.isFinite(at)) return { error: 'Pick a date and time for the deadline.' }
  if (at <= now) return { error: 'Pick a deadline that’s still in the future.' }
  if (at > maxDeadline(now)) return { error: 'Pick a deadline within the next two years.' }
  return { at, timeZone }
}

// ---- natural-language deadlines for Wanda ("reply by friday 6pm") ----

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DEADLINE_LEAD = /(?:^|\s)(?:reply|vote|respond|answer)\s+by\s+|(?:^|\s)(?:closes?|deadline|due)\s*(?:by|on|at|:)?\s+/i

function parseClock(text) {
  const t = text.trim().toLowerCase()
  if (!t) return null
  if (t === 'noon') return '12:00'
  if (t === 'midnight') return '23:59'
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/.exec(t)
  if (!m) return undefined
  let hour = Number(m[1])
  const minute = Number(m[2] ?? 0)
  const meridiem = m[3]?.[0]
  if (minute > 59) return undefined
  if (meridiem) {
    if (hour < 1 || hour > 12) return undefined
    hour = (hour % 12) + (meridiem === 'p' ? 12 : 0)
  } else if (!m[2] || hour > 23) return undefined
  return String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0')
}

const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10)

/**
 * Parse a deadline phrase such as "friday 6pm", "tomorrow at noon", "dec 4 5:30pm", "12/4", "tonight",
 * "2026-12-04 18:00". A day without a time means the end of that day. Interpreted in `timeZone`.
 * Returns { at, timeZone } | { error } | null (nothing that looks like a deadline).
 */
export function parseDeadlinePhrase(phrase, timeZone, now = Date.now()) {
  const zone = isTimeZone(timeZone) ? timeZone : 'UTC'
  let text = String(phrase ?? '')
    .toLowerCase()
    .replace(/[.!?]+$/, '')
    .replace(/\b(?:this|next)\s+(?=\w)/, (w) => (w.startsWith('next') ? 'next ' : ''))
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return null
  const today = instantToZoned(now, zone).date
  const todayWeekday = new Date(Date.parse(today + 'T12:00:00Z')).getUTCDay()
  let date, defaultTime = '23:59', next = false
  if (text.startsWith('next ')) {
    next = true
    text = text.slice(5)
  }
  let m
  if ((m = /^(today|tonight|tomorrow|tmrw|tmr)\b\s*(?:at\s+)?(.*)$/.exec(text))) {
    date = m[1] === 'today' || m[1] === 'tonight' ? today : addDays(today, 1)
    if (m[1] === 'tonight') defaultTime = '20:00'
    text = m[2]
  } else if ((m = /^(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)[a-z]*\b\s*(?:at\s+)?(.*)$/.exec(text))) {
    const target = WEEKDAYS.indexOf(m[1].slice(0, 3))
    let ahead = (target - todayWeekday + 7) % 7
    if (next && ahead === 0) ahead = 7
    date = addDays(today, ahead)
    text = m[2]
  } else if ((m = /^(\d{4}-\d{2}-\d{2})\b\s*(?:at\s+|t)?(.*)$/.exec(text))) {
    date = m[1]
    text = m[2]
  } else if (
    (m = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b\s*(?:at\s+)?(.*)$/.exec(text)) ||
    (m = /^(\d{1,2})\/(\d{1,2})\b\s*(?:at\s+)?(.*)$/.exec(text))
  ) {
    const month = isNaN(Number(m[1])) ? MONTHS.indexOf(m[1].slice(0, 3)) + 1 : Number(m[1])
    const day = Number(m[2])
    const year = Number(today.slice(0, 4))
    const pad = (n) => String(n).padStart(2, '0')
    date = `${year}-${pad(month)}-${pad(day)}`
    if (isPollDate(date) && date < today) date = `${year + 1}-${pad(month)}-${pad(day)}`
    text = m[3]
  } else {
    // A bare time ("6pm") means the next time the clock reads that.
    const clock = parseClock(text.replace(/^at\s+/, ''))
    if (!clock) return null
    date = today
    text = clock
  }
  if (!isPollDate(date)) return { error: 'That date isn’t on the calendar. Something like “dec 4 6pm” works.' }
  const clock = text ? parseClock(text.replace(/^at\s+/, '')) : defaultTime
  if (!clock) return { error: 'I didn’t catch that time. Something like “friday 6pm” works.' }
  let at = zonedTimeToInstant(date, clock, zone)
  if (at <= now && date === today && !/^(today|tonight)/.test(String(phrase).toLowerCase().trim()))
    at = zonedTimeToInstant(addDays(date, /^\d/.test(String(phrase).trim()) ? 1 : 7), clock, zone)
  if (at <= now) return { error: 'That time has already passed. Pick a deadline in the future.' }
  if (at > maxDeadline(now)) return { error: 'Pick a deadline within the next two years.' }
  return { at, timeZone: zone }
}

/**
 * Split "Dinner? reply by friday 6pm" or a trailing "| reply by friday 6pm" option off poll text.
 * Returns { rest, phrase } when a deadline lead-in is present, otherwise null.
 */
export function splitDeadline(text) {
  const match = DEADLINE_LEAD.exec(text)
  if (!match) return null
  return { rest: text.slice(0, match.index).trim(), phrase: text.slice(match.index + match[0].length).trim() }
}

// ---- who still has to vote ----

/** Member ids (in member order) who have not voted on this poll yet. */
export function waitingOn(pollId, memberIds, voteKeys) {
  const voted = new Set()
  for (const key of voteKeys) {
    const [widget, , voter] = String(key).split('|')
    if (widget === pollId && voter) voted.add(voter)
  }
  return [...memberIds].filter((id) => !voted.has(id))
}

/**
 * Who still has to vote, or null when that can't be known reliably.
 * `rosterIds` is the active group (people who left are not listed); every vote must come from a known
 * member (`memberIds`), otherwise votes and members don't line up (e.g. demo seed votes) and we show nothing
 * rather than a wrong list. Time doesn't change who has voted, so this is the same before and after the
 * deadline; callers decide whether to offer reminders (not after a poll has closed).
 */
export function pollWaiting(pollId, rosterIds, memberIds, voteKeys) {
  const members = new Set(memberIds)
  const keys = [...voteKeys]
  for (const key of keys) {
    const [widget, , voter] = String(key).split('|')
    if (widget === pollId && voter && !members.has(voter)) return null
  }
  return waitingOn(pollId, rosterIds, keys)
}

/**
 * A ready-to-paste group chat reminder that names only the people who haven't voted.
 * The organizer sends it themselves, so nothing is texted automatically. The deadline is shown with its
 * time and time zone ("by fri, dec 4, 6:00 pm pst"), in the zone it was set in.
 */
export function reminderText({ question, poll, due, names, link }) {
  const deadline = pollDeadline(poll ?? due)
  const who = names.length ? names.join(', ') + ': ' : ''
  const when = deadline ? ' by ' + deadlineLabel(deadline).toLowerCase() : ''
  const q = String(question || '').trim() || 'our trip poll'
  return `${who}quick reminder to vote on "${q}"${when} 🗳️${link ? ' ' + link : ''}`
}
