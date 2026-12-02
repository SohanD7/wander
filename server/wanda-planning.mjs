// Group trip planning in the chat: Wanda asks first, gathers everyone's ideas, then drafts when asked.
//
// 1. A fresh planning request ("help us plan 3 days in New York") opens a session for the chat. Wanda
//    replies with 2–3 questions in one message and invites everyone to chime in.
// 2. Anyone in the group can add ideas by replying to any of Wanda's session messages (or by addressing
//    Wanda while the session is open). Each idea gets a short acknowledgment that encourages others and
//    asks "Shall I create a draft itinerary?".
// 3. When anyone says yes, the original request plus everyone's ideas go to Claude as one brief, and the
//    plan comes back as the usual read-only suggestion (see wanda-itinerary.mjs).
//
// Sessions live in the trip's Yjs document (`pilotWandaPlanning`, keyed by chat) so they survive restarts.
import { gotIt } from './wanda-voice.mjs'

export const PLANNING_MAP = 'pilotWandaPlanning'
export const PLANNING_TTL = 2 * 60 * 60 * 1000
const MAX_IDEAS = 12
const MAX_IDEA_CHARS = 200
const MAX_ASK_IDS = 40
export const planningSessionId = (session) => 'plan:' + (session.startedWith ?? session.askIds[0])

/** The open session for this chat, or null. */
export function planningSession(doc, chatId, now = Date.now()) {
  const session = chatId ? doc.getMap(PLANNING_MAP).get(chatId) : null
  return session && session.expiresAt > now ? session : null
}

/** One friendly message with up to three questions, inviting the whole group to answer. */
export function gatherQuestion({ destination, days }) {
  const questions = []
  if (!destination) questions.push('Where are you headed?')
  if (!days) questions.push(destination ? `How many days in ${destination}?` : 'How many days do you have?')
  questions.push('What’s everyone into: food, museums, outdoors, nightlife, something else?')
  if (questions.length < 3) questions.push('Packed days or laid-back, and any must-sees?')
  const opener = destination
    ? `${destination}${days ? ' for ' + (days === 1 ? 'a day' : days + ' days') : ''}, love it!`
    : 'Ooh, a trip!'
  return [
    `${opener} Before I suggest anything, a few quick questions:`,
    ...questions.slice(0, 3).map((q) => '• ' + q),
    'Everyone feel free to chime in. Just reply to this message!',
  ].join('\n')
}

export function planningPreferenceQuestions({ destination, days }) {
  return [
    destination + ' for ' + (days === 1 ? 'a day.' : days + ' days.'),
    'What are one or two must-sees? Is the group more into food, museums, outdoors, or nightlife?',
    'Would you rather keep the days relaxed or pack more in?',
    'Anyone can reply with ideas, or say “create the draft” to skip these questions.',
  ].join('\n')
}

/** Short acknowledgment for an idea: thanks by name, encourages others, offers to draft. */
export function ideaAck(name, count, drafted = false) {
  const others = count > 1 ? 'Anyone else want to add something?' : 'Anyone else?'
  const offer = drafted ? 'Or shall I update the draft itinerary?' : 'Or shall I create a draft itinerary?'
  return `${gotIt(name)} I’ve added that to the trip ideas. ${others} ${offer}`
}

/** A member's display name from the trip roster, if any. */
export function memberName(doc, senderId) {
  return doc.getMap('pilotRoster').get(senderId)?.name ?? doc.getMap('members').get(senderId)?.name
}

