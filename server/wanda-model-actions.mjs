import { canvasHelpReply } from './wanda-canvas-help.mjs'
import { wandaConversationText } from './wanda-command.mjs'
import { linkMessage } from './link-message.mjs'
import { parseWandaList, listKey } from './zerosettle-lists.mjs'
import { parseWandaPlace } from './zerosettle-places.mjs'
import { parseWandaPoll } from './zerosettle-polls.mjs'
import { tripMoney } from './zerosettle-budget.mjs'
import { CURRENCY_PRECISION } from '../src/collab/pilot-budget.mjs'
import { modelText } from './wanda-claude.mjs'
import { FEATURE_OFF, OVERLOADED, RESTING, TRY_THIS } from './wanda-voice.mjs'
import { expenseSubject } from './wanda-replies.mjs'
import { buildItinerary, itineraryRequest, planningDetails, planningQuestion } from './wanda-itinerary.mjs'
import { gatherQuestion, ideaAck, ideaText, memberName, planningSession } from './wanda-planning.mjs'

const moneyKinds = ['expense', 'personal_budget', 'group_target', 'hypothetical', 'correct']
const budgetKinds = [
  ...moneyKinds,
  'spending',
  'budget_summary',
  'group_summary',
  'target_summary',
  'budget_clear',
]
const listActions = { list_create: 'list', list_add: 'add', list_done: 'done', list_undo: 'undo' }
const currencies = new RegExp('\\b(' + Object.keys(CURRENCY_PRECISION).join('|') + ')\\b', 'gi')
const singleLine = (s) =>
  typeof s === 'string' && !!s.trim() && !s.includes('|') && [...s].every((c) => c.charCodeAt(0) >= 32)
const reply = (text, prompt) => ({ feature: 'clarify', parsed: { reply: text, prompt } })
const tryCommand = (command) => reply(TRY_THIS + command)
function clarify(reason, title, original, draft) {
  const subject = expenseSubject(title, original)
  const outingType = typeof title === 'string' && / (game|match|show|concert)$/i.exec(title)
  const outing = outingType ? expenseSubject(title.slice(0, outingType.index), original) : subject
  const prices = [...new Set(original.match(/[$€£¥]\s*\d+(?:\.\d+)?\b/g) ?? [])]
  const price = prices.length === 1 ? prices[0] : 'that'
  return {
    amount: /\d[.,]{2,}\d/.test(original)
      ? 'What was the exact amount?'
      : ['personal_budget', 'group_target'].includes(draft)
        ? 'What amount should I use for the budget?'
        : subject ? `How much did ${subject} cost?` : 'How much did it cost?',
    currency: 'Which currency was that? A code like USD works.',
    kind: `Is ${price} your own budget, the group budget, or an expense?`,
    reference: 'Which expense or budget should I update?',
    split: subject ? `Who should share ${subject}?` : 'Who should share the cost?',
    trip_idea:
      outing
        ? `Are you thinking of adding ${outingType ? 'a ' + outing + ' ' + outingType[1] : outing} to the trip?`
        : 'Sounds fun! Want to add that to the trip?',
    multiple: 'I can do one change at a time. Which should I do first?',
    details: 'What details should I use for the trip?',
    itinerary_destination: 'Where are you headed? Just reply with the city or area.',
    itinerary_days: 'I plan up to three days at a time. Which days should we start with?',
    itinerary_preference: 'What’s the group into? Food, museums, outdoors, something else?',
  }[reason]
}
function mentionsRequestedPlace(text, title) {
  const words = (value) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const requested = words(title)
  return !!requested && (' ' + words(text) + ' ').includes(' ' + requested + ' ')
}

const noQuotes = (text) => text.replace(/^\s*>.*$/gm, '').replace(/“[^”]*”|"[^"]*"/g, '')
const hypothetical = (text) =>
  /\b(?:what if|hypothetically|if (?:i|we|you) (?:paid|pay|spent|spend|covered|cover|put)|what would (?:that|it) be)\b/i.test(
    text,
  )
const writes = new Set([
  'expense',
  'correct',
  'personal_budget',
  'budget_clear',
  'group_target',
  'poll',
  'list_create',
  'list_add',
  'list_done',
  'list_undo',
  'list_rename',
  'poll_rename',
  'place',
  'link',
])
export const modelWrites = (kind) => writes.has(kind)

export function capabilities(config) {
  return [
    'board',
    'link',
    'itinerary',
    'app_help',
    ...(config.polls ? ['poll'] : []),
    ...(config.lists ? ['checklist'] : []),
    ...(config.places ? ['place'] : []),
    ...(config.budgets ? ['expense', 'budget', 'spending', 'hypothetical'] : []),
  ]
}

