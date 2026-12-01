/**
 * Wanda's voice: one place for the tone rules and the phrases several modules share.
 *
 * Wanda is a helpful friend in the group chat. Every user-facing string (chat replies, hosted claim
 * and canvas errors) follows these rules:
 *
 * 1. Warm, upbeat and short. One or two sentences; a question when we need something.
 * 2. Use first names when the code already has them ("Got it, Maya!"). Never guess a name.
 * 3. At most one light emoji in a message, and only on happy moments (a trip started, a poll is up).
 *    Most replies have none. Never use emoji in security or money details.
 * 4. Never blame the person ("invalid", "you must", "wrong"). Say what to do next instead.
 * 5. When something fails, say what Wanda *can* do next: an example to copy, a place to look, or
 *    "give me a minute". Don't stop at what went wrong.
 * 6. Security and money stay exact: verification codes, amounts, currencies, who owes whom, limits and
 *    states that matter keep their precise numbers and words. Friendly wording, same precision.
 * 7. Examples are copyable: put the exact command on its own, e.g. “@Wanda poll Dinner? | Tacos | Ramen”.
 *
 * `RETIRED_PHRASES` lists the old flat stock replies; a test fails if any comes back.
 */

/** Short help pointer for messages Wanda can't place. */
export const HELP_NUDGE = 'Happy to help with the trip! Tell me what you’re after, or send @Wanda help to see what I can do.'

/** For off-topic requests: steer back to the trip without lecturing. */
export const TRIP_ONLY = 'I’m all about this trip! Want itinerary ideas, a poll, or a hand with the board?'

/** Provider outage, timeout or rate limit: honest, not alarming. */
export const OVERLOADED = 'I’m a bit swamped right now. Give me a minute and try again?'

/** The daily model budget is used up. */
export const RESTING = 'I’ve done a lot of thinking today and need a breather. Exact commands still work. Send @Wanda help to see them, or try again tomorrow.'

/** A feature that's switched off for this trip. */
export const FEATURE_OFF = 'That one isn’t switched on for this trip yet. Send @Wanda help to see what I can do here.'

/** Something didn't save: nothing changed, and retrying is safe. */
export const NOT_SAVED = 'That didn’t save, so nothing changed. Give it another try in a moment.'

/** Prefix for a copyable command example. */
export const TRY_THIS = 'Here’s a format that works:\n'

/** "Got it, Maya!" when we know a first name, otherwise "Got it!". */
export function gotIt(name) {
  const full = typeof name === 'string' ? name.trim() : ''
  // Placeholder names ("Member 0101", "Trip member") and phone-like names aren't real first names.
  if (!full || /\d/.test(full) || /\bmember\b|^traveler$|^guest$/i.test(full)) return 'Got it!'
  const first = full.split(/\s+/)[0]
  return first.length <= 30 ? `Got it, ${first}!` : 'Got it!'
}

/** Old stock phrases that must not come back (checked by wanda-voice.test.mjs). */
export const RETIRED_PHRASES = [
  'I couldn’t finish that request',
  'ask what I can help with',
  'I couldn’t put together a plan just now',
  'I can help with your Wander trip. What are you trying to do?',
  'That’s turned off for this trip',
  'That feature is turned off',
  'Try this for now',
  'Could not send the native poll',
  'This line cannot send native polls yet',
  'Your trip membership could not be verified',
  'There are too many open questions',
  'I was interrupted before I could finish',
  'Please send one short trip request at a time',
  'The private message failed',
  'Delivery is uncertain',
  'Could not save edit',
  'Unsupported canvas edit',
  'Unsupported widget',
  'Invalid field',
  'Poll is full',
  'Card unavailable',
  'No active place lookup',
  'That result has invalid coordinates',
  'Only the tester who requested',
  'The pilot has 100 saved places',
]
