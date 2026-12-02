// Wanda + Claude through the real hosted ingress, with the Anthropic API replaced by a fake fetch.
// Reproduces the "New York for 3 days" bug and covers the repair retry, failure replies and redaction.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startHosted } from './service.mjs'
import { signSample, sampleConfig } from '../zerosettle-sample.mjs'
import { interpretClaude, claudeConfig, decisionProblem } from '../wanda-claude.mjs'
import { buildItinerary } from '../wanda-itinerary.mjs'
import { OVERLOADED, RESTING } from '../wanda-voice.mjs'

const NY = 'Wanda we’re going to go to New York for 3 days, help make the itinerary'
const port = 1273
const origin = 'http://127.0.0.1:' + port
const chat = 'iMessage;+;chatModelTest'
const alice = '+12025550101'
const bob = '+12025550102'

// The exact decision Haiku returned for NY before the fix (captured from the live API): 8 activity IDs
// for 3 days, rejected by the old "at most days*2 = 6" check, so every attempt fell back to an apology.
const capturedBefore = { kind: 'itinerary', destination: 'New York', days: 3, ideas: ['landmark', 'museum', 'park', 'neighborhood', 'local_meal', 'waterfront', 'market', 'viewpoint'] }
const goodPlan = {
  kind: 'itinerary',
  destination: 'New York',
  days: 3,
  title: 'New York for three days, let’s do it!',
  plan: [
    '1|Central Park|Stroll the Mall and Bethesda Terrace',
    '1|The Metropolitan Museum of Art|Big collections, great if it rains',
    '2|Brooklyn Bridge|Walk across for skyline views',
    '2|DUMBO|Cafes and photo spots by the water',
    '3|Statue of Liberty|Open 9am to 5pm, tickets $25',
    '3|Book at https://example.com/tour|',
    '3|Lower Manhattan|Memorial and the Oculus',
  ],
}
const respond = (decision) =>
  Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(decision) }] })

let script = [] // queued model behaviors for the next calls
const modelCalls = []
async function claudeFetch(url, init) {
  const body = JSON.parse(init.body)
  const input = JSON.parse(body.messages[0].content)
  modelCalls.push({ body, input })
  const next = script.shift() ?? (() => respond({ kind: 'none' }))
  return next(input, init)
}
const sends = []
async function provider(url, init) {
  if (url.endsWith('/groups')) return Response.json({ groups: [{ chat_id: chat, participants: [alice, bob] }] })
  const payload = JSON.parse(init.body)
  sends.push(payload)
  return Response.json({ ok: true, status: 'message_sent', id: 7000 + sends.length, record: { guid: 'm' + sends.length } })
}
let id = 1
const post = (text, handle = alice, replyTo) => {
  const raw = JSON.stringify({
    event: 'message.received',
    message: {
      kind: 'message', status: 'received', direction: 'in', chat_id: chat, handle, id: id++, text,
      ...(replyTo ? { reply_to: { id: replyTo } } : {}),
    },
  })
  return fetch(origin + '/webhooks/zerosettle', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-zerosettle-signature': signSample(raw) },
    body: raw,
  })
}
const until = async (check, ms = 4000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw Error('timed out; last sends: ' + JSON.stringify(sends.slice(-2)))
    await new Promise((r) => setTimeout(r, 20))
  }
}
/** Send a message and return Wanda's reply text (and its provider id, for replying to it). */
async function say(text, { handle = alice, replyTo } = {}) {
  const before = sends.length
  expect((await post(text, handle, replyTo)).status).toBe(200)
  await until(() => sends.slice(before).some((s) => s.chat_id === chat && s.text))
  const index = sends.findIndex((s, i) => i >= before && s.chat_id === chat && s.text)
  return { text: sends[index].text, id: 7000 + index + 1 }
}
const ask = async (text, options) => (await say(text, options)).text
/** Open a planning session with NY and say yes, so the next model behaviors drive the draft. */
async function draftWith(...behaviors) {
  script = [() => respond(goodPlan)]
  const question = await say(NY)
  modelCalls.length = 0
  script = behaviors
  const reply = await ask('yes please', { handle: bob, replyTo: question.id })
  await ask('@Wanda stop planning')
  return reply
}

