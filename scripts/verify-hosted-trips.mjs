// No account credentials or network provider calls. Real HTTP, Chromium, WebSocket and on-disk Postgres engine.
import { execFileSync, spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import * as Y from 'yjs'
import { seedPilotTrip } from '../server/pilot-fixture.mjs'
import { zeroSettleSenderId } from '../server/zerosettle-protocol.mjs'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import WebSocket from 'ws'
import pg from 'pg'
import { startServer } from '../server/relay.mjs'
import { startHosted } from '../server/hosted/service.mjs'
import { signSample, sampleConfig } from '../server/zerosettle-sample.mjs'
const dir = mkdtempSync(path.join(tmpdir(), 'wander-hosted-')),
  origin = 'http://127.0.0.1:1257'
const A = 'iMessage;+;chatA',
  B = 'iMessage;+;chatB',
  alice = '+12025550101',
  bob = '+12025550102'
const env = {
  ZEROSETTLE_ENABLED: '1',
  ZEROSETTLE_API_KEY: 'test-only',
  ZEROSETTLE_WEBHOOK_SECRET: sampleConfig.webhookSecret,
  ZEROSETTLE_ACCOUNT_SCOPE: 'sandbox',
  ZEROSETTLE_ALLOWED_GROUPS: '*',
  WANDER_PUBLIC_ORIGIN: origin,
  WANDER_CLAIM_KEY: 's'.repeat(40),
  PORT: '1257',
  ZEROSETTLE_LISTS: '1',
  ZEROSETTLE_POLLS: '1',
  ZEROSETTLE_PLACES: '1',
  ZEROSETTLE_BUDGETS: '1',
}
const groups = [
  { chat_id: A, participants: [alice, bob] },
  { chat_id: B, participants: [bob] },
]
const deliveries = []
let dmFailure = 0
const mock = async (url, init) => {
  if (url.endsWith('/groups')) return Response.json({ groups })
  assert.equal(url, 'https://portal.zerosettle.io/api/imessage/send')
  const payload = JSON.parse(init.body)
  deliveries.push(payload)
  if (payload.to && dmFailure) return Response.json({}, { status: dmFailure })
  return Response.json({
    ok: true,
    status: 'message_sent',
    id: 5000 + deliveries.length,
    ...(payload.poll
      ? {
          record: {
            id: 5000 + deliveries.length,
            kind: 'poll',
            direction: 'out',
            status: 'sent',
            chat_id: payload.chat_id,
            poll: { options: payload.poll.options.map((text, i) => ({ id: String(i), text })) },
          },
        }
      : { record: { guid: 'sent-' + (5000 + deliveries.length) } }),
  })
}
// Optionally exercise node-postgres against a fresh native cluster on a private Unix socket.
const bin = process.env.WANDER_TEST_PG_BIN
let nativeStarted = false
function startDatabase() {
  if (!bin) return
  const data = path.join(dir, 'db')
  execFileSync(path.join(bin, 'initdb'), ['-D', data, '-A', 'trust', '-U', 'wander_test', '--no-locale'], {
    stdio: 'ignore',
  })
  execFileSync(path.join(bin, 'pg_ctl'), [
    '-D',
    data,
    '-l',
    path.join(dir, 'postgres.log'),
    '-o',
    "-c listen_addresses='' -k " + dir,
    '-w',
    'start',
  ])
  nativeStarted = true
  env.DATABASE_URL = 'postgresql://wander_test@localhost/postgres?host=' + encodeURIComponent(dir)
  env.DATABASE_URL_UNPOOLED = env.DATABASE_URL
}
async function verifyDockerEntrypoint() {
  // This scope has no trips and no provider work. Exercise the actual production startup command.
  const child = spawn(process.execPath, ['server/relay.mjs'], {
    env: {
      ...process.env,
      ...env,
      HOST: '127.0.0.1',
      WANDER_GROUP_TRIPS: '1',
      WANDER_PUBLIC_ORIGIN: 'https://wander.example',
      ZEROSETTLE_ACCOUNT_SCOPE: 'empty-startup-test',
    },
    stdio: 'ignore',
  })
  const finished = once(child, 'exit')
  try {
    for (let i = 0; i < 100 && child.exitCode === null; i++) {
      const response = await fetch(origin + '/health').catch(() => null)
      if (response?.ok) return
      await delay(100)
    }
    throw Error('The production entry point did not become healthy')
  } finally {
    child.kill('SIGTERM')
    await finished
  }
}
let offset = 0
const start = (port = env.PORT) =>
  startHosted({
    env: { ...env, PORT: port },
    clock: () => Date.now() + offset,
    testDir: bin ? undefined : dir,
    fetch: mock,
    host: '127.0.0.1',
  })
const post = async (chat, id, text, handle = alice, replyTo) => {
  const raw = JSON.stringify({
    event: 'message.received',
    message: {
      kind: 'message',
      status: 'received',
      direction: 'in',
      chat_id: chat,
      handle,
      id,
      text,
      reply_to: replyTo,
    },
  })
  return fetch(origin + '/webhooks/zerosettle', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-zerosettle-signature': signSample(raw) },
    body: raw,
  })
}
async function expectDelivery(from, predicate) {
  for (let tries = 0; tries < 100; tries++) {
    const index = deliveries.findIndex((payload, index) => index >= from && predicate(payload))
    if (index !== -1) {
      const id = 5001 + index
      return { id, guid: 'sent-' + id, payload: deliveries[index] }
    }
    await delay(25)
  }
  throw Error('Expected a mocked outbound message')
}
let service, browser
try {
  startDatabase()
  if (bin) {
    await verifyDockerEntrypoint()
    const doc = new Y.Doc()
    seedPilotTrip(doc)
    doc.getMap('members').set(zeroSettleSenderId(bob), { name: 'Original traveler' })
    doc.getMap('votes').set('w_destination|o_porto|' + zeroSettleSenderId(bob), 1)
    doc.getMap('pilotAcknowledgments').set('old', { state: 'pending', chatId: B })
    const bytes = Buffer.from(Y.encodeStateAsUpdate(doc))
    const file = path.join(
      dir,
      createHash('sha256').update('wander-original').digest('hex').slice(0, 32) + '.ydoc',
    )
    writeFileSync(file, bytes)
    doc.destroy()
    const options = {
      env: {
        ...process.env,
        ...env,
        PILOT_DATA_DIR: dir,
        ZEROSETTLE_IMPORT_LINE: 'single',
        ZEROSETTLE_TRIP_ID: 'original',
        ZEROSETTLE_CHAT_ID: B,
        ZEROSETTLE_TESTER_HANDLES: bob,
        ZEROSETTLE_TESTER_NAMES: '{}',
      },
    }
    const importer = () =>
      execFileSync(process.execPath, ['scripts/import-group-pilot.mjs'], options).toString()
    assert.ok(importer().includes('Imported'))
    assert.ok(importer().includes('No import'))
    assert.deepEqual(readFileSync(file), bytes)
  }
  service = await start()
  const first = await Promise.all([
    post(A, 1, '@Wanda start a trip Summer Vacation'),
    post(A, 1, '@Wanda start a trip Summer Vacation'),
    post(B, 1, 'Wanda start a trip Winter Trip', bob),
  ])
  assert.deepEqual(
    first.map((r) => r.status),
    [200, 200, 200],
  )
  assert.equal(deliveries.length, 2)
  await post(A, 2, 'Wanda board')
  const link = (chat) =>
    deliveries
      .find((p) => p.chat_id === chat)
      .text.split(' ')
      .at(-1)
  const trip = (chat) => new URL(link(chat)).pathname.split('/').pop()
  assert.equal(deliveries[2].text, deliveries.find((p) => p.chat_id === A).text)
  assert.notEqual(trip(A), trip(B))
  assert.equal((await post(B, 3, 'I vote for Porto')).status, 403)
  assert.equal((await post(A, 3, 'I vote for Lisbon')).status, 422)
  for (const [id, cmd] of [
    [4, 'Wanda budget USD 750.50 per person'],
    [5, 'Wanda list Packing | Passport'],
    [6, 'A cabin https://example.com/cabin'],
    [7, 'Wanda place https://www.google.com/maps/search/?api=1&query=47.6,-122.3'],
    [8, 'Wanda choose 1'],
    [9, 'Wanda poll Dinner? | Early | Late'],
  ])
    assert.equal((await post(A, id, cmd)).status, 200)
  await post(B, 10, 'Wanda list Winter gear | Skis', bob)
  assert.equal((await fetch(origin + '/t/' + trip(A))).status, 401)
  async function denied(route, headers = {}) {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(origin.replace('http', 'ws') + route, { headers, origin })
      ws.once('open', () => {
        ws.close()
        reject(Error('Unexpected open socket'))
      })
      ws.once('error', () => resolve())
    })
  }
  await denied('/live/' + trip(A))
  await denied('/sync/wander-' + trip(A))
  const created = await fetch(origin + '/api/manual-trip', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Private canvas', name: 'Canvas owner' }),
  })
  assert.equal(created.status, 201)
  const { path: manualPath } = await created.json()
  const manualCookie = created.headers.get('set-cookie').split(';')[0]
  const manualApi = origin + '/api/trip/' + manualPath.split('/').pop()
  assert.equal((await fetch(origin + manualPath)).status, 401)
  const manualBoard = await fetch(manualApi + '/canvas', { headers: { cookie: manualCookie } })
  assert.equal(manualBoard.status, 200)
  const empty = await manualBoard.json()
  assert.equal(empty.title, 'Private canvas')
  assert.equal(empty.viewerName, 'Canvas owner')
  for (const collection of ['cards', 'days', 'stops', 'expenses']) assert.deepEqual(empty[collection], [])
  assert.deepEqual(empty.budget.plannedCosts, [])
  assert.equal(empty.budget.target, null)
  browser = await chromium.launch({ executablePath: process.env.WANDER_TEST_CHROMIUM })
  const manual = await browser.newContext()
  const manualPage = await manual.newPage()
  await manualPage.route('https://maps.google.com/**', (r) => r.fulfill({ body: 'Map' }))
  await manualPage.setViewportSize({ width: 390, height: 844 })
  await manualPage.goto(origin)
  await manualPage.getByRole('heading', { name: 'Where do we want to go?' }).waitFor()
  assert.ok(await manualPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await manualPage.getByRole('link', { name: 'How it works' }).click()
  await manualPage.getByRole('link', { name: 'Wanda AI' }).click()
  assert.equal(await manualPage.getByRole('link', { name: '+1 (619) 218-3598' }).getAttribute('href'), 'sms:+16192183598')
  await manualPage.getByRole('button', { name: 'Join via group invite' }).click()
  await manualPage.getByLabel('Invite link').fill(link(A))
  await manualPage.getByRole('button', { name: 'Open invite' }).click()
  await manualPage.getByText('Which number is yours?').waitFor()
  await manualPage.goto(origin)
  await manualPage.setViewportSize({ width: 1280, height: 900 })
  await manualPage.getByRole('button', { name: 'Start a canvas' }).click()
  assert.equal(await manualPage.getByLabel('Trip name').inputValue(), '')
  await manualPage.getByLabel('where to?').fill('Manual trip')
  await manualPage.getByRole('button', { name: 'Let’s go!' }).click()
  assert.equal(await manualPage.getByLabel('Trip name').inputValue(), 'Manual trip')
  await manualPage.getByLabel('Your name').fill('Manual owner')
  await manualPage.getByRole('button', { name: 'Create canvas' }).click()
  await manualPage.getByRole('heading', { name: 'Manual trip' }).waitFor()
  await manualPage.getByText('Live', { exact: true }).waitFor()
  assert.equal(await manualPage.getByText('Lisbon', { exact: true }).count(), 0)
  assert.equal((await fetch(manualPage.url())).status, 401)
  await manualPage.getByRole('button', { name: 'add note', exact: true }).click()
  const note = manualPage.locator('section').filter({ has: manualPage.getByLabel('Note text') })
  await note.getByLabel('Note text').fill('Persist this field')
  await note.getByLabel('Note text').press('Tab')
  const drag = async (label, dx, dy) => {
    const control = note.getByLabel(label)
    await control.scrollIntoViewIfNeeded()
    const box = await control.boundingBox()
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2
    await manualPage.mouse.move(x, y)
    await manualPage.mouse.down()
    await manualPage.mouse.move(x + 8, y + 8, { steps: 4 })
    await manualPage.mouse.move(x + dx, y + dy, { steps: 6 })
    await manualPage.mouse.up()
  }
  const original = await note.boundingBox()
  await drag('drag widget', 60, 48)
  await drag('resize widget', 72, 60)
  await manualPage.reload()
  await note.waitFor()
  const resized = await note.boundingBox()
  assert.ok(resized.x > original.x && resized.width > original.width)
  assert.equal(await note.getByLabel('Note text').inputValue(), 'Persist this field')
  await note.getByLabel('delete widget').click()
  await manualPage.getByText('a blank canvas').waitFor()
  for (const label of ['vote', 'list', 'budget', 'map'])
    await manualPage.getByLabel('add ' + label, { exact: true }).click()
  await manualPage.getByLabel('List title').waitFor()
  await manualPage.getByLabel('Vote question').waitFor()
  await manualPage.getByPlaceholder('search a place').waitFor()
  await manualPage.getByRole('heading', { name: 'Trip budget', exact: true }).waitFor()
  await manualPage.getByLabel('New option').fill('Beach')
  await manualPage.getByLabel('New option').press('Enter')
  await manualPage.getByRole('button', { name: 'vote for Beach' }).click()
  await manualPage.getByLabel('New item').fill('Tickets')
  await manualPage.getByLabel('New item').press('Enter')
  await manualPage.getByRole('checkbox', { name: 'Tickets' }).click()
  await manualPage.getByRole('checkbox', { name: 'Tickets', checked: true }).waitFor()
  await manualPage.getByPlaceholder('search a place').fill('Porto')
  await manualPage.getByPlaceholder('search a place').press('Enter')
  await manualPage.getByTitle('map of Porto').waitFor()
  await manualPage.getByLabel('add note', { exact: true }).click()
  await note.getByLabel('Note text').fill('Bring sunscreen')
  await note.getByLabel('Note text').press('Tab')
  await manualPage.getByRole('button', { name: 'See expenses' }).click()
  await manualPage.getByText('No expense entries').waitFor()
  await manualPage.getByRole('link', { name: 'trip space' }).click()
  if (bin) await compareWorkspace(manualPage)
  await manual.close()
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await ctx.newPage()
  await page.route('https://maps.google.com/**', (r) => r.fulfill({ body: 'Verified map coordinates' }))
  await page.goto(link(A))
  await page.getByText('Which number is yours?').waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes(alice))
  await page.screenshot({ path: '/tmp/wander-claim-mobile.png' })
  await page.locator('input[type=radio]').first().check()
  await page.getByRole('button', { name: 'Text me a code' }).click()
  await page.getByLabel('Verification code').waitFor()
  const dm = deliveries.find((d) => d.to === alice)
  assert.ok(dm && !dm.chat_id)
  const code = dm.text.match(/\d{6}/)[0]
  await page.getByLabel('Verification code').fill(code === '000000' ? '111111' : '000000')
  await page.getByRole('button', { name: 'Verify', exact: true }).click()
  await page.getByRole('alert').waitFor()
  await page.getByLabel('Verification code').fill(code)
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await page.getByLabel('Your name').fill('Alex')
  await page.getByRole('button', { name: 'Enter the trip' }).click()
  await page.getByText('Alex: USD 750.50', { exact: true }).waitFor()
  await page.getByRole('button', { name: /^vote for Late$/i }).click()
  await page.getByTitle('Alex', { exact: true }).waitFor()
  await page.getByRole('checkbox', { name: 'Passport', exact: true }).waitFor()
  await page.locator('input[value="Dinner?"]').waitFor()
  await page.frameLocator('iframe').getByText('Verified map coordinates').waitFor()
  assert.equal(await page.getByText('Winter gear', { exact: true }).count(), 0)
  const other = await browser.newContext()
  const observer = await other.newPage()
  await observer.goto(link(A))
  await observer.locator('input[type=radio]').last().check()
  await observer.getByRole('button', { name: 'Text me a code' }).click()
  await observer.getByLabel('Verification code').waitFor()
  await observer
    .getByLabel('Verification code')
    .fill(deliveries.findLast((d) => d.to === bob).text.match(/\d{6}/)[0])
  await observer.getByRole('button', { name: 'Verify', exact: true }).click()
  await observer.getByLabel('Your name').fill('Bob')
  await observer.getByRole('button', { name: 'Enter the trip' }).click()
  await observer.getByText('Live', { exact: true }).waitFor()
  await page.getByText('Live', { exact: true }).waitFor()
  const dinnerPoll = (viewer) => viewer.locator('section[id^="widget-"]').filter({
    has: viewer.locator('input[value="Dinner?"]'),
  })
  // Deadlines are a date and time; picking a date alone defaults the time to 6 PM in the viewer's zone.
  const dateField = dinnerPoll(page).getByLabel('deadline date')
  const nextWeek = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10)
  await dateField.fill(nextWeek)
  await dinnerPoll(observer).getByText(/voted · reply by .*, 6:00 pm /).waitFor()
  await dinnerPoll(observer).getByText(/\d+d \d+h left/).waitFor()
  assert.equal(await dinnerPoll(observer).getByLabel('deadline date').inputValue(), nextWeek)
  assert.equal(await dinnerPoll(observer).getByLabel('deadline time').inputValue(), '18:00')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          if (window.rejectReviewClipboard) throw new Error('Clipboard access denied')
          window.copiedReviewReminder = value
        },
      },
    })
  })
  await dinnerPoll(page).getByRole('button', { name: 'copy reminder', exact: true }).click()
  await dinnerPoll(page).getByRole('button', { name: 'copied ✓', exact: true }).waitFor()
  const reminder = await page.evaluate(() => window.copiedReviewReminder)
  assert.match(reminder, /^Bob: quick reminder to vote on "Dinner\?" by /)
  assert.ok(reminder.endsWith(link(A)), 'A live hosted poll reminder must include its group invite')
  await page.evaluate(() => { window.rejectReviewClipboard = true })
  await dinnerPoll(page).getByRole('button', { name: 'copy reminder', exact: true }).click()
  const manualCopy = dinnerPoll(page).getByRole('textbox', { name: 'Copy this reminder manually' })
  await manualCopy.waitFor()
  assert.equal(await manualCopy.inputValue(), reminder)
  await dinnerPoll(page).getByRole('button', { name: 'clear', exact: true }).click()
  await dinnerPoll(observer).getByText(/voted · no deadline/).waitFor()
  assert.equal(await dinnerPoll(observer).getByLabel('deadline date').inputValue(), '')
  for (const p of [page, observer]) await p.getByRole('link', { name: 'itinerary' }).click()
  await page.getByRole('button', { name: 'add day 1' }).click()
  await observer.getByRole('button', { name: '+ add stop' }).click()
  await observer.getByLabel('what', { exact: true }).fill('Harbor walk')
  await observer.getByRole('button', { name: 'add stop', exact: true }).click()
  await page.getByText('Harbor walk').waitFor()
  const titleInput = page.getByRole('textbox', { name: 'Rename day 1' })
  await titleInput.fill('Harbor day')
  await titleInput.press('Enter')
  await observer.waitForFunction(() => document.querySelector('input[aria-label="Rename day 1"]').value === 'Harbor day')
  const stopBounds = await page.getByText('Harbor walk').evaluate((label) => {
    const row = label.closest('li')
    return [row.getBoundingClientRect().right, row.closest('section').getBoundingClientRect().right]
  })
  assert.ok(stopBounds[0] <= stopBounds[1], 'Itinerary stops must fit inside the day card')

  await page.getByRole('link', { name: 'trip space' }).click()
  assert.equal(await page.getByRole('button', { name: 'plan it for me' }).count(), 0)
  assert.equal(await observer.getByText('Acropolis walk').count(), 0)
  for (const p of [page, observer]) await p.getByRole('link', { name: 'expenses' }).click()
  await page.getByRole('button', { name: 'add expense' }).click()
  await page.getByLabel('what for').fill('Train tickets')
  await page.getByLabel('Amount', { exact: true }).fill('42')
  await page.getByRole('dialog').getByRole('button', { name: 'add expense' }).click()
  await observer.getByText('Train tickets').waitFor()
  await observer.reload()
  await observer.getByText('Train tickets').waitFor()
  for (const p of [page, observer]) await p.getByRole('link', { name: 'trip space' }).click()
  await page.getByLabel('2 here now').waitFor()
  await observer.getByLabel('2 here now').waitFor()
  // Drive the same verified canvas through the signed hosted webhook.
  let from = deliveries.length
  assert.equal((await post(A, 30, '@Wanda send the trip link again')).status, 200)
  const shared = await expectDelivery(
    from,
    (payload) => payload.chat_id === A && payload.text?.includes('/join/'),
  )
  assert.ok(shared.payload.text.endsWith(link(A)))
  await post(A, 30, '@Wanda send the trip link again')
  assert.equal(deliveries.length, from + 1)

  from = deliveries.length
  const pollText = 'Wanda lets vote on an activity, museum or beach'
  assert.equal((await post(A, 31, pollText)).status, 200)
  const native = await expectDelivery(from, (payload) => payload.poll?.question === 'What should we do?')
  assert.deepEqual(native.payload.poll.options, ['Museum', 'Beach'])
  await page.getByRole('button', { name: 'vote for Museum' }).waitFor()
  assert.equal((await (await post(A, 31, pollText)).json()).duplicate, true)
  assert.equal(deliveries.filter((payload) => payload.poll?.question === 'What should we do?').length, 1)
  await observer.getByRole('button', { name: 'vote for Beach' }).waitFor()
  assert.equal(await observer.getByRole('button', { name: 'vote for An activity' }).count(), 0)

  await page.getByRole('button', { name: 'vote for Museum' }).click()
  const museumVote = observer.getByRole('button', { name: 'vote for Museum' })
  await museumVote.and(observer.getByTitle('Alex', { exact: true })).waitFor()
  await observer
    .locator('section[id^="widget-"]')
    .filter({ has: museumVote })
    .getByText(/iMessage poll accepted/)
    .waitFor()
  const voteBoard = await (await ctx.request.get(origin + '/api/trip/' + trip(A) + '/canvas')).json()
  const originalPoll = voteBoard.cards.find((card) => card.title === 'What should we do?')
  const renamePoll = '@Wanda rename poll What should we do? to Weekend activity?'
  from = deliveries.length
  const renamedPoll = await (await post(A, 50, renamePoll)).json()
  assert.ok(renamedPoll.changed)
  assert.equal(renamedPoll.widgetId, originalPoll.id)
  await observer.locator('input[value="Weekend activity?"]').waitFor()
  const voteAfter = await (await ctx.request.get(origin + '/api/trip/' + trip(A) + '/canvas')).json()
  const updatedPoll = voteAfter.cards.find((card) => card.id === originalPoll.id)
  assert.deepEqual(updatedPoll.options, originalPoll.options)
  assert.deepEqual(updatedPoll.nativePoll, originalPoll.nativePoll)
  await expectDelivery(from, (payload) => payload.text === 'Renamed the canvas poll to “Weekend activity?”.')
  assert.equal((await (await post(A, 50, renamePoll)).json()).duplicate, true)
  assert.equal(deliveries.filter((payload) => payload.poll?.question === 'What should we do?').length, 1)

  await post(A, 51, 'Wanda make a hike checklist with Merrell Hiking Boots and Spare Laces')
  const boots = observer.getByRole('checkbox', { name: 'Merrell Hiking Boots', exact: true })
  await boots.waitFor()
  from = deliveries.length
  const short = await (await post(A, 52, 'Wanda mark merrell as done')).json()
  assert.equal(short.changed, false)
  assert.equal(await boots.isChecked(), false)
  const shortPrompt = await expectDelivery(from, (payload) =>
    payload.text?.startsWith('Mark “Merrell Hiking Boots” done in Hike?'),
  )
  assert.equal((await (await post(A, 53, 'yes', alice, { id: shortPrompt.id })).json()).changed, true)
  await observer.getByRole('checkbox', { name: 'Merrell Hiking Boots', checked: true }).waitFor()

  await post(A, 54, '@Wanda undo Hike | Merrell Hiking Boots')
  await observer.getByRole('checkbox', { name: 'Merrell Hiking Boots', checked: false }).waitFor()
  assert.equal((await (await post(A, 55, 'Wanda mark merrell hiking boots as done')).json()).changed, true)
  await observer.getByRole('checkbox', { name: 'Merrell Hiking Boots', checked: true }).waitFor()

  for (const [undoId, askId, confirmId, verb] of [
    [56, 57, 58, 'done'],
    [59, 60, 61, 'complete'],
  ]) {
    await post(A, undoId, '@Wanda undo Hike | Merrell Hiking Boots')
    await observer.getByRole('checkbox', { name: 'Merrell Hiking Boots', checked: false }).waitFor()
    from = deliveries.length
    const answer = await (
      await post(A, askId, `Wanda mark merrell hiking boots as ${verb} on hiking list`)
    ).json()
    assert.equal(answer.changed, false)
    assert.equal(await boots.isChecked(), false)
    const prompt = await expectDelivery(from, (payload) =>
      payload.text?.startsWith('Mark “Merrell Hiking Boots” done in Hike?'),
    )
    assert.equal((await (await post(A, confirmId, 'yes', alice, { guid: prompt.guid })).json()).changed, true)
    await observer.getByRole('checkbox', { name: 'Merrell Hiking Boots', checked: true }).waitFor()
  }
  from = deliveries.length
  const renameList = 'Wanda rename the hike list to Trail Gear'
  const listRename = await (await post(A, 62, renameList)).json()
  assert.ok(listRename.changed)
  const renamedList = observer
    .locator('section[id^="widget-"]')
    .filter({ has: observer.locator('input[value="Trail Gear"]') })
  await renamedList.getByRole('checkbox', { name: 'Merrell Hiking Boots', checked: true }).waitFor()
  await renamedList.getByRole('checkbox', { name: 'Spare Laces', checked: false }).waitFor()
  await expectDelivery(from, (payload) => payload.text === 'Renamed the list to “Trail Gear”.')
  const duplicateRename = await (await post(A, 62, renameList)).json()
  assert.equal(duplicateRename.duplicate, true)

  const flipFlops = await (await post(A, 48, '@Wanda add flip flops to our packing list')).json()
  assert.equal(flipFlops.reply, 'Added flip flops to Packing.')
  await observer.getByRole('checkbox', { name: 'flip flops', exact: true }).waitFor()

  await post(A, 32, 'Wanda make a travel checklist with chargers and rain jackets')
  await page.getByRole('checkbox', { name: 'rain jackets', exact: true }).waitFor()
  await post(A, 33, '@Wanda add sunscreen to our travel checklist')
  await post(A, 34, 'Wanda check off sunscreen on the travel checklist')
  await observer.getByRole('checkbox', { name: 'sunscreen', checked: true }).waitFor()
  await post(A, 35, '@Wanda add to Travel | USB-C')
  await observer.getByRole('checkbox', { name: 'USB-C', exact: true }).waitFor()

  await post(A, 36, '@Wanda list Travel Checklist | Tent')
  await observer.getByRole('checkbox', { name: 'Tent', exact: true }).waitFor()
  from = deliveries.length
  await post(A, 37, '@Wanda add snacks to our travel checklist')
  const ambiguous = await expectDelivery(from, (payload) => payload.text?.startsWith('Which list?'))
  assert.equal(await observer.getByRole('checkbox', { name: 'snacks' }).count(), 0)
  const tentChoice = ambiguous.payload.text.match(/^(\d)\..*Tent/m)[1]
  await post(A, 38, tentChoice, alice, { guid: ambiguous.guid })
  const chosenList = observer
    .locator('section[id^="widget-"]')
    .filter({ has: observer.getByRole('checkbox', { name: 'Tent' }) })
  await chosenList.getByRole('checkbox', { name: 'snacks' }).waitFor()

  from = deliveries.length
  await post(A, 39, '@Wanda add first aid to our emergencies checklist', bob)
  const missing = await expectDelivery(from, (payload) => payload.text?.startsWith('Create Emergencies '))
  await post(A, 40, 'yes', alice, { id: missing.id })
  await post(B, 40, 'yes', bob, { id: missing.id })
  await post(A, 41, 'yes', bob)
  assert.equal(await observer.getByRole('checkbox', { name: 'first aid' }).count(), 0)
  assert.equal(deliveries.length, from + 1)

  from = deliveries.length
  await post(A, 42, '@Wanda could you make a poll: Where should we eat?')
  await expectDelivery(from, (payload) => payload.text?.startsWith('Ooh, a vote! What are the options?'))
  await post(A, 43, '@Wanda answer tacos or pizza', alice)
  await expectDelivery(from, (payload) => payload.poll?.question === 'Where should we eat?')
  await observer.getByRole('button', { name: 'vote for Tacos' }).waitFor()

  from = deliveries.length
  await post(A, 44, 'Wanda is a great person')
  await post(A, 47, 'Wanda add more salt to the soup')
  assert.equal(deliveries.length, from)
  await post(A, 45, 'A second cabin https://example.com/another-cabin')
  await page.getByText('Open shared link').nth(1).waitFor()
  const helpCardState = async () =>
    (await (await ctx.request.get(origin + '/api/trip/' + trip(A) + '/canvas')).json()).cards
  const beforeHelp = await helpCardState()
  async function askForHelp(id, text, replyTo) {
    const first = deliveries.length
    const reply = await (await post(A, id, text, alice, replyTo)).json()
    assert.equal(reply.changed, false)
    const send = await expectDelivery(
      first,
      (payload) => payload.chat_id === A && payload.text === reply.reply,
    )
    const shortcuts = send.payload.text.split('\n').filter((line) => line.startsWith('@Wanda '))
    return { reply, shortcuts }
  }
  const helpReply = await askForHelp(70, '@Wanda help')
  for (const heading of ['Trip & board', 'Polls & votes', 'Lists', 'Links & places', 'Budget & expenses']) {
    assert.ok(helpReply.reply.reply.split('\n').includes(heading))
  }
  const capabilities = await askForHelp(71, '@WANDA What can you do?')
  assert.equal(capabilities.reply.reply, helpReply.reply.reply)
  const listHelp = await askForHelp(72, 'Wanda HeLp LiStS')
  const pollHelp = await askForHelp(73, '@Wanda help polls')
  const budgetHelp = await askForHelp(86, '@Wanda help budget')
  const tripHelp = await askForHelp(92, '@Wanda help trip')
  assert.equal(listHelp.shortcuts.length, 5)
  assert.equal(pollHelp.shortcuts.length, 2)
  assert.equal(budgetHelp.shortcuts.length, 6)
  assert.deepEqual(await helpCardState(), beforeHelp)

  from = deliveries.length
  for (const [id, chatter] of [
    [74, 'Can anyone help with the trip?'],
    [75, 'Wanda help is on the way'],
    [76, 'The example said “ask @Wanda for help”.'],
  ]) {
    const result = await (await post(A, id, chatter)).json()
    assert.equal(result.ignored, 'unsupported command')
  }
  assert.equal(deliveries.length, from)
  const unknownText = 'Could you teleport us, @Wanda?'
  const unknown = await askForHelp(77, unknownText)
  assert.equal(unknown.reply.reply, 'Happy to help with the trip! Tell me what you’re after, or send @Wanda help to see what I can do.')
  assert.equal((await (await post(A, 77, unknownText)).json()).duplicate, true)
  assert.equal(deliveries.length, from + 1)
  assert.deepEqual(await helpCardState(), beforeHelp)

  const shortcutList = await (await post(A, 81, listHelp.shortcuts[0])).json()
  assert.equal(shortcutList.changed, true)
  await observer.getByRole('checkbox', { name: 'Headlamp', exact: true }).waitFor()
  const shortcutPoll = await (await post(A, 82, pollHelp.shortcuts[0])).json()
  assert.ok(shortcutPoll.pollWidgetId)
  await observer.getByRole('button', { name: 'vote for Cafe', exact: true }).waitFor()

  from = deliveries.length
  const incomplete = await (await post(A, 83, '@Wanda add marshmallows')).json()
  assert.equal(incomplete.reply, 'Which list should I add that to?')
  const listPrompt = await expectDelivery(from, (payload) => payload.text === incomplete.reply)
  await askForHelp(84, '@Wanda help lists', { id: listPrompt.id })
  const added = await (await post(A, 85, 'Essentials', alice, { id: listPrompt.id })).json()
  assert.equal(added.changed, true)
  await observer.getByRole('checkbox', { name: 'marshmallows', exact: true }).waitFor()
  await expectDelivery(from, (payload) => payload.text === added.reply)
  for (const [index, shortcut] of listHelp.shortcuts.slice(1).entries()) {
    const result = await (await post(A, 93 + index, shortcut)).json()
    assert.equal(result.changed, true)
  }
  await observer.locator('input[aria-label="List title"][value="Day bag"]').waitFor()
  const renamedFromHelp = await (await post(A, 97, pollHelp.shortcuts[1])).json()
  assert.equal(renamedFromHelp.changed, true)
  from = deliveries.length
  await post(A, 98, tripHelp.shortcuts[1])
  await expectDelivery(from, (payload) => payload.chat_id === A && payload.text?.endsWith(link(A)))

  const budgetCard = page.getByRole('region', { name: 'Trip budget' })
  const otherBudget = observer.getByRole('region', { name: 'Trip budget' })
  const worked = async (id, text, reply) => {
    const response = await (await post(A, id, text)).json()
    assert.ok(response.ok)
    if (reply) assert.equal(response.reply, reply)
    return response
  }
  await worked(87, budgetHelp.shortcuts[0])
  await otherBudget.getByText('Alex: USD 600.00', { exact: true }).waitFor()
  await budgetCard.getByRole('button', { name: 'Edit my budget' }).click()
  await page.getByLabel('Amount', { exact: true }).fill('725.50')
  await page.getByRole('button', { name: 'Save budget', exact: true }).click()
  await otherBudget.getByText('Alex: USD 725.50', { exact: true }).waitFor()
  assert.match((await worked(88, budgetHelp.shortcuts[1])).reply, /^Your budget is USD 725\.50 per person\./)

  await worked(89, budgetHelp.shortcuts[3], 'Set the group budget to USD 500.00.')
  await otherBudget.getByText('USD 500.00', { exact: true }).waitFor()
  await budgetCard.getByRole('button', { name: 'Edit trip target' }).click()
  await page.getByLabel('Amount', { exact: true }).fill('550')
  await page.getByRole('button', { name: 'Save trip target' }).click()
  await otherBudget.getByText('USD 550.00', { exact: true }).waitFor()
  await worked(90, budgetHelp.shortcuts[4], 'The group budget is USD 550.00.')
  const bobBudget = await (await post(A, 99, budgetHelp.shortcuts[0], bob)).json()
  assert.equal(bobBudget.changed, true)
  const bobClear = await (await post(A, 100, budgetHelp.shortcuts[2], bob)).json()
  assert.equal(bobClear.reply, 'Done, your personal budget is cleared.')
  await otherBudget.getByText('Alex: USD 725.50', { exact: true }).waitFor()

  // With a USD target, both the documented ISO form and the native mention with a dollar amount resolve to USD.
  assert.equal(budgetHelp.shortcuts[5], '@Wanda expense USD 84.50 | Dinner')
  const expenseText = 'Wanda expense $84.50 | Dinner'
  from = deliveries.length
  const dinner = await worked(91, expenseText)
  assert.equal(dinner.reply, 'Got it, Alex! Added Dinner for $84.50, split evenly across all 2 travelers.')
  assert.ok(dinner.expenseId)
  await expectDelivery(from, (payload) => payload.text === 'Got it, Alex! Added Dinner for $84.50, split evenly across all 2 travelers.')
  await otherBudget.getByText('USD 126.50', { exact: true }).waitFor()
  await otherBudget.getByText('USD 423.50', { exact: true }).waitFor()
  await otherBudget.getByText('Alex: USD 725.50', { exact: true }).waitFor()
  await otherBudget.getByText('USD 550.00', { exact: true }).waitFor()
  await observer.getByRole('link', { name: 'expenses' }).click()
  const dinnerRow = observer
    .getByRole('listitem')
    .filter({ has: observer.getByText('Dinner', { exact: true }) })
  await dinnerRow.getByText('USD 84.50', { exact: true }).waitFor()
  await dinnerRow.getByText(/^Alex paid/).waitFor()
  assert.equal(await dinnerRow.getByRole('button', { name: 'Edit Dinner' }).count(), 0)
  await observer.getByRole('link', { name: 'trip space' }).click()
  await observer.setViewportSize({ width: 390, height: 844 })
  await otherBudget.getByRole('button', { name: 'Set my budget' }).scrollIntoViewIfNeeded()
  assert.ok((await otherBudget.boundingBox()).width <= 390)
  await otherBudget.getByText('USD 423.50', { exact: true }).waitFor()
  await observer.setViewportSize({ width: 1280, height: 900 })

  const before = deliveries.length
  await Promise.all([
    page.getByRole('checkbox', { name: 'Passport', exact: true }).click(),
    post(A, 12, 'Wanda add to Packing | Charger'),
  ])
  await page.getByRole('checkbox', { name: 'Charger', exact: true }).waitFor()
  await page.getByRole('checkbox', { name: 'Passport', checked: true }).waitFor()
  await observer.getByRole('checkbox', { name: 'Charger', exact: true }).waitFor()
  await observer.getByRole('checkbox', { name: 'Passport', checked: true }).waitFor()
  await observer.getByLabel('notifications').click()
  await observer.getByText('added an expense', { exact: false }).waitFor()
  await other.close()
  const ses = (await ctx.cookies()).find((c) => c.name.startsWith('wander_s_'))
  const snapshot = await (await ctx.request.get(origin + '/api/trip/' + trip(A) + '/canvas')).json()
  for (const forbidden of [
    alice,
    bob,
    'pilotMessageReceipts',
    'pilotBudgetDeliveries',
    'pilotWandaClarifications',
    code,
  ])
    assert.ok(!JSON.stringify(snapshot.cards).includes(forbidden))
  assert.ok(ses.httpOnly)
  await denied('/live/' + trip(B), { Cookie: ses.name + '=' + ses.value })
  if (bin) {
    const replacement = await start('0')
    try {
      assert.equal((await fetch(origin + '/health')).status, 503)
      assert.equal((await fetch('http://127.0.0.1:' + replacement.port + '/health')).status, 200)
    } finally {
      await replacement.close()
    }
  }
  await service.close()
  service = await start()
  await page.getByText('Live', { exact: true }).waitFor()
  await page.getByText('Alex: USD 725.50', { exact: true }).waitFor()
  await post(A, 1, '@Wanda start a trip Summer Vacation')
  await post(A, 12, 'Wanda add to Packing | Charger')
  assert.equal(deliveries.length, before + 1)
  from = deliveries.length
  const confirmed = await (await post(A, 46, 'yes', bob, { id: missing.id, guid: missing.guid })).json()
  assert.ok(confirmed.changed)
  await page.getByRole('checkbox', { name: 'first aid' }).waitFor()
  await expectDelivery(from, (payload) => payload.text === 'Created Emergencies with 1 item.')
  const replayed = await (await post(A, 46, 'yes', bob, { id: missing.id, guid: missing.guid })).json()
  assert.equal(replayed.duplicate, true)
  assert.equal(deliveries.length, from + 1)
  assert.equal(await page.getByRole('checkbox', { name: 'first aid' }).count(), 1)
  from = deliveries.length
  assert.equal((await (await post(A, 70, '@Wanda help')).json()).duplicate, true)
  assert.equal((await (await post(A, 77, unknownText)).json()).duplicate, true)
  assert.equal(deliveries.length, from)
  await post(A, 13, 'Wanda add to Packing | After restart')
  await page.getByRole('checkbox', { name: 'After restart', exact: true }).waitFor()
  await page.getByRole('link', { name: 'expenses' }).click()
  const duplicateDinner = await worked(91, expenseText)
  assert.equal(duplicateDinner.duplicate, true)
  const retainedDinner = page.getByRole('listitem').filter({ has: page.getByText('Dinner', { exact: true }) })
  await retainedDinner.getByText('USD 84.50', { exact: true }).waitFor()
  assert.equal(await retainedDinner.count(), 1)
  await retainedDinner.getByRole('button', { name: 'Edit Dinner' }).click()
  await page.getByLabel('Amount', { exact: true }).fill('82.25')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await retainedDinner.getByText('USD 82.25', { exact: true }).waitFor()
  await page.getByRole('link', { name: 'trip space' }).click()
  await budgetCard.getByText('USD 425.75', { exact: true }).waitFor()
  await page.getByRole('link', { name: 'expenses' }).click()
  await page.getByText('Train tickets').waitFor()
  await page.getByRole('link', { name: 'itinerary' }).click()
  await page.getByText('Harbor walk').waitFor()
  assert.equal(await page.getByText('Acropolis walk').count(), 0)
  await page.getByRole('button', { name: 'Log out' }).click()
  await page.getByText('Which number is yours?').waitFor()
  assert.equal((await ctx.request.get(origin + '/api/trip/' + trip(A) + '/canvas')).status(), 401)
  const second = await browser.newContext()
  const bPage = await second.newPage()
  await bPage.goto(link(A))
  await bPage.getByText('Claimed by Alex').waitFor()
  const aBase = origin + '/api/trip/' + trip(A) + '/',
    bBase = origin + '/api/trip/' + trip(B) + '/'
  const headers = { origin, 'x-wander-invite': new URL(link(A)).hash.slice(1) }
  const bHeaders = { origin, 'x-wander-invite': new URL(link(B)).hash.slice(1) }
  const info = await (await second.request.get(aBase + 'invite', { headers })).json()
  const picker = info.members.find((m) => m.claimed).id
  const request = (action, data) => second.request.post(aBase + action, { headers, data })
  const latestCode = () =>
    deliveries
      .filter((d) => d.to === alice)
      .at(-1)
      .text.match(/\d{6}/)[0]
  assert.equal(
    (await second.request.post(bBase + 'challenge', { headers: bHeaders, data: { picker } })).status(),
    400,
  )
  offset += 61000
  const firstChallenge = await (await request('challenge', { picker })).json(),
    oldCode = latestCode()
  assert.equal((await request('challenge', { picker })).status(), 429)
  offset += 61000
  const newer = await (await request('challenge', { picker })).json()
  assert.equal(
    (await request('verify', { challenge: firstChallenge.challenge, code: oldCode })).status(),
    400,
  )
  offset += 301000
  assert.equal((await request('verify', { challenge: newer.challenge, code: latestCode() })).status(), 400)
  const valid = await (await request('challenge', { picker })).json()
  assert.equal(
    (
      await ctx.request.post(aBase + 'verify', {
        headers,
        data: { challenge: valid.challenge, code: latestCode() },
      })
    ).status(),
    400,
  )
  const attempts = await Promise.all([
    request('verify', { challenge: valid.challenge, code: latestCode() }),
    request('verify', { challenge: valid.challenge, code: latestCode() }),
  ])
  assert.deepEqual(attempts.map((r) => r.status()).sort(), [200, 400])
  assert.equal((await second.request.get(aBase + 'canvas')).status(), 200)
  assert.equal((await second.request.get(bBase + 'canvas')).status(), 401)
  const target = 5001 + deliveries.findIndex((d) => d.poll)
  const vote = async (chat, id) => {
    const raw = JSON.stringify({
      event: 'poll.voted',
      message: {
        id,
        chat_id: chat,
        handle: bob,
        kind: 'poll_vote',
        direction: 'in',
        status: 'received',
        ts_ms: Date.now(),
        target_id: target,
        vote: { option_ids: ['0'] },
      },
    })
    return (
      await fetch(origin + '/webhooks/zerosettle', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-zerosettle-signature': signSample(raw) },
        body: raw,
      })
    ).json()
  }
  await vote(B, 19)
  const getPoll = async () =>
    (await (await second.request.get(aBase + 'canvas')).json()).cards.find((w) => w.title === 'Dinner?')
  assert.equal((await getPoll()).options[0].voters.length, 0)
  await vote(A, 20)
  assert.equal((await getPoll()).options[0].voters.length, 1)
  groups[0].participants = [bob]
  assert.equal((await second.request.get(aBase + 'canvas')).status(), 401)
  const bInfo = await (await second.request.get(bBase + 'invite', { headers: bHeaders })).json(),
    bPicker = bInfo.members[0].id
  const bReq = (act, data) => second.request.post(bBase + act, { headers: bHeaders, data })
  for (const [status, reason] of [
    [403, 'didn’t go through'],
    [503, 'not sure that code arrived'],
  ]) {
    offset += 61000
    dmFailure = status
    const failure = await bReq('challenge', { picker: bPicker })
    assert.equal(failure.status(), 502)
    assert.ok((await failure.json()).error.includes(reason))
  }
  offset += 61000
  dmFailure = 0
  const final = await (await bReq('challenge', { picker: bPicker })).json()
  const bCode = deliveries
    .filter((p) => p.to === bob)
    .at(-1)
    .text.match(/\d{6}/)[0]
  for (let n = 0; n < 5; n++)
    assert.equal(
      (
        await bReq('verify', { challenge: final.challenge, code: bCode === '123456' ? '654321' : '123456' })
      ).status(),
      400,
    )
  assert.equal((await bReq('verify', { challenge: final.challenge, code: bCode })).status(), 400)
  if (bin) {
    offset += 3600001
    const r = await (await bReq('challenge', { picker: bPicker })).json()
    const code = deliveries
      .filter((p) => p.to === bob)
      .at(-1)
      .text.match(/\d{6}/)[0]
    assert.equal((await bReq('verify', { challenge: r.challenge, code })).status(), 200)
    await bReq('name', { name: 'Bob' })
    const canvas = await (await second.request.get(bBase + 'canvas')).json()
    assert.deepEqual(
      canvas.cards.find((w) => w.id === 'w_destination').options.find((o) => o.text === 'Porto').voters,
      ['Bob'],
    )
  }
  await second.close()
  const C = 'iMessage;+;chatExpenseSplits'
  const payer = '+12025550103',
    otherAlex = '+12025550104'
  groups.push({ chat_id: C, participants: [alice, bob, payer, otherAlex] })
  from = deliveries.length
  await post(C, 200, '@Wanda start a trip Expense splits', payer)
  const invite = (await expectDelivery(from, (payload) => payload.chat_id === C)).payload.text
    .split(' ')
    .at(-1)
  const splitApi = origin + '/api/trip/' + trip(C) + '/'
  const inviteHeaders = { origin, 'x-wander-invite': new URL(invite).hash.slice(1) }
  const claim = async (handle, name, options) => {
    const context = await browser.newContext(options)
    const request = (action, data) =>
      context.request.post(splitApi + action, { headers: inviteHeaders, data })
    const preview = await (await context.request.get(splitApi + 'invite', { headers: inviteHeaders })).json()
    const picker = preview.members.find((member) => member.masked.endsWith(handle.slice(-4))).id
    const challenge = await (await request('challenge', { picker })).json()
    const code = deliveries.findLast((payload) => payload.to === handle).text.match(/\d{6}/)[0]
    assert.equal((await request('verify', { challenge: challenge.challenge, code })).status(), 200)
    assert.equal((await request('name', { name })).status(), 200)
    return context
  }
  const splitOwner = await claim(payer, 'Sam', { viewport: { width: 390, height: 844 } })
  const splitObserver = await claim(alice, 'Alex Reed')
  await (await claim(bob, 'Maya')).close()
  await (await claim(otherAlex, 'Alex Lee')).close()
  const payPage = await splitOwner.newPage(),
    sharePage = await splitObserver.newPage()
  for (const p of [payPage, sharePage]) {
    await p.goto(invite)
    await p.getByRole('link', { name: 'expenses' }).click()
  }
  const splitBoard = async () => await (await splitOwner.request.get(splitApi + 'canvas')).json()
  const splitPost = async (id, text, sender = payer, reply) =>
    await (await post(C, id, text, sender, reply)).json()
  const dinnerMessage = 'Wanda, I covered $85.43 for dinner. Split it between me, Alex Reed, and Maya'
  const dinnerSplit = await splitPost(201, dinnerMessage)
  assert.match(dinnerSplit.reply, /^Got it, Sam! Added dinner for \$85\.43, split between you, Alex Reed, and Maya\.$/)
  assert.ok(
    (await splitPost(202, 'Wanda, log $60 for the airport ride. Alex Reed and Maya are splitting it'))
      .expenseId,
  )
  const row = (p, title) =>
    p
      .locator('li')
      .filter({ has: p.getByText(title, { exact: true }) })
      .first()
  const splitRows = async (p, title, count) => {
    const entry = row(p, title)
    await entry.getByText(/^Sam paid/).waitFor()
    const details = entry.locator('details')
    const toggle = details.locator('summary')
    await entry.getByText('Split details · ' + count + ' people', { exact: true }).waitFor()
    if ((await details.getAttribute('open')) === null) await toggle.click()
    return details
  }
  const ids = { 'Alex Reed': alice, Maya: bob, Sam: payer }
  const sorted = Object.keys(ids).sort((a, b) =>
    zeroSettleSenderId(ids[a]) < zeroSettleSenderId(ids[b]) ? -1 : 1,
  )
  async function checkShare(details, name, amount) {
    await details
      .locator('dl > div')
      .filter({ has: sharePage.getByText(name, { exact: true }) })
      .getByText('USD ' + amount, { exact: true })
      .waitFor()
  }
  const dinnerDetails = await splitRows(sharePage, 'dinner', 3)
  for (const name of sorted)
    await checkShare(dinnerDetails, name, sorted.indexOf(name) < 2 ? '28.48' : '28.47')
  const rideDetails = await splitRows(sharePage, 'the airport ride', 2)
  for (const name of ['Alex Reed', 'Maya']) await checkShare(rideDetails, name, '30.00')
  assert.equal(await rideDetails.getByText('Sam', { exact: true }).count(), 0)
  const checkTransfers = async (expected) => {
    await sharePage.getByRole('button', { name: 'settle up' }).click()
    const dialog = sharePage.getByRole('dialog')
    for (const [name, amount] of Object.entries(expected)) {
      const debtor = dialog.getByRole('listitem').filter({ hasText: name + ' pays Sam' })
      await debtor.getByText('USD ' + amount, { exact: true }).waitFor()
    }
    assert.equal(await dialog.getByRole('listitem').count(), 2)
    await dialog.getByRole('button', { name: 'close' }).click()
  }
  await checkTransfers(
    Object.fromEntries(
      ['Alex Reed', 'Maya'].map((name) => [name, sorted.indexOf(name) < 2 ? '58.48' : '58.47']),
    ),
  )
  const editBody = {
    action: 'edit-expense',
    id: dinnerSplit.expenseId,
    title: 'dinner',
    value: '85.43',
    currency: 'USD',
    category: 'other',
  }
  const editSplit = (context, splitAmong) =>
    context.request.post(splitApi + 'edit', { headers: { origin }, data: { ...editBody, splitAmong } })
  assert.equal((await editSplit(splitOwner, [])).status(), 400)
  assert.equal((await editSplit(splitOwner, ['unverified-member'])).status(), 400)
  assert.equal((await editSplit(splitObserver, [zeroSettleSenderId(alice)])).status(), 403)
  await row(payPage, 'dinner').getByRole('button', { name: 'Edit dinner' }).click()
  const splitEditor = payPage.getByRole('dialog')
  await splitEditor.getByText('Paid by Sam', { exact: true }).waitFor()
  const selection = splitEditor.getByRole('group', { name: 'Split with' })
  await selection.getByRole('button', { name: 'Everyone' }).click()
  assert.equal(await selection.getByRole('checkbox', { checked: true }).count(), 4)
  await selection.getByRole('checkbox', { name: 'Sam' }).uncheck()
  await selection.getByRole('checkbox', { name: 'Alex Lee' }).uncheck()
  await splitEditor.getByRole('button', { name: 'Save expense' }).click()
  const updatedDinner = await splitRows(sharePage, 'dinner', 2)
  const [remainderRecipient, otherSharer] = sorted.filter((name) => name !== 'Sam')
  await checkShare(updatedDinner, remainderRecipient, '42.72')
  await checkShare(updatedDinner, otherSharer, '42.71')
  await sharePage
    .locator('section')
    .filter({ has: sharePage.getByRole('heading', { name: 'Total spent', exact: true }) })
    .getByText('USD 145.43', { exact: true })
    .waitFor()
  await checkTransfers({ [remainderRecipient]: '72.72', [otherSharer]: '72.71' })

  from = deliveries.length
  assert.ok(
    (await splitPost(203, 'Wanda, I covered $0.04 for tea. Split with Alex')).reply.startsWith(
      'Which Alex did you mean?',
    ),
  )
  const choice = await expectDelivery(from, (payload) => payload.text?.startsWith('Which Alex did you mean?'))
  assert.match(choice.payload.text, /1\. Alex Reed\n2\. Alex Lee/)
  assert.equal((await splitPost(204, '1', bob, { id: choice.id })).ignored, 'unmatched clarification')
  assert.equal(
    (await (await post(B, 204, '1', bob, { id: choice.id })).json()).ignored,
    'unsupported command',
  )
  assert.equal((await splitBoard()).expenses.length, 2)
  const missingParticipant = await splitPost(205, 'Wanda, I paid USD 8 for cocoa. Split with Morgan')
  assert.equal(missingParticipant.reply, 'I don’t see Morgan on the trip. Who should take that share?')
  assert.equal((await splitBoard()).expenses.length, 2)
  await expectDelivery(from, (payload) => payload.text === missingParticipant.reply)

  await service.close()
  if (bin) {
    const pool = new pg.Pool({ connectionString: env.DATABASE_URL })
    const id = trip(C)
    const legacy = new Y.Doc()
    try {
      const { rows } = await pool.query('SELECT snapshot FROM wander_trip WHERE id=$1', [id])
      Y.applyUpdate(legacy, rows[0].snapshot)
      legacy.getMap('expenses').set('legacy-unspecified', {
        id: 'legacy-unspecified',
        title: 'Legacy coffee',
        amount: 4.03,
        category: 'food',
        paidBy: zeroSettleSenderId(payer),
        date: '2020-01-01',
        createdAt: 1,
      })
      await pool.query('UPDATE wander_trip SET snapshot=$1 WHERE id=$2', [
        Buffer.from(Y.encodeStateAsUpdate(legacy)),
        id,
      ])
    } finally {
      legacy.destroy()
      await pool.end()
    }
  }
  service = await start()
  assert.equal((await splitPost(201, dinnerMessage)).duplicate, true)
  assert.equal(
    deliveries.filter((payload) => payload.chat_id === C && payload.text === dinnerSplit.reply).length,
    1,
  )
  await sharePage.getByText('Live', { exact: true }).waitFor()
  assert.equal((await splitBoard()).expenses.filter((expense) => expense.title === 'dinner').length, 1)
  if (bin) {
    const legacy = await splitRows(sharePage, 'Legacy coffee', 4)
    assert.deepEqual((await legacy.locator('dd').allTextContents()).sort(), [
      'USD 1.00',
      'USD 1.01',
      'USD 1.01',
      'USD 1.01',
    ])
  }
  const chosen = await splitPost(206, '1', payer, { id: choice.id, guid: choice.guid })
  assert.equal(chosen.reply, 'Got it, Sam! Added tea for $0.04, all on Alex Reed’s share.')
  assert.equal((await splitPost(206, '1', payer, { id: choice.id, guid: choice.guid })).duplicate, true)
  await row(sharePage, 'tea').getByText('Split details · 1 person').waitFor()
  await splitPost(207, 'Wanda, my budget is $600')
  await splitPost(208, 'Wanda, I can spend about USD 800 on this trip', alice)
  await splitPost(209, 'Wanda, my budget is EUR 450', bob)
  await splitPost(210, '@Wanda budget target USD 2000')
  assert.equal(
    (await splitPost(211, 'Wanda, what’s everyone’s budget?')).reply,
    'Personal budgets: 3 of 4 responded.\nEUR 450.00\nUSD 600.00–USD 800.00',
  )
  assert.equal(
    (await splitPost(212, 'Wanda I paid USD $85.43 for breakfast')).reply,
    'Got it, Sam! Added breakfast for $85.43, split evenly across all 4 travelers.',
  )
  await row(sharePage, 'breakfast').getByText('Split details · 4 people').waitFor()
  assert.equal((await splitPost(213, 'I paid $17 for lunch')).ignored, 'unsupported command')
  const cocoa = await splitPost(214, '@Wanda answer Maya')
  assert.equal(cocoa.reply, 'Got it, Sam! Added cocoa for $8.00, all on Maya’s share.')
  assert.deepEqual(
    (await splitBoard()).expenses.find((expense) => expense.id === cocoa.expenseId).splitAmong,
    [zeroSettleSenderId(bob)],
  )
  await payPage.getByRole('button', { name: 'add expense' }).click()
  await payPage.getByLabel('what for').fill('Museum tickets')
  await payPage.getByLabel('Amount', { exact: true }).fill('10.01')
  const createSelection = payPage.getByRole('group', { name: 'Split with' })
  await createSelection.getByRole('checkbox', { name: 'Sam' }).uncheck()
  await createSelection.getByRole('checkbox', { name: 'Alex Lee' }).uncheck()
  await payPage.getByRole('dialog').getByRole('button', { name: 'add expense' }).click()
  const tickets = await splitRows(sharePage, 'Museum tickets', 2)
  await checkShare(tickets, remainderRecipient, '5.01')
  await checkShare(tickets, otherSharer, '5.00')
  await splitOwner.close()
  await splitObserver.close()
  console.log(
    'Verified hosted claims and trip isolation, live collaborative edits, Wanda commands and help, four-person expense splits and Settle Up, payer-only editing, legacy expense fallback, conversational budgets, and durable clarification and expense replay.',
  )
} finally {
  await browser?.close()
  await service?.close()
  if (nativeStarted)
    execFileSync(path.join(bin, 'pg_ctl'), ['-D', path.join(dir, 'db'), '-m', 'fast', '-w', 'stop'])
  rmSync(dir, { recursive: true, force: true })
}

