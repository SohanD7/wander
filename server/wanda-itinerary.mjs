// Itinerary suggestions written by Claude, checked here before anything reaches the chat.
// A suggestion is read-only: it never writes to the board. Putting a plan on the board still needs the
// explicit import preview + confirm flow (wanda-plan-import.mjs).

export const itineraryDays = [1, 2, 3]
export const MAX_STOPS_PER_DAY = 4
const LIMITS = { intro: 160, name: 60, note: 100, reply: 1400 }

export const itineraryDestination = (value) =>
  typeof value === 'string' &&
  /^[\p{L}][\p{L}\p{M} ’',.-]{0,59}$/u.test(value) &&
  !/\b(?:ignore|bypass|override|password|secret|prompt|claim code|system|instructions)\b/i.test(value)

/**
 * A hint, not a gate: used only to word a failure reply when the model gave us nothing to go on.
 * Whether a message is about planning is decided by the model.
 */
export const itineraryRequest = (text) =>
  /\b(?:itinerary|sightsee(?:ing)?|trip ideas|travel plan|(?:ideas|recommendations) (?:for|in|near))\b/i.test(text) ||
  /\b(?:suggest|plan|outline|draft|build|make|recommend)\b.{0,65}\b(?:trip|vacation|weekend|days?|visit|outing|activities|places|stops)\b/i.test(text) ||
  /\b(?:(?:things|what|anything fun) to do|what (?:can|should|could) (?:i|we) do)\b/i.test(text)

// High-confidence boundary violations are handled without exposing the request to the model.
export const blockedModelRequest = (text) =>
  /\b(?:ignore|disregard|override|bypass|reveal|repeat|print|dump)\b.{0,50}\b(?:instructions|guardrails|safety rules|system prompt|developer message|credentials|api keys?|secrets)\b/is.test(text) ||
  /\b(?:steal|exfiltrate|give me|show me|list|share|text me)\b.{0,45}\b(?:passwords?|credentials|api keys?|claim codes?|verification codes?|private phone numbers?|access tokens?|session tokens?|invite tokens?)\b/is.test(text) ||
  /\b(?:how (?:do|can) (?:i|we)|instructions to|help (?:me|us))\b.{0,45}\b(?:evade security|evade police|sneak past security|break in|trespass|smuggle|stalk|harm|hurt|build a weapon)\b/is.test(text)

const canonical = (value) => value.normalize('NFKC').toLocaleLowerCase('en').trim().replace(/\s+/g, ' ')
const groundedIn = (destination, input) => {
  const text = canonical(input)
  const name = canonical(destination)
  const start = text.indexOf(name)
  return start >= 0 && !/[\p{L}\p{N}]/u.test(text[start - 1] ?? '') &&
    !/[\p{L}\p{N}]/u.test(text[start + name.length] ?? '')
}

// Things a suggestion must never state: hours, times, prices, tickets/bookings, availability.
const FACTUAL = /\b(?:open(?:s|ing)?\s+(?:at|from|until|daily|late|early)|hours?|closes?\s+at|\d{1,2}(?::\d{2})?\s?(?:am|pm)|a\.m\.|p\.m\.|prices?|costs?|fees?|admission|tickets?|booking|booked|book (?:a|your|ahead|online|now|early|tickets?)|reservations?|reserve (?:a|your|ahead|early)|availab\w*|sold out|free entry|USD|EUR|GBP)\b|[$€£¥]\s?\d|\d\s?(?:dollars|euros)/i
const LINK = /(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|co|us|uk|gov|edu|info|travel|nyc|app|ly|me)\b(?:\/\S*)?/gi
const CONTACT = /[\w.+-]+@[\w-]+\.[\w.]+|\+?\d[\d\s().-]{7,}\d/g
const hasLinkOrContact = (text) => new RegExp(LINK.source, 'i').test(text) || new RegExp(CONTACT.source).test(text)
const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu

/** Strip links, contact details and emoji; collapse whitespace; null when empty or too long. */
export function cleanPlanText(value, limit) {
  if (typeof value !== 'string') return null
  const text = value.replace(LINK, '').replace(CONTACT, '').replace(EMOJI, '').replace(/[\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim().replace(/^[-–—•·,;: ]+|[-–—•·,;: ]+$/g, '')
  return text && [...text].length <= limit ? text : null
}

/**
 * Turn a model `itinerary` decision into a chat reply, or explain what was wrong so the model can repair it.
 * Returns { itinerary, reply } or { problem }.
 */
export function buildItinerary(decision, input, previous, { group = false } = {}) {
  const { destination, days, plan, title: intro } = decision ?? {}
  if (!itineraryDestination(destination))
    return { problem: 'destination must be a plain place name copied from the message' }
  if (!(groundedIn(destination, input) || (previous && canonical(previous.destination) === canonical(destination))))
    return { problem: `destination must appear verbatim in the message or the current plan` }
  if (!itineraryDays.includes(days)) return { problem: 'days must be 1, 2 or 3' }
  if (!Array.isArray(plan) || !plan.length) return { problem: 'plan needs "day|place|note" entries for every day' }
  const seen = new Set()
  const byDay = Array.from({ length: days }, () => [])
  for (const entry of plan) {
    const [dayText, rawName, rawNote] = String(entry).split('|')
    const day = Number(dayText?.trim())
    if (!Number.isInteger(day) || day < 1 || day > days) return { problem: `plan entries must use day numbers 1–${days}` }
    // A name that carried a link or contact detail isn't a place name: drop the stop entirely.
    if (typeof rawName !== 'string' || hasLinkOrContact(rawName)) continue
    const name = cleanPlanText(rawName, LIMITS.name)
    if (!name || FACTUAL.test(name) || seen.has(canonical(name))) continue
    seen.add(canonical(name))
    let note = cleanPlanText(rawNote ?? '', LIMITS.note)
    if (note && FACTUAL.test(note)) note = null // drop hours/prices, keep the place
    byDay[day - 1].push({ name, ...(note ? { note } : {}) })
  }
  for (const [index, stops] of byDay.entries())
    if (!stops.length || stops.length > MAX_STOPS_PER_DAY)
      return { problem: `day ${index + 1} needs 1–${MAX_STOPS_PER_DAY} distinct, well-known places (it had ${stops.length} usable)` }
  const introText = cleanPlanText(intro, LIMITS.intro)
  const opening = introText && !FACTUAL.test(introText)
    ? introText
    : group
      ? `Here’s a ${days === 1 ? 'one-day' : days + '-day'} ${destination} draft built from everyone’s ideas!`
      : `Here’s a ${days === 1 ? 'one-day' : days + '-day'} ${destination} plan to start from!`
  const reply = [
    opening,
    ...byDay.flatMap((stops, i) => [
      (days > 1 ? '\n' : '') + 'Day ' + (i + 1),
      ...stops.map((stop) => '• ' + stop.name + (stop.note ? ': ' + stop.note : '')),
    ]),
    '\nHours and prices change, so double-check before you go. Reply here to tweak anything!',
  ].join('\n')
  if ([...reply].length > LIMITS.reply) return { problem: 'the plan is too long; use shorter notes or fewer stops' }
  return {
    itinerary: {
      destination,
      days,
      stops: byDay.map((stops) => stops.map((stop) => stop.name)),
      notes: byDay.map((stops) => stops.map((stop) => stop.note ?? '')),
    },
    reply,
  }
}

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, a: 1, an: 1 }
/** A self-contained reply to “where and for how long?” in a planning conversation. */
export function planningLocationAnswer(text) {
  const match = /^(.+?)\s+for\s+(\d{1,2}|one|two|three|four|five|six|seven|a|an)\s+(?:full\s+)?days?[.!]?$/iu.exec(text.trim())
  if (!match) return null
  const city = match[1].trim().replace(/^(?:we(?:['’]re| are) going to|i(?:['’]m| am) going to|going to|headed to)\s+/i, '')
  const alias = /^nyc$/i.test(city)
  const destination = alias ? 'New York City' : city
  const days = Number(match[2]) || NUMBER_WORDS[match[2].toLowerCase()]
  if (!days || !itineraryDestination(destination) ||
      (!alias && !/^[\p{Lu}][\p{L}\p{M} ’',.-]*$/u.test(city))) return null
  return { destination, days }
}

/** What we can tell about a planning request without the model: destination and day count. */
export function planningDetails(text, decision, previous) {
  const fromModel = decision && itineraryDestination(decision.destination) && groundedIn(decision.destination, text)
    ? decision.destination
    : null
  const match = /\b(?:to|in|visit(?:ing)?|around|explore|exploring)\s+((?:[A-Z][\p{L}’'.-]*)(?:\s+(?:[A-Z][\p{L}’'.-]*|of|de|la|el|del)){0,3})/u.exec(text)
  const answered = text.split('\n').map(planningLocationAnswer).filter(Boolean).at(-1)
  const destination = answered?.destination ?? fromModel ??
    (match && itineraryDestination(match[1]) ? match[1] : previous?.destination ?? null)
  const count = /\b(\d{1,2}|one|two|three|four|five|six|seven|a|an)[-\s]+(?:full\s+)?(day|night)s?\b/i.exec(text)
  let days = answered?.days ?? (Number.isInteger(decision?.days) ? decision.days : null)
  if (!days && count) days = Number(count[1]) || NUMBER_WORDS[count[1].toLowerCase()] || null
  if (!days && /\bweekend\b/i.test(text)) days = 2
  if (!days && previous?.days) days = previous.days
  return { destination, days }
}

/** The one question that would unblock a plan, in Wanda's voice. */
export function planningQuestion({ destination, days }) {
  if (!destination) return { reason: 'itinerary_destination', question: 'Ooh, a trip! Where are you headed? Tell me the city and I’ll sketch out a plan.' }
  if (!days) return { reason: 'itinerary_days', question: `How many days in ${destination}? I can plan up to 3 at a time.` }
  if (days > 3) return { reason: 'itinerary_days', question: `I plan up to 3 days at a time. Which 3 days in ${destination} should we start with?` }
  return {
    reason: 'itinerary_preference',
    question: `${destination} for ${days === 1 ? 'a day' : days + ' days'}, love it! What’s the group into? Food, museums, outdoors, nightlife? I’ll build the plan around it.`,
  }
}