let dir, service
const env = {
  ZEROSETTLE_ENABLED: '1',
  ZEROSETTLE_API_KEY: 'test-only',
  ZEROSETTLE_WEBHOOK_SECRET: sampleConfig.webhookSecret,
  ZEROSETTLE_ACCOUNT_SCOPE: 'model-test',
  ZEROSETTLE_ALLOWED_GROUPS: '*',
  ZEROSETTLE_ACKNOWLEDGMENTS: '1',
  ZEROSETTLE_POLLS: '1',
  ZEROSETTLE_LISTS: '1',
  ZEROSETTLE_BUDGETS: '1',
  WANDER_PUBLIC_ORIGIN: origin,
  WANDER_CLAIM_KEY: 'm'.repeat(40),
  PORT: String(port),
  ANTHROPIC_API_KEY: 'test-only',
  WANDA_CLAUDE_TIMEOUT_MS: '400',
  WANDA_CLAUDE_TRIP_DAILY_CAP: '30',
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'wander-model-'))
  service = await startHosted({ env, testDir: dir, fetch: provider, claudeFetch, claudeLogger: () => {}, host: '127.0.0.1' })
  expect((await post('@Wanda start a trip Model Weekend')).status).toBe(200)
  await until(() => sends.some((s) => /\/join\//.test(s.text ?? '')))
}, 60000)
afterAll(async () => {
  await service?.close()
  if (dir) rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => {
  script = []
  modelCalls.length = 0
})

describe('reproducing “New York for 3 days”', () => {
  it('identifies the root cause: the old decision is rejected as invalid_output', async () => {
    const settings = claudeConfig({ ANTHROPIC_API_KEY: 'test-only' })
    const result = await interpretClaude(settings, { senderId: 's', text: NY }, {}, async () => respond(capturedBefore))
    expect(result.category).toBe('invalid_output')
    expect(result.problem).toBe('unknown field ideas')
    // The new format is accepted and builds a real plan.
    const ok = await interpretClaude(settings, { senderId: 's', text: NY }, {}, async () => respond(goodPlan))
    expect(ok.category).toBe('ok')
    expect(buildItinerary(ok.decision, NY).problem).toBeUndefined()
  })

  it('asks the group first instead of jumping to suggestions', async () => {
    script = [() => respond(goodPlan)]
    const reply = await ask(NY)
    expect(reply).toMatch(/^New York for 3 days, love it! Before I suggest anything, a few quick questions:/)
    expect(reply).toMatch(/What’s everyone into/)
    expect(reply).toMatch(/Everyone feel free to chime in/)
    expect(reply).not.toMatch(/Central Park|couldn’t/)
    await ask('@Wanda stop planning')
  })

  it('gathers ideas from anyone, then drafts a real day-by-day plan when someone says yes', async () => {
    script = [() => respond(goodPlan)]
    const question = await say(NY)
    // Ideas from two people, replying to different Wanda messages, never call the model.
    modelCalls.length = 0
    const first = await say('We love pizza and jazz clubs', { handle: bob, replyTo: question.id })
    expect(first.text).toMatch(/^Got it! I’ve added that to the trip ideas\. Anyone else\? Or shall I create a draft itinerary\?$/)
    const second = await say('Something with a view, and not too packed', { handle: alice, replyTo: first.id })
    expect(second.text).toMatch(/Anyone else want to add something\? Or shall I create a draft itinerary\?$/)
    const addressed = await ask('@Wanda trip idea: Broadway at night', { handle: bob })
    expect(addressed).toMatch(/I’ve added that to the trip ideas/)
    expect(modelCalls).toHaveLength(0)
    // Anyone can say yes; everyone's ideas reach Claude as one brief.
    script = [() => respond(goodPlan)]
    const reply = await ask('yes!', { handle: bob, replyTo: second.id })
    expect(modelCalls).toHaveLength(1)
    const followUp = modelCalls[0].input.followUp
    expect(followUp.questionType).toBe('itinerary_draft')
    expect(followUp.original).toContain('New York for 3 days')
    expect(followUp.original).toContain('pizza and jazz clubs')
    expect(followUp.original).toContain('not too packed')
    expect(followUp.original).toContain('Broadway at night')
    expect(reply).toContain('New York for three days, let’s do it!')
    expect(reply).toMatch(/Day 1\n• Central Park: Stroll the Mall and Bethesda Terrace/)
    // Hours, prices, booking links and URLs never reach the chat.
    expect(reply).toContain('• Statue of Liberty\n')
    expect(reply).not.toMatch(/9am|\$25|https?:|example\.com|Book at/i)
    const draftId = 7000 + sends.length
    expect(await ask('is this on the board?', { handle: alice, replyTo: draftId })).toMatch(/shared the draft in chat.*Add this to Wander/)
    expect(await ask('@Wanda, did you put it on the board?', { handle: bob })).toMatch(/shared the draft in chat/)
    expect(await ask('Where do I see it?', { handle: bob, replyTo: draftId })).toMatch(/shared the draft in chat/)
    expect(await ask('What time does the museum close?', { handle: bob, replyTo: draftId })).toMatch(/don’t have an answer for that/)
    expect(modelCalls).toHaveLength(1)
    // A reply to the draft still adds another idea and offers to update it.
    const more = await ask('Can we fit in a food market?', { handle: alice, replyTo: draftId })
    expect(more).toMatch(/Or shall I update the draft itinerary\?$/)
    script = [() => respond(goodPlan)]
    await ask('yes', { replyTo: draftId })
    expect(modelCalls.at(-1).input.followUp.original).toContain('food market')
    expect(modelCalls.at(-1).input.followUp.original).not.toMatch(/is this on the board|Where do I see it|museum close/i)
    const shortcut = await say('Add this to Wander', { handle: bob, replyTo: draftId })
    expect(shortcut.text).toMatch(/itinerary overview note/)
    expect(shortcut.text).toMatch(/Map: Central Park/)
    const beforeImport = sends.length
    expect(await ask('confirm', { handle: bob, replyTo: shortcut.id })).toMatch(/Importing the itinerary into Wander/)
    await until(() => sends.slice(beforeImport + 1).some(({ text }) => /Added .*itinerary stops.*saved places.*overview note/.test(text ?? '')))
    expect(await ask('Add this to Wander', { handle: bob, replyTo: draftId })).toMatch(/already on the board/)
    expect(await ask('@Wanda stop planning')).toMatch(/stop gathering trip ideas/)
  })
})

describe('repair and failure replies', () => {
  it('retries once with the validation problem, then succeeds', async () => {
    const reply = await draftWith(() => respond({ kind: 'itinerary', destination: 'New York', days: 3 }), () => respond(goodPlan))
    expect(modelCalls).toHaveLength(2)
    expect(modelCalls[0].input.repair).toBeUndefined()
    expect(modelCalls[1].input.repair).toMatch(/plan needs/)
    expect(reply).toContain('Central Park')
  })

  it('retries invalid JSON output too', async () => {
    expect(await draftWith(
      () => Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"kind":' }] }),
      () => respond(goodPlan),
    )).toContain('Central Park')
    expect(modelCalls[1].input.repair).toBe('the answer was not valid JSON')
  })

  it('asks for exactly what is missing when the plan still fails', async () => {
    const reply = await draftWith(() => respond(capturedBefore), () => respond(capturedBefore))
    expect(modelCalls).toHaveLength(2)
    expect(reply).toMatch(/^New York for 3 days, love it! What’s the group into\?/)
  })

  it('says the draft was built from everyone’s ideas when the model gives no intro', async () => {
    const reply = await draftWith(() => respond({ ...goodPlan, title: undefined }))
    expect(reply).toMatch(/^Here’s a 3-day New York draft built from everyone’s ideas!/)
  })

  it('asks where and how long when the request has neither', async () => {
    script = [() => respond({ kind: 'clarify', reason: 'itinerary_destination', draft: 'itinerary', question: 'Where to?' })]
    const reply = await ask('Wanda help us plan a trip')
    expect(reply).toMatch(/^Ooh, a trip! Before I suggest anything/)
    expect(reply).toContain('• Where are you headed?\n• How many days do you have?\n• What’s everyone into')
    const answer = await say('Nyc for 3 days')
    expect(answer.text).toMatch(/^New York City for 3 days/)
    expect(answer.text).toContain('What are one or two must-sees?')
    expect(answer.text).toContain('Would you rather keep the days relaxed or pack more in?')
    const repeated = await say('Nyc for 3 days')
    expect(repeated.text).toBe(answer.text)
    expect(answer.text).not.toMatch(/Where are you headed|How many days/)
    expect(modelCalls).toHaveLength(1)
    script = [(input) => {
      expect(input.followUp.original).toContain('New York City for 3 days')
      return respond(goodPlan)
    }]
    expect(await ask('yes', { handle: bob, replyTo: repeated.id })).toContain('Central Park')
    expect(await ask('NYC for 3 days')).toBe(answer.text)
    expect(modelCalls).toHaveLength(2)

    await ask('@Wanda stop planning')
  })

  it('accepts a city and duration after a model fallback without asking for the city again', async () => {
    script = [() => respond(capturedBefore), () => respond(capturedBefore)]
    expect(await ask('Wanda help plan an itinerary')).toMatch(/Where are you headed/)
    expect(await ask('Nyc for 3 days')).toMatch(/^New York City for 3 days/)
    expect(modelCalls).toHaveLength(2)
    await ask('@Wanda stop planning')
  })

  it('asks concrete preference questions when the city and duration start a new planning session', async () => {
    expect(await ask('@Wanda NYC for 3 days')).toMatch(/New York City for 3 days[\s\S]*must-sees[\s\S]*relaxed/)
    expect(modelCalls).toHaveLength(0)
    await ask('@Wanda stop planning')
  })

  it('reaches the model for natural phrasing the old regex missed', async () => {
    script = [() => respond({ ...goodPlan, destination: 'Chicago', days: 1, title: undefined, plan: ['1|Millennium Park|Cloud Gate'] })]
    expect(await ask('wanda any thoughts on how we spend our day in Chicago?')).toMatch(/^Chicago for a day, love it!/)
    await ask('@Wanda stop planning')
  })

  it('is honest when the provider is down, slow or rate limited', async () => {
    script = [() => new Response('{}', { status: 529 })]
    expect(await ask(NY)).toBe(OVERLOADED)
    expect(await draftWith(() => new Response('{}', { status: 529 }))).toBe(OVERLOADED)
    script = [() => new Response(null, { status: 429 })]
    expect(await ask(NY)).toBe(OVERLOADED)
    script = [(input, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))]
    expect(await ask(NY)).toBe(OVERLOADED)
  })
})