// Outages and limits get an honest "busy" reply; everything else asks for what's actually missing.
const BOTH = 'Happy to do both! Send the board update as its own message and I’ll handle it right after.'
const BUSY = new Set(['timeout', 'provider_error', 'rate_limited', 'network'])
const TRIP_RESTING = 'You all have kept me busy today! I’m taking a breather on this trip until tomorrow. Exact commands still work, so send @Wanda help to see them.'

export function modelFailure(context, pending, config, failure = {}) {
  const { planning, category, capScope, rejected, original, itineraryContext } = failure
  const text = wandaConversationText(context.text)
  if (category === 'shutdown') return null
  if (category === 'daily_cap_or_quota_unavailable') return reply(capScope === 'trip' ? TRIP_RESTING : RESTING)
  if (BUSY.has(category)) return reply(OVERLOADED)
  if (planning) {
    // The model's answer was unusable even after one repair: ask for the single most useful detail.
    const details = planningDetails(original ?? text, rejected, itineraryContext)
    const { reason, question } = planningQuestion(details)
    return reply(question, { type: 'model', reason, draft: 'itinerary', original: original ?? modelText(text) })
  }
  // Failure help is intentionally narrower than the set of messages sent to the model.
  if (
    config.budgets &&
    (pending?.prompt.draft === 'expense' ||
      /\b(?:expense|log (?:a |my )?(?:purchase|expense)|i (?:paid|spent|covered|fronted|payed)\b)/i.test(
        text,
      ))
  )
    return tryCommand('@Wanda expense USD 85.43 | Dinner')
  if (config.budgets && /\bbudget\b/i.test(text))
    return tryCommand('@Wanda budget USD 600 per person')
  if (config.polls && /\b(?:poll|vote (?:on|between))\b/i.test(text))
    return tryCommand('@Wanda poll Where? | Market | Museum')
  if (config.lists && /\b(?:packing list|checklist)\b/i.test(text))
    return tryCommand('@Wanda list Packing | Sunscreen')
  if (config.places && /\b(?:save a place|save this place|add a place)\b/i.test(text))
    return reply('Send @Wanda place followed by the place name and city, and I’ll look it up.')
  if (/\b(?:board|trip|canvas) link\b/i.test(text))
    return tryCommand('@Wanda board')
  return null
}

function moneyEvidence(doc, decision, text, pending, previousCurrency) {
  const original = pending?.prompt.original ?? ''
  const sources = [noQuotes(text), noQuotes(original)]
  const amounts = sources.flatMap((source) =>
    (source.match(/[+-]?\d[\d.,]*/g) ?? []).map((token) => token.replace(/[.,]$/, '')),
  )
  const amount = decision.amount
  if (!/^(?:0|[1-9]\d{0,8})(?:\.\d+)?$/.test(amount ?? '') || !amounts.includes(amount))
    return { reason: 'amount' }
  const explicit = (source) => [
    ...(source.match(currencies) ?? []).map((code) => code.toUpperCase()),
    ...(source.includes('€') ? ['EUR'] : []),
    ...(source.includes('£') ? ['GBP'] : []),
  ]
  // An answer to a currency question supersedes the ambiguous currency in the original.
  const codes = [
    ...new Set(
      pending?.prompt.reason === 'currency' && explicit(sources[0]).length
        ? explicit(sources[0])
        : sources.flatMap(explicit),
    ),
  ]
  const selected = codes[0] ?? previousCurrency
  let symbol = sources.some((s) => s.includes('$')) ? '$' : undefined
  if (pending?.prompt.reason === 'currency' && codes.length === 1) symbol = undefined
  if (codes.length > 1 || (sources.some((s) => s.includes('¥')) && !['JPY', 'CNY'].includes(selected)))
    return { reason: 'currency' }
  if (hypothetical(sources.join(' ')) && decision.kind === 'expense') return { reason: 'kind' }
  const value = tripMoney(doc, { amount, currency: selected, symbol })
  if (value.error) return { reason: value.error === 'currency' ? 'currency' : 'amount' }
  return { amount, ...value, symbol }
}

// A clarifying question Claude wrote in Wanda's voice, used when it's safe to show as-is.
const friendlyQuestion = (q) =>
  typeof q === 'string' && singleLine(q) && [...q].length <= 220 && /\?\s*$/.test(q) &&
  !/https?:|www\.|@\w|\d{4,}|\b(?:invalid|you must|wrong)\b/i.test(q) && !/\p{Extended_Pictographic}/u.test(q)

