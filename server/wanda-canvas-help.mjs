// These answers describe existing controls and never change trip data.
export const canvasHelp = Object.freeze({
  reset: 'There’s no bulk reset in chat. Open Trip Space and use the × on each card you want to remove. Itinerary and Expenses are separate.',
  cards: 'Open Trip Space and choose a card from the toolbar. Click a title or text field to edit it. Use the dotted handle to move the card or the × to remove it.',
  itinerary: 'Open the Itinerary tab to view or edit the plan. Or tell me where you’re going and how many days you have, and we can plan here.',
  expenses: 'Open Expenses to see what’s been spent. To change one of your expenses, open it there. Settle Up shows who owes what.',
  invite: 'Say “Wanda, send the trip link” to get the invite. Friends in this group can open it and verify their own number.',
})

export function canvasHelpReply(context, text) {
  const topic = Object.hasOwn(canvasHelp, context) ? context : null
  if (topic === 'reset' && !resetRequest(text)) return null
  return topic ? canvasHelp[topic] : null
}

// Recognize a clear reset request before checking pending answers or calling the model.
export function resetRequest(text) {
  const request = text.trim().replace(/^(?:(?:can|could|would|will) (?:you|we|i)|how (?:do|can|should) (?:we|i)|please)\s+/i, '')
  return /^(?:remove|delete|clear|wipe|reset)\s+(?:(?:all(?:\s+of)?|the|my|our|every)\s+)*(?:widgets?|cards?|canvas|board|trip space)\b|^(?:start|begin)\s+(?:over|fresh|from scratch)\b/i.test(request)
}
