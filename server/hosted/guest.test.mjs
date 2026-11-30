// Hosted guest access: real HTTP + WebSocket against the hosted service on an on-disk PGlite database.
// No provider calls leave the process (ZeroSettle is mocked).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'
import { startHosted, GUEST_READ_ONLY } from './service.mjs'
import { signSample, sampleConfig } from '../zerosettle-sample.mjs'

const port = 1271
const origin = 'http://127.0.0.1:' + port
const chat = 'iMessage;+;chatGuestTest'
const alice = '+12025550101'
const bob = '+12025550102'
const env = {
  ZEROSETTLE_ENABLED: '1',
  ZEROSETTLE_API_KEY: 'test-only',
  ZEROSETTLE_WEBHOOK_SECRET: sampleConfig.webhookSecret,
  ZEROSETTLE_ACCOUNT_SCOPE: 'guest-test',
  ZEROSETTLE_ALLOWED_GROUPS: '*',
  WANDER_PUBLIC_ORIGIN: origin,
  WANDER_CLAIM_KEY: 'g'.repeat(40),
  PORT: String(port),
  ZEROSETTLE_POLLS: '1',
  ZEROSETTLE_LISTS: '1',
}
const deliveries = []
const mock = async (url, init) => {
  if (url.endsWith('/groups')) return Response.json({ groups: [{ chat_id: chat, participants: [alice, bob] }] })
  const payload = JSON.parse(init.body)
  deliveries.push(payload)
  return Response.json({ ok: true, status: 'message_sent', id: 9000 + deliveries.length, record: { guid: 'g' + deliveries.length } })
}

let dir, service, tripId, invite
let messageId = 1
const post = (text, handle = alice) => {
  const raw = JSON.stringify({
    event: 'message.received',
    message: { kind: 'message', status: 'received', direction: 'in', chat_id: chat, handle, id: messageId++, text },
  })
  return fetch(origin + '/webhooks/zerosettle', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-zerosettle-signature': signSample(raw) },
    body: raw,
  })
}

/** A tiny cookie jar per simulated browser. */
function browser() {
  const jar = new Map()
  const store = (response) => {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]
      if (value) jar.set(name, value)
      else jar.delete(name)
    }
  }
  const header = () => [...jar].map(([k, v]) => k + '=' + v).join('; ')
  async function api(action, body, extra = {}) {
    const response = await fetch(origin + '/api/trip/' + tripId + '/' + action, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin,
        cookie: header(),
        'content-type': 'application/json',
        'x-wander-invite': invite,
        ...extra,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    store(response)
    return { status: response.status, body: await response.json() }
  }
  return { api, jar, header }
}

async function claimNumber(b, handle) {
  const info = await b.api('invite')
  const last4 = handle.slice(-4)
  const picker = info.body.members.find((m) => m.masked.endsWith(last4)).id
  const challenge = await b.api('challenge', { picker })
  expect(challenge.status).toBe(200)
  const code = deliveries.findLast((d) => d.to === handle).text.match(/\d{6}/)[0]
  return b.api('verify', { challenge: challenge.body.challenge, code })
}

const live = (b) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(origin.replace('http', 'ws') + '/live/' + tripId, {
      headers: { cookie: b.header() },
      origin,
    })
    const messages = []
    ws.on('message', (data) => messages.push(JSON.parse(String(data))))
    ws.once('open', () => resolve({ ws, messages }))
    ws.once('error', reject)
    ws.once('unexpected-response', () => reject(Error('refused')))
  })
