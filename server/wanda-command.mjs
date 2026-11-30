// Observed native mention text is "Wanda …"; literal typed commands use "@Wanda …".
// Exact commands keep the leading address; conversational requests can also tag her later.
const addressText = (text) => text.replace(/[\u200b\u2060\ufeff\ufffc]/gu, '')

export function wandaCommandText(text) {
  if (typeof text !== 'string') return null
  const normalized = addressText(text)
  if (/^\s*wanda\s+(?:says?|said|told|asked|sent|replied)\b/i.test(normalized)) return null
  return /^\s*@?wanda(?:[ \t]*[,:;!?…–—-][ \t]*|\s+)(.*)$/is.exec(normalized)?.[1] ?? null
}

const literalMention = /(?<![\p{L}\p{N}_@./%=-])@wanda(?![\p{L}\p{N}_@]|[.-][\p{L}\p{N}])/iu
const addressableText = (text) =>
  text.replace(/^\s*>.*$/gm, ' ').replace(/```[\s\S]*?```|`[^`]*`|https?:\/\/\S+|“[^”]*”|"[^"]*"/gi, ' ')

export function hasLiteralWandaAddress(text) {
  return typeof text === 'string' && literalMention.test(addressableText(addressText(text)))
}

export function expectsWandaReply(text) {
  return typeof text === 'string' && (hasLiteralWandaAddress(text) || /^\s*wanda[ \t]*[,:]/i.test(addressText(text)))
}

export function wandaConversationText(text) {
  return (wandaCommandText(text) ?? addressText(text)).replace(literalMention, ' ').trim()
}

export const WANDA_HELP_NUDGE = 'I can help with your Wander trip. What are you trying to do? Try @Wanda help for examples.'
export const WANDA_TRIP_ONLY = 'I can help with your trip. Want itinerary ideas, a poll, or help with the board?'