describe('privacy on the itinerary path', () => {
  it('still strips emails, phone numbers, codes and tokens before anything reaches the model', async () => {
    const secret = 'A'.repeat(48)
    const leaky = ' — text me at +1 (202) 555-0101 or sam@example.com, my code is 482913, token ' + secret
    script = [() => respond(goodPlan)]
    const question = await say(NY + leaky)
    // The idea and the draft brief carry the same details; none may reach the model.
    await say('Maya says call her at 202-555-0101 about the jazz club', { handle: bob, replyTo: question.id })
    script = [() => respond({ kind: 'itinerary', destination: 'New York', days: 3 }), () => respond(goodPlan)]
    await ask('yes', { handle: bob, replyTo: question.id })
    await ask('@Wanda stop planning')
    expect(modelCalls).toHaveLength(3)
    for (const call of modelCalls) {
      const sent = JSON.stringify(call.body)
      for (const leak of ['555-0101', '2025550101', 'sam@example.com', '482913', secret]) expect(sent).not.toContain(leak)
      const visible = JSON.stringify(call.input)
      expect(visible).toContain('[phone]')
      expect(visible).toContain('[email]')
      expect(visible).toContain('[token]')
    }
  })
})

describe('daily budget', () => {
  it('stops at the per-trip soft cap with a friendly reply', async () => {
    // Earlier tests in this file used part of the 30-call trip share (retries count too); drain the rest.
    let reply
    for (let i = 0; i < 40 && reply !== RESTING && !/busy today/.test(reply ?? ''); i++) {
      script = [() => respond({ kind: 'clarify', reason: 'itinerary_destination', draft: 'itinerary' })]
      reply = await ask('Wanda plan something fun ' + i)
    }
    expect(reply).toMatch(/You all have kept me busy today!/)
  })
})

describe('decision validation', () => {
  it('describes problems so the model can repair them', () => {
    expect(decisionProblem({ kind: 'itinerary', plan: ['9|X|'] })).toMatch(/day 1–3/)
    expect(decisionProblem({ kind: 'itinerary', plan: Array(17).fill('1|X|') })).toMatch(/17 stops/)
    expect(decisionProblem({ kind: 'nope' })).toMatch(/kind/)
    expect(decisionProblem({ kind: 'none' })).toBe(null)
  })
})
