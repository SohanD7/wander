import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  countdownText,
  countdownTick,
  deadlineFields,
  deadlineLabel,
  instantToZoned,
  isPastDue,
  isPollDate,
  isSettableDeadline,
  isSettablePollDate,
  maxDeadline,
  parseDeadlineEdit,
  parseDeadlinePhrase,
  pollDeadline,
  pollWaiting,
  reminderText,
  replyByText,
  splitDeadline,
  waitingOn,
  zonedTimeToInstant,
} from '../../src/collab/poll-deadline.mjs'
import { editCanvas } from './edits.mjs'
import { boardView } from './view.mjs'

const NOW = Date.parse('2026-11-24T15:00:00Z')

describe('poll reply-by dates', () => {
  it('accepts only real calendar dates', () => {
    expect(isPollDate('2026-12-04')).toBe(true)
    for (const bad of ['2026-13-45', '2027-02-30', '12/04/2026', '', null, 20261204, { x: 1 }]) expect(isPollDate(bad)).toBe(false)
  })
  it('keeps the legacy date-only bounds for older clients', () => {
    expect(isSettablePollDate('2026-11-24', NOW)).toBe(true)
    expect(isSettablePollDate('2026-11-23', NOW)).toBe(false)
    expect(isSettablePollDate('2028-11-24', NOW)).toBe(true)
    expect(isSettablePollDate('2028-11-25', NOW)).toBe(false)
  })
  it('formats closes text with the time and time zone it was set in', () => {
    expect(replyByText({ dueAt: '2026-12-05T02:00:00.000Z', dueTz: 'America/Los_Angeles' })).toBe('reply by fri, dec 4, 6:00 pm pst')
    expect(replyByText({ dueAt: '2026-12-04T18:00:00.000Z', dueTz: 'UTC' })).toBe('reply by fri, dec 4, 6:00 pm utc')
    expect(replyByText(undefined)).toBe(null)
    expect(replyByText({})).toBe(null)
  })
  it('flags past-due polls by instant', () => {
    const poll = { dueAt: '2026-11-24T15:00:00.000Z', dueTz: 'UTC' }
    expect(isPastDue(poll, NOW - 1)).toBe(false)
    expect(isPastDue(poll, NOW)).toBe(true)
    expect(isPastDue(undefined, NOW)).toBe(false)
  })
})

describe('legacy date-only deadlines', () => {
  it('reads a legacy date as the end of that day in UTC when no zone is known', () => {
    const d = pollDeadline({ due: '2026-12-04' })
    expect(d).toEqual({ at: Date.parse('2026-12-04T23:59:59.999Z'), timeZone: 'UTC', legacy: true })
    expect(pollDeadline('2026-12-04').at).toBe(d.at)
  })
  it('uses the setter time zone for the end of a legacy day when known', () => {
    expect(new Date(pollDeadline({ due: '2026-12-04', dueTz: 'America/New_York' }).at).toISOString()).toBe('2026-12-05T04:59:59.999Z')
    // DST: Nov 1 2026 is 25 hours long in New York; the end of day is still 23:59:59.999 local (EST).
    expect(new Date(pollDeadline({ due: '2026-11-01', dueTz: 'America/New_York' }).at).toISOString()).toBe('2026-11-02T04:59:59.999Z')
  })
  it('prefers dueAt over a stale legacy date and ignores malformed values', () => {
    expect(pollDeadline({ due: '2026-12-04', dueAt: '2026-12-01T10:00:00.000Z' }).at).toBe(Date.parse('2026-12-01T10:00:00Z'))
    expect(pollDeadline({ dueAt: 'friday' })).toBe(null)
    expect(pollDeadline({ dueAt: '2026-12-01T10:00:00' })).toBe(null)
    expect(pollDeadline({ dueAt: '2026-12-01T10:00:00.000Z', dueTz: 'Mars/Olympus' }).timeZone).toBe('UTC')
  })
  it('migrates on the next edit without losing the poll', () => {
    const w = { id: 'p', type: 'vote', question: 'Q', options: [], due: '2026-12-04', closes: 'reply by fri, dec 4' }
    const next = deadlineFields(w, Date.parse('2026-12-05T02:00:00Z'), 'America/Los_Angeles')
    expect(next).toMatchObject({ id: 'p', question: 'Q', dueAt: '2026-12-05T02:00:00.000Z', dueTz: 'America/Los_Angeles' })
    expect('due' in next).toBe(false)
    const cleared = deadlineFields(next, null)
    expect(cleared.closes).toBe('no deadline')
    expect(['due', 'dueAt', 'dueTz'].some((k) => k in cleared)).toBe(false)
  })
})

