// Observed native mention text is "Wanda …"; literal typed commands use "@Wanda …".
// Exact commands keep the leading address; conversational requests can also tag her later.
export function wandaCommandText(text) {
  return typeof text === 'string' ? (/^\s*@?wanda(?:[ \t]*,[ \t]*|\s+)(.*)$/is.exec(text)?.[1] ?? null) : null
}

const literalMention = /(?<![\p{L}\p{N}_@./%=-])@wanda(?![\p{L}\p{N}_@]|[.-][\p{L}\p{N}])/iu
const addressableText = (text) =>
  text.replace(/^\s*>.*$/gm, ' ').replace(/```[\s\S]*?```|`[^`]*`|https?:\/\/\S+|“[^”]*”|"[^"]*"/gi, ' ')

export function hasLiteralWandaAddress(text) {
  return typeof text === 'string' && literalMention.test(addressableText(text))
}

export function wandaConversationText(text) {
  return (wandaCommandText(text) ?? text).replace(literalMention, ' ').trim()
}

export const WANDA_HELP_NUDGE = 'I didn’t catch that. Try @Wanda help for examples.'
export const WANDA_TRIP_ONLY = 'I can help with your trip. Want itinerary ideas, a poll, or help with the board?'