/** "yes", "sure, go ahead", "Wanda, create the draft", "let’s see it" … */
export function isDraftGo(text) {
  const t = String(text ?? '')
    .trim()
    .replace(/^answer\s+/i, '')
    .replace(/[.!]+$/, '')
    .toLowerCase()
  return /^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?|please|absolutely|definitely)(?:[, ]+(?:please|go ahead|do it|let['’]s see it|create it|make it|draft it))?|(?:yes,? )?(?:go ahead|go for it|do it|let['’]s (?:do it|see it|go)|sounds good|we['’]?re ready|ready)|(?:please )?(?:create|make|draft|show|send)(?: (?:us|me))?(?: (?:the|a|that|our))? ?(?:draft|plan|itinerary)(?: itinerary)?(?: (?:now|please))?|draft it|plan it)$/.test(
    t,
  )
}

/** "never mind", "stop planning", "cancel the plan" … ends the session for everyone. */
export function isPlanningStop(text) {
  return /^(?:cancel|never ?mind|stop|nvm|stop planning|end planning|cancel (?:the )?(?:plan|planning|itinerary))[.!]*$/i.test(
    String(text ?? '').trim().replace(/^answer\s+/i, ''),
  )
}

/** Inside a transaction: close the chat's session. */
export function endPlanning(doc, chatId) {
  doc.getMap(PLANNING_MAP).delete(chatId)
}

export function planningBoardQuestion(text) {
  const destination = /\b(?:board(?!\s+games?\b)|canvas|wander|itinerary tab)\b/i
  const asksStatus = /^(?:is|are|was|were|has|have|did|can i|can we|where|how (?:do|can|would)|does|will|what)\b/i
  const asksToSave = /^(?:(?:can|could|would|will) (?:you|we)\s+|please\s+)?(?:add|save|put|post)\b/i
  const asksToFindDraft = /^where (?:do|can) (?:i|we) (?:see|find|view|open) (?:it|that|this|the (?:draft|plan|itinerary))[.!?]*$/i
  return asksToFindDraft.test(text) || (destination.test(text) && (asksStatus.test(text) || asksToSave.test(text)))
}

export function planningInformationQuestion(text) {
  // Keep suggestions like “Can we fit in a food market?” available as replies.
  return /^(?:what|where|when|why|who|which|how (?:much|many|long|far|do|does|can|should|is|are)|is|are|was|were|has|have|did|does|do|could you (?:tell|explain|check)|can (?:you|we|i) (?:see|check|tell|find|view|open|explain))\b/i.test(text) &&
    !/^(?:what (?:about|if)|how about)\b/i.test(text)
}

/** Clean, bounded idea text (no control characters). */
export function ideaText(text) {
  const clean = String(text ?? '')
    .replace(/^answer\s+/i, '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return clean ? [...clean].slice(0, MAX_IDEA_CHARS).join('') : null
}

/** The brief Claude drafts from: the original request plus every idea, attributed by first name. */
export function planningBrief(session) {
  const ideas = session.ideas.map((idea) => `- ${firstName(idea.name)}: ${idea.text}`)
  return [session.original, ...(ideas.length ? ['Ideas from the group:', ...ideas] : [])].join('\n').slice(0, 1700)
}

const firstName = (name) => {
  const full = typeof name === 'string' ? name.trim() : ''
  // Placeholder names ("Member 0101", "Trip member") and phone-like names aren't real first names.
  if (!full || /\d/.test(full) || /\bmember\b|^traveler$|^guest$/i.test(full)) return 'Someone'
  return full.split(/\s+/)[0]
}

/** Inside a transaction: open (or replace) the chat's session. */
export function startPlanning(doc, { chatId, startedBy, original, messageId }, now = Date.now()) {
  doc.getMap(PLANNING_MAP).set(chatId, {
    chatId,
    startedBy,
    startedWith: messageId,
    original: String(original ?? '').slice(0, 600),
    ideas: [],
    askIds: [messageId],
    expiresAt: now + PLANNING_TTL,
  })
}

/** Inside a transaction: record an idea and remember this message's Wanda reply as part of the session. */
export function addPlanningIdea(doc, { chatId, senderId, name, text, details, messageId }, now = Date.now()) {
  const session = planningSession(doc, chatId, now)
  if (!session) return null
  const next = {
    ...session,
    startedWith: session.startedWith ?? session.askIds[0],
    ...(details ? {
      original: (details.destination + ' for ' + details.days + ' days\n' + session.original).slice(0, 600),
    } : text ? { ideas: [...session.ideas, { senderId, name, text }].slice(-MAX_IDEAS) } : {}),
    askIds: [...session.askIds, messageId].slice(-MAX_ASK_IDS),
    expiresAt: now + PLANNING_TTL,
  }
  doc.getMap(PLANNING_MAP).set(chatId, next)
  return next
}

/** Inside a transaction: remember Wanda's draft reply as part of the session, so replies to it add ideas. */
export function addPlanningMessage(doc, chatId, messageId, now = Date.now()) {
  const session = planningSession(doc, chatId, now)
  if (!session || session.askIds.includes(messageId)) return
  doc.getMap(PLANNING_MAP).set(chatId, {
    ...session,
    startedWith: session.startedWith ?? session.askIds[0],
    drafted: true,
    askIds: [...session.askIds, messageId].slice(-MAX_ASK_IDS),
    expiresAt: now + PLANNING_TTL,
  })
}