describe('deadline validation', () => {
  it('requires a future instant within the two-year bound', () => {
    expect(isSettableDeadline(NOW + 60000, NOW)).toBe(true)
    expect(isSettableDeadline(NOW, NOW)).toBe(false)
    expect(isSettableDeadline(NOW - 1, NOW)).toBe(false)
    expect(isSettableDeadline(maxDeadline(NOW), NOW)).toBe(true)
    expect(isSettableDeadline(maxDeadline(NOW) + 1, NOW)).toBe(false)
    expect(isSettableDeadline(NaN, NOW)).toBe(false)
  })
  it('parses edits from browsers and refuses bad input', () => {
    expect(parseDeadlineEdit('', 'UTC', NOW)).toEqual({ clear: true })
    expect(parseDeadlineEdit('2026-11-25T02:00:00.000Z', 'America/Chicago', NOW)).toEqual({ at: Date.parse('2026-11-25T02:00:00Z'), timeZone: 'America/Chicago' })
    expect(parseDeadlineEdit('2026-11-25T02:00:00.000Z', 'Not/AZone', NOW).timeZone).toBe('UTC')
    // An older client sending a date gets the end of that day in its zone.
    expect(parseDeadlineEdit('2026-11-24', 'UTC', NOW).at).toBe(Date.parse('2026-11-24T23:59:59.999Z'))
    for (const bad of ['2026-11-24T14:00:00.000Z', '2030-01-01T00:00:00.000Z'])
      expect(parseDeadlineEdit(bad, 'UTC', NOW).error).toMatch(/future|two years/)
    for (const bad of ['friday', '2026-11-25T02:00:00+01:00', 12, {}, '2026-13-45'])
      expect(parseDeadlineEdit(bad, 'UTC', NOW).error).toBeTruthy()
  })
})

describe('countdown', () => {
  const at = NOW + 10 * 864e5
  const left = (ms) => countdownText(at, at - ms)
  it('steps down through each unit at the boundaries', () => {
    expect(left(2 * 864e5 + 4 * 36e5 + 59 * 6e4)).toBe('2d 4h left')
    expect(left(864e5)).toBe('1d 0h left')
    expect(left(864e5 - 1)).toBe('23h 59m left')
    expect(left(3 * 36e5 + 12 * 6e4 + 30000)).toBe('3h 12m left')
    expect(left(36e5)).toBe('1h 0m left')
    expect(left(36e5 - 1)).toBe('closing in 60 min')
    expect(left(5 * 6e4)).toBe('closing in 5 min')
    expect(left(4 * 6e4 + 1)).toBe('closing in 5 min')
    expect(left(1000)).toBe('closing in 1 min')
    expect(left(0)).toBe('closed')
    expect(left(-5000)).toBe('closed')
  })
  it('ticks every second in the last hour and stops once closed', () => {
    expect(countdownTick(at, at - 2 * 36e5)).toBe(30000)
    expect(countdownTick(at, at - 6e4)).toBe(1000)
    expect(countdownTick(at, at)).toBe(null)
  })
})

