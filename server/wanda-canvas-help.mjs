// These answers describe existing controls and never change trip data.
export const canvasHelp = Object.freeze({
  reset: 'Ask me to remove a card by title, or to remove all the cards. I’ll show what would be removed and ask you to confirm.',
  cards: 'Open Trip Space and choose a card from the toolbar. Click a title or text field to edit it. Use the dotted handle to move the card or the × to remove it.',
  itinerary: 'Open the Itinerary tab to view or edit the plan. Or tell me where you’re going and how many days you have, and we can plan here.',
  expenses: 'Open Expenses to see what’s been spent. To change one of your expenses, open it there. Settle Up shows who owes what.',
  invite: 'Say “Wanda, send the trip link” to get the invite. Friends in this group can open it and verify their own number.',
})

export function canvasHelpReply(context) {
  const topic = Object.hasOwn(canvasHelp, context) ? context : null
  return topic ? canvasHelp[topic] : null
}
