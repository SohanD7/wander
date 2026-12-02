import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  addPlanningIdea,
  gatherQuestion,
  ideaAck,
  isDraftGo,
  isPlanningStop,
  planningBrief,
  planningSession,
  startPlanning,
  PLANNING_TTL,
} from './wanda-planning.mjs'

describe('group planning helpers', () => {
  it('asks up to three questions and invites everyone', () => {
    const known = gatherQuestion({ destination: 'New York', days: 3 })
    expect(known).toMatch(/^New York for 3 days, love it! Before I suggest anything/)
    expect(known.match(/^• /gm)).toHaveLength(2)
    expect(known).toMatch(/Everyone feel free to chime in/)
    const unknown = gatherQuestion({})
    expect(unknown.match(/^• /gm)).toHaveLength(3)
    expect(unknown).toContain('• Where are you headed?')
    expect(gatherQuestion({ destination: 'Lisbon' })).toContain('• How many days in Lisbon?')
  })
  it('acknowledges by first name, encourages others and offers to draft', () => {
    expect(ideaAck('Maya Lopez', 1)).toBe('Got it, Maya! I’ve added that to the trip ideas. Anyone else? Or shall I create a draft itinerary?')
    expect(ideaAck(undefined, 3, true)).toMatch(/Anyone else want to add something\? Or shall I update the draft itinerary\?$/)
  })
  it.each(['yes', 'Yes please!', 'sure, go ahead', 'yep', 'go for it', 'let’s see it', 'create the draft', 'make a plan', 'draft it', 'we’re ready'])(
    'treats “%s” as a go', (text) => expect(isDraftGo(text)).toBe(true),
  )
  it.each(['yes to museums but no hiking', 'pizza', 'sure we like food', 'no', 'maybe later'])(
    'treats “%s” as an idea, not a go', (text) => expect(isDraftGo(text)).toBe(false),
  )
  it('recognises stopping', () => {
    for (const t of ['never mind', 'stop planning', 'cancel the plan', 'nvm']) expect(isPlanningStop(t)).toBe(true)
    expect(isPlanningStop('stop at the pier')).toBe(false)
  })
  it('keeps everyone’s ideas, attributed by first name, and expires sessions', () => {
    const doc = new Y.Doc()
    const now = 1_000_000
    doc.transact(() => startPlanning(doc, { chatId: 'c', startedBy: 'a', original: 'New York for 3 days', messageId: 'm1' }, now))
    doc.transact(() => addPlanningIdea(doc, { chatId: 'c', senderId: 'b', name: 'Bob Lee', text: 'jazz clubs', messageId: 'm2' }, now))
    doc.transact(() => addPlanningIdea(doc, { chatId: 'c', senderId: 'x', name: 'Member 0101', text: 'pizza', messageId: 'm3' }, now))
    const session = planningSession(doc, 'c', now)
    expect(session.askIds).toEqual(['m1', 'm2', 'm3'])
    expect(planningBrief(session)).toBe('New York for 3 days\nIdeas from the group:\n- Bob: jazz clubs\n- Someone: pizza')
    expect(planningSession(doc, 'c', now + PLANNING_TTL + 1)).toBe(null)
    expect(planningSession(doc, 'other', now)).toBe(null)
  })
})