describe('time zones and DST', () => {
  it('converts wall time in a zone to an instant', () => {
    expect(new Date(zonedTimeToInstant('2026-12-04', '18:00', 'America/Los_Angeles')).toISOString()).toBe('2026-12-05T02:00:00.000Z')
    expect(new Date(zonedTimeToInstant('2026-07-04', '18:00', 'America/Los_Angeles')).toISOString()).toBe('2026-07-05T01:00:00.000Z')
    expect(new Date(zonedTimeToInstant('2026-12-04', '18:00', 'Asia/Kolkata')).toISOString()).toBe('2026-12-04T12:30:00.000Z')
    expect(zonedTimeToInstant('2026-12-04', '25:00', 'UTC')).toBeNaN()
    expect(zonedTimeToInstant('2026-12-04', '18:00', 'Nope/Zone')).toBeNaN()
  })
  it('moves a time inside the spring-forward gap forward by the gap', () => {
    expect(new Date(zonedTimeToInstant('2026-03-08', '02:30', 'America/Los_Angeles')).toISOString()).toBe('2026-03-08T10:30:00.000Z')
  })
  it('picks the first occurrence of an ambiguous fall-back time', () => {
    expect(new Date(zonedTimeToInstant('2026-11-01', '01:30', 'America/Los_Angeles')).toISOString()).toBe('2026-11-01T08:30:00.000Z')
  })
  it('round-trips through the input fields', () => {
    const at = zonedTimeToInstant('2026-11-01', '23:15', 'Europe/London')
    expect(instantToZoned(at, 'Europe/London')).toEqual({ date: '2026-11-01', time: '23:15' })
  })
  it('labels the same instant in the viewer zone', () => {
    const d = { at: Date.parse('2026-12-05T02:00:00Z'), timeZone: 'America/Los_Angeles' }
    expect(deadlineLabel(d)).toBe('Fri, Dec 4, 6:00 PM PST')
    expect(deadlineLabel(d, 'America/New_York')).toBe('Fri, Dec 4, 9:00 PM EST')
  })
})

describe('Wanda deadline phrases', () => {
  const tz = 'America/Los_Angeles' // NOW is Tue Nov 24 2026, 7:00 AM PST
  const at = (phrase, now = NOW) => {
    const r = parseDeadlinePhrase(phrase, tz, now)
    return r?.at ? new Date(r.at).toISOString() : r
  }
  it('reads weekdays, relative days, dates and times', () => {
    expect(at('friday 6pm')).toBe('2026-11-28T02:00:00.000Z')
    expect(at('Friday at 6:30 PM')).toBe('2026-11-28T02:30:00.000Z')
    expect(at('this friday 6pm')).toBe('2026-11-28T02:00:00.000Z')
    expect(at('tomorrow at noon')).toBe('2026-11-25T20:00:00.000Z')
    expect(at('tonight')).toBe('2026-11-25T04:00:00.000Z')
    expect(at('friday')).toBe('2026-11-28T07:59:00.000Z')
    expect(at('dec 4 5:30pm')).toBe('2026-12-05T01:30:00.000Z')
    expect(at('12/4 18:00')).toBe('2026-12-05T02:00:00.000Z')
    expect(at('2026-12-04 18:00')).toBe('2026-12-05T02:00:00.000Z')
  })
  it('rolls a weekday or time that already passed forward', () => {
    expect(at('tuesday 6am')).toBe('2026-12-01T14:00:00.000Z')
    expect(at('next tuesday 6pm')).toBe('2026-12-02T02:00:00.000Z')
    expect(at('6am')).toBe('2026-11-25T14:00:00.000Z')
    expect(at('jan 3')).toBe('2027-01-04T07:59:00.000Z')
  })
  it('refuses times it cannot read and ignores text that is not a deadline', () => {
    expect(at('friday 25pm').error).toBeTruthy()
    expect(at('feb 30').error).toBeTruthy()
    expect(at('whenever')).toBe(null)
    expect(at('')).toBe(null)
    expect(at('today 6am').error).toMatch(/already passed/)
  })
  it('handles DST changes in the trip zone', () => {
    const beforeSpring = Date.parse('2026-03-06T20:00:00Z') // Fri Mar 6, 12:00 PST
    expect(at('sunday 6pm', beforeSpring)).toBe('2026-03-09T01:00:00.000Z') // 6 PM PDT after the change
  })
  it('splits a deadline off poll text', () => {
    expect(splitDeadline('Dinner? reply by friday 6pm')).toEqual({ rest: 'Dinner?', phrase: 'friday 6pm' })
    expect(splitDeadline('reply by friday')).toEqual({ rest: '', phrase: 'friday' })
    expect(splitDeadline('Deadline: sat noon')).toEqual({ rest: '', phrase: 'sat noon' })
    expect(splitDeadline('Tacos')).toBe(null)
  })
})