export function decisionRoute({ decision, context, doc, config, language, pending, reference, planning, itineraryContext }) {
  const { kind, reason, title, newTitle, items = [], split } = decision
  const text = (pending?.answer ?? wandaConversationText(context.text)).trim()
  if (kind === 'app_help') {
    const guidance = canvasHelpReply(decision.topic)
    return guidance ? reply(guidance) : null
  }
  const original = modelText([pending?.prompt.original, text].filter(Boolean).join('\n'))
  // Prefer Claude's own question (friendlier, specific) for clarifications; fall back to our templates.
  const ask = (reason, draft) =>
    reply(
      kind === 'clarify' && reason === decision.reason && friendlyQuestion(decision.question)
        ? decision.question.trim()
        : clarify(reason, title, original, draft),
      { type: 'model', reason, original, draft },
    )
  const isPlanningQuestion = /^itinerary_/.test(reason ?? '')
  if (planning) {
    // A fresh planning request asks the group first instead of jumping to suggestions. Replies to an
    // existing plan and answers to a pending question (including "yes, draft it") keep going straight on.
    const sameTrip = (d) =>
      !!itineraryContext && (!d || d.normalize('NFKC').toLowerCase().trim() === String(itineraryContext.destination).normalize('NFKC').toLowerCase().trim())
    const fresh = !pending && !reference?.outcome?.itinerary && !(kind === 'itinerary' && sameTrip(decision.destination))
    if (fresh && (kind === 'itinerary' || (kind === 'clarify' && isPlanningQuestion))) {
      const session = planningSession(doc, context.chatId)
      if (session) {
        const name = memberName(doc, context.senderId)
        const idea = ideaText(text)
        if (idea)
          return {
            feature: 'clarify',
            parsed: {
              reply: ideaAck(name, session.ideas.length + 1, session.drafted),
              planningIdea: { chatId: context.chatId, senderId: context.senderId, name, text: idea },
            },
          }
      }
      return {
        feature: 'clarify',
        parsed: {
          reply: gatherQuestion(planningDetails(original, decision, null)),
          planningStart: { chatId: context.chatId, startedBy: context.senderId, original },
        },
      }
    }
    if (kind === 'itinerary') {
      const proposed = buildItinerary(decision, original, itineraryContext, {
        group: pending?.prompt.reason === 'itinerary_draft',
      })
      if (!proposed.problem) {
        if (config.boardCommand)
          proposed.reply += '\nReply “Add this to Wander” when you’re ready to preview what goes on the board.'
        return { feature: 'clarify', parsed: proposed }
      }
      // Still unusable after the repair retry: ask for what's actually missing.
      const { reason: missing, question } = planningQuestion(planningDetails(original, decision, itineraryContext))
      return reply(question, { type: 'model', reason: missing, original, draft: 'itinerary' })
    }
    if (kind === 'clarify' && isPlanningQuestion) return ask(reason, 'itinerary')
    if (kind === 'unsupported') return reply('I can sketch out an itinerary right here. Bookings are outside what I can do, but I can save links to the board.')
    if (kind === 'none') return null
    if (kind === 'clarify' && reason === 'multiple') return ask(reason)
    if (modelWrites(kind)) return reply(BOTH)
    return reply('I can tweak the plan however you like. What should change?')
  }
  // Safety net, not a gate: a write mixed into a planning-sounding message is never applied silently.
  if (modelWrites(kind) && itineraryRequest(text)) return reply(BOTH)
  const feature = budgetKinds.includes(kind)
    ? 'budgets'
    : kind.startsWith('list_')
      ? 'lists'
      : kind === 'poll' || kind === 'poll_rename'
        ? 'polls'
        : kind === 'place' || kind === 'places'
          ? 'places'
          : null
  if (feature && !config[feature])
    return reply(FEATURE_OFF)
  if (kind === 'none') return null
  if (kind === 'clarify') return ask(reason, decision.draft ?? pending?.prompt.draft)
  if (kind === 'unsupported') {
    return /\btickets?\b/i.test(text)
      ? reply('I can’t buy tickets, but send me the link and I’ll save it to the board.')
      : reply('I can help with that in Wander. What are you trying to change or find?')
  }
  if (
    modelWrites(kind) &&
    /\b(?:and(?: also)?|then|also)\s+(?:log|record|add|set|clear|remove|create|start|rename|save|vote)\b/i.test(
      noQuotes(text),
    )
  )
    return ask('multiple')
  // A clarification cannot be used to turn a different request into a write.
  const draft = pending?.prompt.draft
  if (
    draft &&
    kind !== draft &&
    (moneyKinds.includes(kind) || feature === 'lists' || feature === 'polls' || kind === 'place')
  )
    return ask('details', draft)
  if (kind === 'board') return { feature: 'board' }
  if (kind === 'link') return linkMessage(context.text).urls.length ? { feature: 'link' } : ask('details')
  if (kind === 'place' || kind === 'places') {
    const url = linkMessage(context.text).urls[0]
    const target = url ?? title
    if (kind === 'place' && (!singleLine(target) || (!url && !mentionsRequestedPlace(text, title))))
      return reply('Which place should I look up? Send @Wanda place followed by its name and city.')
    return {
      feature: 'place',
      parsed: parseWandaPlace(kind === 'places' ? '@Wanda places' : '@Wanda place ' + target),
    }
  }
  if (kind === 'poll') {
    if (![decision.question, ...items].every(singleLine)) return ask('details')
    // A stated deadline arrives as a trailing "reply by …" item, which parseWandaPoll splits off.
    const poll = parseWandaPoll('@Wanda poll ' + [decision.question, ...items].join(' | '))
    return { feature: 'poll', parsed: poll }
  }
  if (kind === 'list_rename' || kind === 'poll_rename') {
    if (![title, newTitle].every(singleLine)) return ask('details')
    return language.resolve(
      doc,
      { kind: 'rename', widgetType: kind === 'list_rename' ? 'checklist' : 'vote', title, newTitle },
      context,
    )
  }
  if (Object.hasOwn(listActions, kind)) {
    if (![title, ...items].every(singleLine)) return ask('details')
    const command = listActions[kind]
    const parsed = parseWandaList(
      '@Wanda ' + (command === 'add' ? 'add to' : command) + ' ' + [title, ...items].join(' | '),
    )
    if (!parsed.valid) return { feature: 'list', parsed }
    return language.resolve(doc, { kind: 'list', ...parsed }, context)
  }
  if (!moneyKinds.includes(kind)) {
    const action = {
      spending: 'spending',
      budget_summary: 'summary',
      group_summary: 'group-summary',
      target_summary: 'target',
      budget_clear: 'clear',
    }[kind]
    return action ? { feature: 'budget', parsed: { action } } : null
  }
  if (kind === 'group_target' && /\b(?:maybe|what if|should we|could we (?:do|aim)|can we do)\b/i.test(text))
    return ask('kind')
  const ownReference = reference?.senderId === context.senderId ? reference?.outcome : null
  const expenses = doc.getMap('expenses')
  let expense = ownReference?.expenseId && expenses.get(ownReference.expenseId)
  if (kind === 'correct' && !expense && pending?.prompt.reason === 'reference') {
    const matches = [...expenses.values()].filter(
      (e) => e.paidBy === context.senderId && listKey(e.title) === listKey(text),
    )
    if (matches.length === 1) expense = matches[0]
  }
  const personal =
    kind === 'correct' &&
    (ownReference?.budgetAction === 'set' ||
      (pending?.prompt.reason === 'reference' && /^(?:my|personal) budget[.!]?$/i.test(text)))
  if (kind === 'correct' && !personal && expense?.paidBy !== context.senderId) return ask('reference', kind)
  const existingCurrency =
    expense?.currency ??
    (expense ? 'USD' : personal ? doc.getMap('budgetPreferences').get(context.senderId)?.currency : undefined)
  const value = moneyEvidence(doc, decision, text, pending, existingCurrency)
  if (value.reason) return ask(value.reason, kind)
  if (kind === 'correct') {
    if (personal) return { feature: 'budget', parsed: { action: 'set', ...value } }
    return { feature: 'budget', parsed: { action: 'correct', expenseId: expense.id, ...value } }
  }
  if (kind === 'group_target' || kind === 'personal_budget')
    return { feature: 'budget', parsed: { action: kind === 'group_target' ? 'set-target' : 'set', ...value } }
  if (kind === 'expense' && !singleLine(title)) return ask('details', kind)
  // Treat a named sharing clause as a requirement even when the model omits the split field.
  const explicitSplit =
    /\b(?:split(?:ting)? (?:it |the (?:ride|cost|bill) )?(?:with|between|among)|(?:are|is) (?:splitting|sharing))\b/i.test(
      original,
    )
  if (
    split?.some(
      (name) =>
        !singleLine(name) ||
        !(
          original.toLowerCase().includes(name.toLowerCase()) ||
          (/^(?:me|myself)$/i.test(name) &&
            /\b(?:i (?:am |will )?(?:split|share)|we (?:are |will )?(?:split|share))\b/i.test(original))
        ),
    )
  )
    return ask('split', kind)
  return language.resolve(
    doc,
    {
      kind: 'budget',
      parsed: {
        action: kind,
        ...value,
        label: title,
        conversational: true,
        model: true,
        split: split ?? (explicitSplit ? [] : undefined),
      },
    },
    context,
  )
}
