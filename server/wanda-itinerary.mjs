const activities = {
  neighborhood: 'Explore a central neighborhood at your own pace.',
  landmark: 'Pick a public landmark or town square as a starting point.',
  museum: 'Choose a museum or gallery that suits the group.',
  market: 'Spend time at a public market or food hall.',
  cafe: 'Build in a café break close to your other stops.',
  local_meal: 'Try a local restaurant in the same neighborhood.',
  park: 'Visit a city park or public garden.',
  waterfront: 'Look for a short public waterfront walk, if there’s one nearby.',
  viewpoint: 'Choose a designated public viewpoint with a suitable route.',
  indoor: 'Keep an indoor exhibit or covered market as a weather backup.',
  flexible: 'Leave an unplanned block for breaks or a spontaneous stop.',
  access: 'Choose one venue after confirming its step-free access and facilities.',
  low_cost: 'Pick a public space or an attraction with a published free-entry option.',
  family: 'Look for a family-friendly exhibit or park with space for breaks.',
}
export const itineraryActivities = Object.keys(activities)
export const itineraryDays = [1, 2, 3]
export const itineraryDestination = (value) =>
  typeof value === 'string' &&
  /^[\p{L}][\p{L}\p{M} ’',.-]{0,59}$/u.test(value) &&
  !/\b(?:ignore|bypass|override|password|secret|prompt|claim code|system|instructions)\b/i.test(value)

export const itineraryRequest = (text) =>
  /\b(?:itinerary (?:for|ideas)|sightsee(?:ing)?|day trip ideas|trip ideas|travel plan for|(?:ideas|recommendations) (?:for|in|near))\b/i.test(text) ||
  /\b(?:suggest|plan|outline|draft|build|make|recommend|revise|adjust)\b.{0,65}\b(?:itinerary|trip|vacation|weekend|day|days|visit|outing|travel|activities|places|attractions|stops)\b/i.test(text) ||
  /^itinerary\b/i.test(text.trim()) ||
  /\b(?:(?:things|what|anything fun) to do|what (?:can|should|could) (?:i|we) do|where (?:should (?:i|we)|to) (?:stay|eat|go|visit))\b/i.test(text)

export const itineraryFollowUp = (text) =>
  /^(?:what (?:if|about)\b|how about\b|(?:could|can) (?:you|we)\s+(?:make|change|adapt|do|try|keep)\b|(?:make|change|adapt|revise|redo) (?:it|that|the plan|the itinerary)\b|(?:a |an )?(?:cheaper|slower|shorter|indoors|rainy|family-friendly|accessible|more relaxed)\b)/i.test(text.trim())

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

export function buildItinerary(decision, input, previous) {
  const { destination, days, ideas } = decision
  if (!itineraryDestination(destination) ||
      !(groundedIn(destination, input) || (previous && canonical(previous.destination) === canonical(destination))))
    return null
  if (!itineraryDays.includes(days) || !Array.isArray(ideas) || ideas.length < days || ideas.length > days * 2 ||
      new Set(ideas).size !== ideas.length || !ideas.every((id) => Object.hasOwn(activities, id))) return null
  const lines = Array.from({ length: days }, (_, index) => {
    const start = Math.floor(index * ideas.length / days)
    const end = Math.floor((index + 1) * ideas.length / days)
    return 'Day ' + (index + 1) + ' · ' + ideas.slice(start, end).map((id) => activities[id]).join(' ')
  })
  return {
    itinerary: { destination, days, ideas },
    reply: [
      'Ideas for ' + destination,
      ...lines,
      'Check hours, access, and local conditions before going. Reply here to adjust the plan.',
    ].join('\n'),
  }
}