describe('who has not voted', () => {
  it('lists members with no vote on this poll, in member order', () => {
    const keys = ['p1|a|maya', 'p1|b|priya', 'p2|a|sam', 'p1|a|priya']
    expect(waitingOn('p1', ['maya', 'priya', 'sam', 'jordan'], keys)).toEqual(['sam', 'jordan'])
    expect(waitingOn('p2', ['maya', 'sam'], keys)).toEqual(['maya'])
  })
  it('shows nothing rather than a wrong list when votes come from unknown people', () => {
    expect(pollWaiting('p1', ['maya', 'sam'], ['maya', 'sam'], ['p1|a|seed-1', 'p1|a|maya'])).toBe(null)
    expect(pollWaiting('p1', ['maya', 'sam'], ['maya', 'sam'], ['p2|a|seed-1', 'p1|a|maya'])).toEqual(['sam'])
  })
  it('only lists the active roster, not people who left', () => {
    expect(pollWaiting('p1', ['maya', 'sam'], ['maya', 'sam', 'left'], ['p1|a|maya'])).toEqual(['sam'])
    // someone who voted and then left the group is still a known member, so the list stays valid
    expect(pollWaiting('p1', ['maya', 'sam'], ['maya', 'sam', 'left'], ['p1|a|left'])).toEqual(['maya', 'sam'])
  })
  it('builds a paste-ready reminder naming only the people still to vote', () => {
    expect(reminderText({ question: 'where should we stay?', poll: { dueAt: '2026-12-05T02:00:00.000Z', dueTz: 'America/Los_Angeles' }, names: ['Sam', 'Jordan'], link: 'https://x.test/join/1#t' }))
      .toBe('Sam, Jordan: quick reminder to vote on "where should we stay?" by fri, dec 4, 6:00 pm pst 🗳️ https://x.test/join/1#t')
    // Legacy date-only polls still produce a reminder (end of day, UTC).
    expect(reminderText({ question: 'q', due: '2026-12-04', names: [] })).toBe('quick reminder to vote on "q" by fri, dec 4, 11:59 pm utc 🗳️')
    expect(reminderText({ question: '', names: [] })).toBe('quick reminder to vote on "our trip poll" 🗳️')
  })
})