const until = async (check) => {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw Error('timed out')
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'wander-guest-'))
  service = await startHosted({ env, testDir: dir, fetch: mock, host: '127.0.0.1' })
  expect((await post('@Wanda start a trip Guest Weekend')).status).toBe(200)
  await until(() => deliveries.some((d) => d.chat_id === chat && /\/join\//.test(d.text ?? '')))
  const link = new URL(deliveries.find((d) => /\/join\//.test(d.text ?? '')).text.split(/\s+/).find((w) => w.includes('/join/')))
  tripId = link.pathname.split('/').pop()
  invite = link.hash.slice(1)
}, 60000)

afterAll(async () => {
  await service?.close()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('hosted guest access', () => {
  it('needs the trip invitation and an explicit read-only confirmation', async () => {
    const b = browser()
    await b.api('invite')
    expect((await b.api('guest', { understood: true }, { 'x-wander-invite': 'wrong' })).status).toBe(403)
    expect((await b.api('guest', {})).status).toBe(400)
    expect((await b.api('guest', { understood: 'yes' })).status).toBe(400)
    const noBrowser = browser()
    expect((await noBrowser.api('guest', { understood: true })).status).toBe(400)
  })

  it('lets a guest read the board without claiming anyone or seeing phone numbers', async () => {
    const b = browser()
    await b.api('invite')
    const joined = await b.api('guest', { understood: true })
    expect(joined.status).toBe(200)
    expect(b.jar.has('wander_g_' + tripId)).toBe(true)
    expect(b.jar.has('wander_s_' + tripId)).toBe(false)

    const canvas = await b.api('canvas')
    expect(canvas.status).toBe(200)
    expect(canvas.body.guest).toBe(true)
    expect(canvas.body.viewerId).toBeNull()
    const text = JSON.stringify(canvas.body)
    for (const handle of [alice, bob]) {
      expect(text).not.toContain(handle)
      expect(text).not.toContain(handle.slice(-4))
    }
    const names = Object.values(canvas.body.members)
    expect(names.length).toBeGreaterThan(0)
    expect(names.every((m) => m.name === 'Trip member')).toBe(true)

    // The page itself loads for a guest too.
    const page = await fetch(origin + '/t/' + tripId, { headers: { cookie: b.header() } })
    expect(page.status).not.toBe(401)

    // Nobody was claimed by the guest.
    const info = await b.api('invite')
    expect(info.body.guest).toBe(true)
    expect(info.body.members.every((m) => !m.claimed)).toBe(true)
  })

  it('rejects every write route for a guest over HTTP', async () => {
    const b = browser()
    await b.api('invite')
    await b.api('guest', { understood: true })
    const card = (await b.api('canvas')).body.cards[0]?.id ?? 'missing'
    const writes = [
      ['name', { name: 'Sneaky' }],
      ['edit', { action: 'create', type: 'note' }],
      ['edit', { action: 'add-note', value: 'hi' }],
      ['edit', { action: 'delete', card }],
      ['edit', { action: 'move', card, x: 10, y: 10 }],
      ['edit', { action: 'resize', card, width: 400, height: 300 }],
      ['edit', { action: 'field', card, value: 'x', previous: '' }],
      ['edit', { action: 'due', card, value: '' }],
      ['edit', { card, item: 'x', selected: true }],
      ['edit', { action: 'rename-trip', value: 'Mine now' }],
      ['edit', { action: 'add-day' }],
      ['edit', { action: 'add-expense', title: 'Gas', amount: 10 }],
      ['edit', { action: 'settle', key: 'a>b', selected: true }],
      ['edit', { action: 'sample-plan' }],
      ['edit', { action: 'budget', card, currency: 'USD', value: '100' }],
    ]
    const before = JSON.stringify((await b.api('canvas')).body.cards)
    for (const [action, body] of writes) {
      const result = await b.api(action, body)
      expect(result.status, action + ' ' + JSON.stringify(body)).toBe(403)
      expect(result.body.error).toBe(GUEST_READ_ONLY)
    }
    expect(JSON.stringify((await b.api('canvas')).body.cards)).toBe(before)
  })

  it('streams the live board to a guest and drops anything the guest sends', async () => {
    const member = browser()
    expect((await claimNumber(member, alice)).status).toBe(200)
    await member.api('name', { name: 'Alice' })
    const guest = browser()
    await guest.api('invite')
    await guest.api('guest', { understood: true })

    const { ws, messages } = await live(guest)
    await until(() => messages.length > 0)
    expect(messages.at(-1).guest).toBe(true)
    const before = JSON.stringify(messages.at(-1).cards)
    // A guest pushing anything (here, a fake Yjs sync frame) is ignored, not applied.
    ws.send(Buffer.from([0, 2, 1, 2, 3]))
    ws.send(JSON.stringify({ action: 'create', type: 'note' }))
    await new Promise((r) => setTimeout(r, 150))
    expect(ws.readyState).toBe(WebSocket.OPEN)
    expect(JSON.stringify((await guest.api('canvas')).body.cards)).toBe(before)

    // Member edits still reach the guest.
    const count = messages.length
    const memberSocket = await live(member)
    await until(() => messages.length > count)
    expect(messages.at(-1).members).toBeDefined()
    expect(JSON.stringify(messages.at(-1))).not.toContain(alice.slice(-4))
    memberSocket.ws.close()
    ws.close()
  })

  it('upgrades a guest to a member when they claim their number', async () => {
    const b = browser()
    await b.api('invite')
    await b.api('guest', { understood: true })
    const guestCookie = b.jar.get('wander_g_' + tripId)
    expect((await b.api('edit', { action: 'add-note', value: 'hello' })).status).toBe(403)

    expect((await claimNumber(b, bob)).status).toBe(200)
    expect(b.jar.has('wander_g_' + tripId)).toBe(false)
    expect(b.jar.has('wander_s_' + tripId)).toBe(true)
    await b.api('name', { name: 'Bob' })
    expect((await b.api('edit', { action: 'add-note', value: 'hello' })).status).toBe(200)

    // The old guest session no longer opens anything.
    const stale = await fetch(origin + '/api/trip/' + tripId + '/canvas', {
      headers: { cookie: 'wander_g_' + tripId + '=' + guestCookie },
    })
    expect(stale.status).toBe(401)
  })

  it('logs a guest out', async () => {
    const b = browser()
    await b.api('invite')
    await b.api('guest', { understood: true })
    expect((await b.api('logout', {})).status).toBe(200)
    expect(b.jar.has('wander_g_' + tripId)).toBe(false)
    expect((await b.api('canvas')).status).toBe(401)
  })

  it('rate limits guest sessions per browser', async () => {
    const b = browser()
    await b.api('invite')
    const statuses = []
    for (let i = 0; i < 6; i++) statuses.push((await b.api('guest', { understood: true })).status)
    expect(statuses.slice(0, 5).every((s) => s === 200)).toBe(true)
    expect(statuses[5]).toBe(429)
  })
})
