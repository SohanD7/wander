// These answers describe existing controls and never change trip data.
export const canvasHelp = Object.freeze({
  reset: 'Tell me which card to remove by its title, or say “remove all the cards”. I’ll show you what would go and check with you first.',
  cards: 'Open Trip Space and pick a card from the toolbar. Click any title or text to edit it, drag the dotted handle to move it, or tap × to remove it.',
  itinerary: 'The Itinerary tab has the plan. Or tell me where you’re going and for how many days, and we can sketch it out right here.',
  expenses: 'Expenses shows what’s been spent, and you can open any of yours there to change it. Settle Up shows exactly who owes what.',
  invite: 'Say “Wanda, send the trip link” and I’ll share the invite. Friends in this group can open it and verify their own number. Anyone else can join as a view-only guest.',
})

export function canvasHelpReply(context) {
  const topic = Object.hasOwn(canvasHelp, context) ? context : null
  return topic ? canvasHelp[topic] : null
}