describe('hosted canvas: reply-by date edits and the waiting list', () => {
  const setup = () => {
    const doc = new Y.Doc()
    for (const [id, name] of [['maya', 'Maya'], ['sam', 'Sam'], ['jo', '+15550100199']]) doc.getMap('members').set(id, { id, name, tone: 'sea', status: 'joined' })
    doc.getMap('widgets').set('p1', { id: 'p1', type: 'vote', x: 0, y: 0, z: 1, question: 'stay?', options: [{ id: 'a', text: 'A' }], eligible: 3, closes: 'closes friday' })
    doc.getMap('votes').set('p1|a|maya', 1)
    return doc
  }
  const due = (doc, value, tz = 'America/Los_Angeles') => editCanvas(doc, 'maya', 'Maya', { action: 'due', card: 'p1', value, tz })
  const in7 = new Date(Date.now() + 7 * 864e5).toISOString()

  it('leaves existing polls exactly as they were until someone sets a deadline', () => {
    const card = boardView(setup(), 'maya').cards.find((c) => c.id === 'p1')
    expect(card.voteSummary).toBe('1 of 3 voted · closes friday')
    expect(card.due).toBeUndefined()
    expect(card.dueAt).toBeUndefined()
  })
  it('stores an instant plus the setter zone, and clears back to "no deadline"', () => {
    const doc = setup()
    due(doc, in7)
    const w = doc.getMap('widgets').get('p1')
    expect(w.dueAt).toBe(in7)
    expect(w.dueTz).toBe('America/Los_Angeles')
    expect(w.closes).toBe(replyByText(w))
    expect(w.closes).toMatch(/^reply by .* p[sd]t$/)
    expect(doc.getMap('meta').get('timeZone')).toBe('America/Los_Angeles')
    const card = boardView(doc, 'maya').cards.find((c) => c.id === 'p1')
    expect(card).toMatchObject({ dueAt: in7, dueTz: 'America/Los_Angeles' })
    due(doc, '')
    const cleared = doc.getMap('widgets').get('p1')
    expect('dueAt' in cleared).toBe(false)
    expect(cleared.closes).toBe('no deadline')
  })
  it('still accepts a date from an older client, as the end of that day', () => {
    const doc = setup()
    const day = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10)
    due(doc, day, 'UTC')
    expect(doc.getMap('widgets').get('p1').dueAt).toBe(day + 'T23:59:59.999Z')
  })
  it('rejects bad or past deadlines on the server without changing the poll', () => {
    const doc = setup()
    for (const value of ['2026-13-45', '2020-01-01', '2020-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z', 'friday', 12])
      expect(() => due(doc, value)).toThrow(/deadline/)
    expect(doc.getMap('widgets').get('p1').closes).toBe('closes friday')
  })
  it('only accepts the due edit on polls', () => {
    const doc = setup()
    doc.getMap('widgets').set('n1', { id: 'n1', type: 'note', x: 0, y: 0, z: 1, text: 'hi', author: 'Maya' })
    expect(() => editCanvas(doc, 'maya', 'Maya', { action: 'due', card: 'n1', value: in7 })).toThrow()
  })
  it('lists who has not voted, with the viewer as "you" and phone numbers masked', () => {
    expect(boardView(setup(), 'maya').cards.find((c) => c.id === 'p1').waiting).toEqual(['Sam', 'Member 0199'])
    expect(boardView(setup(), 'sam').cards.find((c) => c.id === 'p1').waiting).toEqual(['you', 'Member 0199'])
  })
  it('excludes the viewer by identity when building the reminder', () => {
    const doc = setup()
    doc.getMap('members').set('sam', { id: 'sam', name: 'you', tone: 'sea', status: 'joined' })
    expect(boardView(doc, 'maya').cards[0].reminderNames).toEqual(['you', 'Member 0199'])
    expect(boardView(doc, 'sam').cards[0].reminderNames).toEqual(['Member 0199'])
  })

  it('uses the active iMessage roster when the trip has one', () => {
    const doc = setup()
    for (const id of ['maya', 'sam']) doc.getMap('pilotRoster').set(id, { id, name: id })
    expect(boardView(doc, 'maya').cards.find((c) => c.id === 'p1').waiting).toEqual(['Sam'])
  })
  it('hides the list (not the poll) when votes do not match members', () => {
    const doc = setup()
    doc.getMap('votes').set('p1|a|seed-9', 1)
    const card = boardView(doc, 'maya').cards.find((c) => c.id === 'p1')
    expect(card.waiting).toBeUndefined()
    expect(card.voteSummary).toBe('2 of 3 voted · closes friday')
  })
})
