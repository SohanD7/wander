// Keeps Wanda's tone consistent: the old flat stock replies stay gone and emoji stay rare.
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FEATURE_OFF, HELP_NUDGE, NOT_SAVED, OVERLOADED, RESTING, RETIRED_PHRASES, TRIP_ONLY, gotIt } from './wanda-voice.mjs'
import { expenseSaved } from './wanda-replies.mjs'

const root = path.dirname(fileURLToPath(import.meta.url))
const sources = fs
  .readdirSync(root, { recursive: true })
  .filter((f) => f.endsWith('.mjs') && !f.includes('.test.') && f !== 'wanda-voice.mjs')
  .map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')])
const emoji = /\p{Extended_Pictographic}/gu
// Quoted string literals and template literals on one line.
const literals = (text) => text.match(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? []

describe('Wanda’s voice', () => {
  it.each(RETIRED_PHRASES)('no reply uses the retired stock phrase “%s”', (phrase) => {
    const hits = sources.filter(([, text]) => text.includes(phrase)).map(([file]) => file)
    expect(hits).toEqual([])
  })

  it('never puts more than one emoji in a single reply string', () => {
    const crowded = sources.flatMap(([file, text]) =>
      literals(text)
        .filter((s) => (s.match(emoji) ?? []).length > 1)
        .map((s) => file + ': ' + s.slice(0, 80)),
    )
    expect(crowded).toEqual([])
  })

  it('keeps emoji rare: only a handful of replies use one', () => {
    const withEmoji = sources.flatMap(([, text]) => literals(text).filter((s) => emoji.test(s)))
    expect(withEmoji.length).toBeLessThanOrEqual(6)
  })

  it('shared phrases say what to do next and never blame the person', () => {
    for (const phrase of [HELP_NUDGE, TRIP_ONLY, OVERLOADED, RESTING, FEATURE_OFF, NOT_SAVED]) {
      expect(phrase).not.toMatch(/\b(?:invalid|you must|wrong|error|failed)\b/i)
      expect(phrase.length).toBeLessThan(160)
      expect((phrase.match(emoji) ?? []).length).toBe(0)
    }
    expect(HELP_NUDGE).toContain('@Wanda help')
    expect(OVERLOADED).toMatch(/minute/)
  })

  it('greets by first name only when it has a real one', () => {
    expect(gotIt('Maya Lopez')).toBe('Got it, Maya!')
    expect(gotIt('Member 0101')).toBe('Got it!')
    expect(gotIt('Trip member')).toBe('Got it!')
    expect(gotIt('+12025550101')).toBe('Got it!')
    expect(gotIt(undefined)).toBe('Got it!')
  })

  it('keeps money replies exact while sounding friendly', () => {
    const roster = new Map([
      ['a', { name: 'Alice' }],
      ['b', { name: 'Bob' }],
    ])
    const reply = expenseSaved(
      { paidBy: 'a', splitAmong: ['a', 'b'], title: 'Dinner', currency: 'USD', minor: 8543 },
      roster,
      true,
    )
    expect(reply).toBe('Got it, Alice! Added Dinner for $85.43, split between you and Bob.')
  })
})
