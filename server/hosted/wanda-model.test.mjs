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
const post = (text, handle = alice) => {
  const raw = JSON.stringify({
    event: 'message.received',
    message: { kind: 'message', status: 'received', direction: 'in', chat_id: chat, handle, id: id++, text },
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
async function ask(text) {
  const before = sends.length
  expect((await post(text)).status).toBe(200)
  await until(() => sends.slice(before).some((s) => s.chat_id === chat && s.text))
  return sends.slice(before).find((s) => s.chat_id === chat && s.text).text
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

  it('answers the exact message with a real day-by-day plan', async () => {
    script = [() => respond(goodPlan)]
    const reply = await ask(NY)
    expect(reply).toContain('New York for three days, let’s do it!')
    expect(reply).toMatch(/Day 1\n• Central Park: Stroll the Mall and Bethesda Terrace/)
    expect(reply).toContain('• Brooklyn Bridge')
    // Hours, prices, booking links and URLs never reach the chat.
    expect(reply).toContain('• Statue of Liberty\n')
    expect(reply).not.toMatch(/9am|\$25|https?:|example\.com|Book at/i)
    expect(reply).toMatch(/double-check before you go/)
    expect(reply).not.toMatch(/couldn’t/)
  })
})

describe('repair and failure replies', () => {
  it('retries once with the validation problem, then succeeds', async () => {
    script = [() => respond({ kind: 'itinerary', destination: 'New York', days: 3 }), () => respond(goodPlan)]
    const reply = await ask(NY)
    expect(modelCalls).toHaveLength(2)
    expect(modelCalls[0].input.repair).toBeUndefined()
    expect(modelCalls[1].input.repair).toMatch(/plan needs/)
    expect(reply).toContain('Central Park')
  })

  it('retries invalid JSON output too', async () => {
    script = [
      () => Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"kind":' }] }),
      () => respond(goodPlan),
    ]
    expect(await ask(NY)).toContain('Central Park')
    expect(modelCalls[1].input.repair).toBe('the answer was not valid JSON')
  })

  it('asks for exactly what is missing when the plan still fails', async () => {
    script = [() => respond(capturedBefore), () => respond(capturedBefore)]
    const reply = await ask(NY)
    expect(modelCalls).toHaveLength(2)
    expect(reply).toMatch(/^New York for 3 days, love it! What’s the group into\?/)
  })

  it('asks for the destination when there is none, in Claude’s own friendly words when valid', async () => {
    script = [() => respond({ kind: 'clarify', reason: 'itinerary_destination', draft: 'itinerary', question: 'Ooh, fun! Where are you all headed?' })]
    expect(await ask('Wanda help us plan a trip')).toBe('Ooh, fun! Where are you all headed?')
    // A question that blames or carries digits/links falls back to our template.
    script = [() => respond({ kind: 'clarify', reason: 'itinerary_destination', draft: 'itinerary', question: 'Invalid request, call 2025550101?' })]
    expect(await ask('Wanda plan a getaway for us')).toBe('Where are you headed? Just reply with the city or area.')
  })

  it('reaches the model for natural phrasing the old regex missed', async () => {
    script = [() => respond({ ...goodPlan, destination: 'Chicago', days: 1, title: undefined, plan: ['1|Millennium Park|Cloud Gate', '1|Art Institute of Chicago|'] })]
    const reply = await ask('wanda any thoughts on how we spend our day in Chicago?')
    expect(reply).toContain('Millennium Park')
  })

  it('is honest when the provider is down, slow or rate limited', async () => {
    script = [() => new Response('{}', { status: 529 })]
    expect(await ask(NY)).toBe(OVERLOADED)
    script = [() => new Response(null, { status: 429 })]
    expect(await ask(NY)).toBe(OVERLOADED)
    script = [(input, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))]
    expect(await ask(NY)).toBe(OVERLOADED)
  })
})

describe('privacy on the itinerary path', () => {
  it('still strips emails, phone numbers, codes and tokens before anything reaches the model', async () => {
    script = [() => respond({ kind: 'itinerary', destination: 'New York', days: 3 }), () => respond(goodPlan)]
    const secret = 'A'.repeat(48)
    await ask(NY + ' — text me at +1 (202) 555-0101 or sam@example.com, my code is 482913, token ' + secret)
    expect(modelCalls).toHaveLength(2)
    for (const call of modelCalls) {
      const sent = JSON.stringify(call.body)
      for (const leak of ['555-0101', '2025550101', 'sam@example.com', '482913', secret]) expect(sent).not.toContain(leak)
      expect(call.input.text).toContain('[phone]')
      expect(call.input.text).toContain('[email]')
      expect(call.input.text).toContain('[token]')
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
