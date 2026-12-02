import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addWorkspaceDay, addWorkspaceStop } from './hosted/workspace.mjs'
import { modelText } from './wanda-claude.mjs'
import { applyImport, compileImport, draftImportPlan, itineraryImportText, previewImport } from './wanda-plan-import.mjs'

const source = [
  'Day 1: Monterey', '9:00 AM Aquarium visit', 'Packing: jackets',
  'Places: Monterey', 'Car estimate: USD 120.50 total', 'https://example.com/cars',
].join('\n')
const model = {
  days: [{ number: 1, title: 'Monterey', stops: [{ title: 'Aquarium visit', time: '9:00 AM' }] }],
  packing: ['jackets'], places: ['Monterey'],
  costs: [{ label: 'Car estimate', amount: '120.50', currency: 'USD', evidence: 'Car estimate: USD 120.50 total' }],
}

describe('chat itinerary compilation', () => {
  it('adds ticket and fare research for venues and local transit while excluding air travel and airport rides', () => {
    const plan = draftImportPlan({
      destination: 'New York',
      stops: [['Flight to JFK', 'Airport Uber', 'Roosevelt Island Tramway', 'Brooklyn Museum']],
    })
    expect(plan.bookings.map(({ text }) => text)).toEqual([
      'Check fares for Roosevelt Island Tramway and book if needed',
      'Check tickets or fees for Brooklyn Museum and book if needed',
    ])
    expect(plan.bookings.every(({ url }) => new URL(url).searchParams.get('q').includes('New York'))).toBe(true)
  })

  it('recognizes a direct request above or below the plan and leaves unaddressed text alone', () => {
    expect(itineraryImportText('@wanda turn this into our trip plan:\n' + source)).toBe(source)
    expect(itineraryImportText(source + '\n@Wanda save this itinerary.')).toBe(source)
    expect(itineraryImportText('They said “@Wanda import itinerary”.')).toBeNull()
    expect(itineraryImportText(source)).toBeNull()
  })

  it('validates model facts against the submitted plan and excludes sensitive links', () => {
    const withPrivateLink = source + '\nhttps://example.com/confirm?access_token=test-token'
    const compiled = compileImport(model, withPrivateLink, modelText(withPrivateLink))
    expect(compiled.plan.notes).toEqual(['https://example.com/cars'])
    expect(compiled.plan.estimates).toEqual([{ label: 'Car estimate', minor: 12050, currency: 'USD', scope: 'group' }])
    expect(compileImport({ ...model, packing: ['unmentioned item'] }, source, modelText(source))).toHaveProperty('error')
    expect(compileImport({ ...model, costs: [{ ...model.costs[0], amount: '150.50' }] }, source, modelText(source))).toHaveProperty('error')
  })

  it('refreshes an overlapping preview before applying and leaves actual spending and the target alone', () => {
    const doc = new Y.Doc()
    try {
      const context = { senderId: 'tester', name: 'Test user' }
      doc.getMap('meta').set('budgetTarget', { currency: 'USD', minor: 50000 })
      const { plan } = compileImport(model, source, modelText(source))
      const initial = previewImport(doc, plan)
      const existingDay = addWorkspaceDay(doc, 'Existing Monterey')
      addWorkspaceStop(doc, existingDay, { title: 'Aquarium visit', time: '10:00 AM', sub: '', icon: 'pin' })
      const { revised } = applyImport(doc, context, initial.prompt)
      expect(revised.reply).toContain('The board changed')
      expect(revised.reply).toContain('1 overlapping')
      expect(doc.getMap('widgets').size).toBe(0)
      expect(applyImport(doc, context, revised.prompt).changed).toBe(true)
      expect(doc.getMap('stops').size).toBe(1)
      expect([...doc.getMap('stops').values()][0].time).toBe('10:00 AM')
      expect(doc.getMap('plannedCosts').size).toBe(1)
      expect(doc.getMap('expenses').size).toBe(0)
      expect(doc.getMap('meta').get('budgetTarget')).toEqual({ currency: 'USD', minor: 50000 })
      expect(previewImport(doc, plan).reply).toContain('already on the board')
    } finally {
      doc.destroy()
    }
  })
})