// Open the exact synthetic PostgreSQL trip snapshot in the original Trip Space.
async function compareWorkspace(hosted) {
  const id = new URL(hosted.url()).pathname.split('/').pop()
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL })
  try {
    const { rows } = await pool.query('SELECT snapshot FROM wander_trip WHERE id=$1', [id])
    writeFileSync(
      path.join(dir, createHash('sha256').update('wander-reference').digest('hex').slice(0, 32) + '.ydoc'),
      rows[0].snapshot,
    )
  } finally {
    await pool.end()
  }
  const relay = await startServer({
    port: 0,
    host: '127.0.0.1',
    dataDir: dir,
    zerosettle: null,
    handleSignals: false,
    quiet: true,
  })
  const original = await browser.newPage()
  try {
    await original.route('https://maps.google.com/**', (r) => r.fulfill({ body: 'Map' }))
    await original.goto('http://127.0.0.1:' + relay.port + '/t/reference')
    await original.getByRole('textbox', { name: 'your name', exact: true }).fill('Manual owner')
    await original.getByRole('button', { name: 'continue as guest', exact: true }).click()
    await original.getByRole('button', { name: 'vote for Beach' }).waitFor()
    const banner = original.getByLabel('dismiss banner')
    if (await banner.isVisible()) await banner.click()
    for (const [size, viewport] of Object.entries({
      desktop: { width: 1440, height: 1000 },
      mobile: { width: 390, height: 844 },
    })) {
      for (const [kind, p] of [
        ['original', original],
        ['hosted', hosted],
      ]) {
        await p.setViewportSize(viewport)
        await p.getByRole('link', { name: 'itinerary' }).waitFor()
        await p.evaluate(() => document.fonts.ready)
        if (size === 'mobile') {
          await p.waitForFunction(() => {
            const card = document.querySelector('section[id^="widget-"]')?.getBoundingClientRect()
            return card && card.left >= 0 && card.right <= innerWidth
          })
        }
        await p.screenshot({ path: '/tmp/wander-parity-' + kind + '-' + size + '.png' })
      }
      const metrics = (p) =>
        p.evaluate(() => {
          const card = document.querySelector('[aria-label="delete widget"]').closest('section')
          const style = getComputedStyle(card),
            grid = getComputedStyle(card.closest('.bg-dot-grid'))
          return [
            style.backgroundColor,
            style.borderRadius,
            style.fontFamily,
            card.offsetWidth,
            grid.backgroundImage,
          ]
        })
      assert.deepEqual(await metrics(original), await metrics(hosted))
    }
  } finally {
    await original.close()
    await relay.close()
  }
}
