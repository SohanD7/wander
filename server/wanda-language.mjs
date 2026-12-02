import { hasLiteralWandaAddress, wandaCommandText } from './wanda-command.mjs'
import { listKey, parseWandaList } from './zerosettle-lists.mjs'
import { parseWandaPoll } from './zerosettle-polls.mjs'
import { expenseNames, interpretMoney } from './wanda-money-language.mjs'

/**
 * @typedef {{type:'poll-choices', question:string} |
 *   {type:'list-items', action:'list'|'add', title:string} |
 *   {type:'list-target'|'list-name', items:string[]}} DetailPrompt
 * @typedef {{kind:'board'} | {kind:'help', topic:string} |
 *   {kind:'poll', question:string, options:string[]} |
 *   {kind:'budget', parsed:ReturnType<typeof interpretMoney>} |
 *   {kind:'list', action:'list'|'add'|'done', title?:string, items:string[]} |
 *   {kind:'rename', widgetType:'checklist'|'vote', title:string, newTitle:string} |
 *   {kind:'ask', prompt:DetailPrompt}} Intent
 */

const defaultQuestion = 'What should we do?'
const topicNames = {
  trip: 'trip',
  board: 'trip',
  itinerary: 'trip',
  polls: 'polls',
  votes: 'polls',
  lists: 'lists',
  links: 'places',
  places: 'places',
  budget: 'budget',
  expenses: 'budget',
}

export function wandaHelpReply(topic, config, doc) {
  const destination = doc?.getMap('widgets').get(doc.getMap('meta').get('destinationPollId'))
  const option = destination?.type === 'vote' && destination.options.find((entry) => entry.text?.trim())?.text
  const placeId = doc?.getMap('savedPlaces').keys().next().value
  const sections = [
    {
      topic: 'trip',
      title: 'Trip & board',
      overview: (config.claudeEnabled ? 'Start a trip, open its board, or get itinerary ideas.' : 'Start a trip or open its board.') + ' @Wanda help trip',
      lines: [
        'Start a trip in a new group',
        '@Wanda start a trip Weekend plans',
        'Get the board link',
        '@Wanda board',
        ...(config.boardCommand ? [
          'Remove cards from Trip Space. I’ll ask you to confirm first.',
          '@Wanda remove all the widgets',
        ] : []),
        ...(config.claudeEnabled ? ['Plan together: I’ll ask a few questions, everyone adds ideas, then I draft it', '@Wanda help us plan two days in Monterey'] : []),
        ...(config.claudeEnabled && config.boardCommand ? ['Reply “Add this to Wander” to a draft, or paste a plan to preview it', '@Wanda import itinerary'] : []),
      ],
    },
    {
      topic: 'polls',
      title: 'Polls & votes',
      overview:
        (config.polls ? 'Create or rename polls and vote in Messages.' : 'Vote on the trip destination.') +
        ' @Wanda help polls',
      lines: [
        ...(config.polls
          ? [
              'Create a poll. Tap a choice in Messages to vote or change your vote.',
              '@Wanda poll Where should we stop? | Cafe | Park',
              'Rename the canvas poll',
              '@Wanda rename poll "Where should we stop?" to "Afternoon stop?"',
            ]
          : []),
        ...(option ? ['Vote in the trip’s destination poll', 'I vote for ' + option] : []),
      ],
    },
    {
      topic: 'lists',
      title: 'Lists',
      overview: 'Create, update, check off, and rename checklists. @Wanda help lists',
      lines: config.lists
        ? [
            'Create',
            '@Wanda list Essentials | Headlamp | Rain jacket',
            'Add',
            '@Wanda add to Essentials | Water',
            'Check off',
            '@Wanda done Essentials | Headlamp',
            'Undo a checkmark',
            '@Wanda undo Essentials | Headlamp',
            'Rename',
            '@Wanda rename list Essentials to Day bag',
          ]
        : [],
    },
    {
      topic: 'places',
      title: 'Links & places',
      overview:
        (config.places ? 'Save links or add, view, and remove map places.' : 'Save shared links.') +
        ' @Wanda help places',
      lines: [
        config.acknowledgments
          ? 'Share a link with an optional comment. I’ll save it and confirm.'
          : 'Share a link with an optional comment and I’ll save it to the board.',
        'https://example.com',
        ...(config.places
          ? [
              ...(config.geocoderEnabled
                ? ['Find a place by name', '@Wanda place Pike Place Market, Seattle']
                : []),
              'Save a map link',
              '@Wanda place https://www.google.com/maps/search/?api=1&query=47.609,-122.342',
              'You can also send @Wanda place and reply directly with the map URL.',
              'Reply to my result with its number, or use this while you have one active lookup.',
              '@Wanda choose 1',
              'View saved places',
              '@Wanda places',
              'Remove a place by its saved name',
              '@Wanda remove place Pike Place Market',
              ...(placeId
                ? [
                    'Pin a saved place by ID and coordinates',
                    '@Wanda locate place <saved-place-id> | <latitude>,<longitude>',
                  ]
                : []),
            ]
          : []),
      ],
    },
    {
      topic: 'budget',
      title: 'Budget & expenses',
      overview: 'Set planned budgets and record purchases. @Wanda help budget',
      lines: config.budgets
        ? [
            '',
            'My budget',
            ...(config.naturalLanguage
              ? ['Wanda, my budget is $600', 'Wanda, I can spend about $600 on this trip']
              : []),
            'Send a new amount to update your personal plan.',
            '@Wanda budget USD 600 per person',
            '@Wanda budget summary',
            '@Wanda budget clear',
            '',
            'Group budget',
            ...(config.naturalLanguage
              ? ['Wanda, what’s everyone’s budget?', 'See responses and personal ranges by currency.']
              : []),
            'Set or view a separate whole-trip target.',
            '@Wanda budget target USD 500',
            '@Wanda budget target',
            '',
            'Expenses',
            ...(config.claudeEnabled
              ? ['Wanda, dinner came to USD $85.43 and it went on my card.', 'Wanda, how much have we spent?']
              : []),
            ...(config.naturalLanguage
              ? [
                  'Wanda, I paid USD $85.43 for dinner',
                  'Wanda, I covered $85.43 for dinner. Split it between me, Alex, and Maya.',
                  'Use your trip’s display names. The people you name share the cost equally.',
                ]
              : []),
            'If you leave out names, everyone in the trip shares equally.',
            'Exact shortcut',
            '@Wanda expense USD 84.50 | Dinner',
          ]
        : [],
    },
  ]
  if (topic === 'general') {
    return [
      'Here’s what I can help with:',
      ...sections.filter(({ lines }) => lines.length).map(({ title, overview }) => title + '\n' + overview),
    ].join('\n\n')
  }
  const section = sections.find((entry) => entry.topic === topic)
  return section?.lines.length
    ? [section.title, ...section.lines].join('\n')
    : 'That one isn’t switched on in this chat yet.'
}

const clean = (text) =>
  text
    .trim()
    .replace(/[.?!]+$/, '')
    .trim()
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1)
const safe = (text) =>
  Boolean(text) && !/[\r\n|]/u.test(text) && [...text].every((char) => char.charCodeAt(0) >= 32)
export function wandaHelpIntent(text) {
  const addressed = wandaCommandText(text)
  const help = addressed && /^(?:help(?: ([a-z]+))?|what can you do)$/i.exec(clean(addressed))
  if (help && (!help[1] || Object.hasOwn(topicNames, help[1].toLowerCase())))
    return { kind: 'help', topic: help[1] ? topicNames[help[1].toLowerCase()] : 'general' }
  return null
}
const labels = (text, conjunction) =>
  clean(text)
    .split(conjunction === 'or' ? /\s*,\s*(?:or\s+)?|\s+or\s+/i : /\s*,\s*(?:and\s+)?|\s+and\s+/i)
    .map(clean)

function poll(question, options) {
  if (!safe(question) || !options.every(safe)) return null
  const parsed = parseWandaPoll('@Wanda poll ' + [question, ...options].join(' | '))
  return parsed.valid ? { kind: 'poll', question: parsed.question, options: parsed.options } : null
}

export function pollChoices(question, text) {
  const input = text.replace(/^(?:the )?(?:options|choices)\s*:\s*/i, '')
  if (/^(?:i (?:don['’]t know|think)|not sure|maybe|no idea)\b/i.test(input)) return null
  const options = labels(input, 'or').map((option) => sentence(option.replace(/^going to (?:the )?/i, '')))
  return poll(question, options)
}

function list(action, title, items) {
  if (![title ?? 'Checklist', ...items].every(safe)) return null
  const prefix = action === 'add' ? 'add to' : action
  const parsed = parseWandaList('@Wanda ' + prefix + ' ' + [title ?? 'Checklist', ...items].join(' | '))
  return parsed.valid ? { kind: 'list', action, title, items: parsed.items } : null
}

/** Recognize only an addressed request with a supported sentence structure. @returns {Intent | null} */
export function interpretWanda(text) {
  const addressed = wandaCommandText(text)
  if (!addressed || addressed.length > 4000 || addressed.includes('|')) return null
  const request = addressed.trim().replace(/^(?:(?:can|could|would) (?:you|we)\s+)?(?:please\s+)?/i, '')
  const money = interpretMoney(
    request.replace(/([.!?])?[ \t]*(?:\r\n?|\n)[ \t]*/g, (_, punctuation) => (punctuation ?? '.') + ' '),
  )
  if (money) return { kind: 'budget', parsed: money }
  if (/[\r\n]/u.test(addressed)) return null
  const help = /^(?:help(?: ([a-z]+))?|what can you do)$/i.exec(clean(request))
  if (help && (!help[1] || Object.hasOwn(topicNames, help[1].toLowerCase())))
    return { kind: 'help', topic: help[1] ? topicNames[help[1].toLowerCase()] : 'general' }
  if (/^vote$/i.test(clean(request))) {
    return { kind: 'ask', prompt: { type: 'poll-choices', question: defaultQuestion } }
  }

  if (
    /^(?:send|share|resend|show)(?: (?:me|us))? (?:the |our )?(?:trip|board|canvas)(?: invite)? link(?: again)?[.!?]*$/i.test(
      request,
    ) ||
    /^(?:what(?:['’]s| is)|where(?:['’]s| is)) (?:the |our )?(?:trip|board|canvas) link[.!?]*$/i.test(request)
  )
    return { kind: 'board' }

  const vote =
    /^(?:(?:let(?:['’]?s| us)\s+)?vote on|choose between|(?:make|create|start|set up) (?:a )?poll)(?=$|[\s:?!.])\s*:?[ \t]*(?:(?:about|for|on|with)\s+)?(.*)$/i.exec(
      request,
    )
  if (vote) {
    const input = vote[1].trim()
    const explicit = /^(.+?\?)(?:\s+|:\s*)(.+)$/u.exec(input)
    const questionOnly =
      /^(?:what|where|when|which|who|how|should|do|does|is|are|will|would|can)\b.+\?$/i.test(input) &&
      !/\s+or\s+|,/i.test(input)
    const question = explicit?.[1] ?? (questionOnly ? input : defaultQuestion)
    const choices =
      explicit?.[2] ?? (questionOnly ? '' : input.replace(/^(?:an?|the|our)\s+activity\s*[:,]\s*/i, ''))
    return (
      pollChoices(question, choices) ?? {
        kind: 'ask',
        prompt: {
          type: 'poll-choices',
          question: safe(question) && [...question].length <= 300 ? question : defaultQuestion,
        },
      }
    )
  }

  const rename = /^rename (?:the )?(list|checklist|poll|vote) ("[^"]+"|“[^”]+”|.+?) to (.+)$/i.exec(request)
  const renameByName = /^rename (?:the )?(.+?) (list|checklist|poll|vote) to (.+)$/i.exec(request)
  if (rename || renameByName) {
    const type = (rename?.[1] ?? renameByName[2]).toLowerCase()
    const widgetType = type === 'list' || type === 'checklist' ? 'checklist' : 'vote'
    const unquote = (value) =>
      value.trim().replace(/^(?:"([^"]+)"|“([^”]+)”)$/u, (_, straight, curly) => straight ?? curly)
    const title = unquote(rename?.[2] ?? renameByName[1]).trim()
    const newTitle = unquote((rename ?? renameByName)[3]).trim()
    if (
      [title, newTitle].every(safe) &&
      [...title].length <= 300 &&
      [...newTitle].length <= (widgetType === 'checklist' ? 80 : 200)
    )
      return { kind: 'rename', widgetType, title, newTitle }
    return null
  }

  const unnamedList =
    /^(?:make|create|start|set up) (?:a |an |the |our )?(?:checklist|list) (?:with|for|including) (.+)$/i.exec(
      clean(request),
    )
  if (unnamedList) {
    const candidate = list('list', undefined, labels(unnamedList[1], 'and'))
    if (candidate) return { kind: 'ask', prompt: { type: 'list-name', items: candidate.items } }
  }
  const create =
    /^(?:make|create|start|set up) (?:a |an |the |our )?(.+?) (?:checklist|list) (?:with|for|including) (.+)$/i.exec(
      clean(request),
    )
  if (create) return list('list', sentence(clean(create[1])), labels(create[2], 'and'))
  const mentionsList = /(?:checklist|list)$/i.test(clean(request))
  const literal = hasLiteralWandaAddress(text)
  const add = /^add (.+?) to (?:the |our |my )?(.+?)(?: checklist| list)?$/i.exec(clean(request))
  if (add && (literal || mentionsList)) return list('add', clean(add[2]), labels(add[1], 'and'))
  const namedList =
    /^(?:make|create|start|set up) (?:a |an |the |our )?(.+?) (?:checklist|list)(?: with)?$/i.exec(
      clean(request),
    )
  const addTo = /^add to (?:the |our |my )?(.+?)(?: checklist| list)?$/i.exec(clean(request))
  const missingItems = namedList ?? addTo
  if (missingItems) {
    const title = namedList ? sentence(clean(missingItems[1])) : clean(missingItems[1])
    const action = namedList ? 'list' : 'add'
    if (!/^(?:a|an|the|our)$/i.test(title) && list(action, title, ['item']))
      return { kind: 'ask', prompt: { type: 'list-items', action, title } }
  }
  // A bare Wanda prefix followed by "add" is also used in ordinary chatter.
  const missingList = (literal || request !== addressed.trim()) && /^add (.+?)(?: to)?$/i.exec(clean(request))
  if (missingList && !/\s+to\s+|^to(?:\s|$)/i.test(missingList[1])) {
    const candidate = list('add', undefined, labels(missingList[1], 'and'))
    if (candidate) return { kind: 'ask', prompt: { type: 'list-target', items: candidate.items } }
  }

  const done =
    /^(?:check off|tick off|mark) (.+?)(?: as (?:done|complete))? (?:on|in|from) (?:the |our |my )?(.+?)(?: checklist| list)?$/i.exec(
      clean(request),
    )
  if (done && (literal || mentionsList)) return list('done', clean(done[2]), [clean(done[1])])
  const itemOnly = /^(?:mark (.+?) as (?:done|complete)|(?:check off|tick off) (.+))$/i.exec(clean(request))
  if (itemOnly) return list('done', undefined, [clean(itemOnly[1] ?? itemOnly[2])])
  return null
}

export const listMatches = (lists, title) =>
  lists.filter((entry) =>
    [listKey(title), listKey(title + ' list'), listKey(title + ' checklist')].includes(listKey(entry.title)),
  )

/** Pure interpretation of a reply to a particular previously sent prompt. */
export function interpretAnswer(prompt, text) {
  if (typeof text !== 'string' || text.length > 4000) return null
  const answer = clean((wandaCommandText(text) ?? text).trim().replace(/^answer\s+/i, ''))
  switch (prompt.type) {
    case 'poll-choices':
      return pollChoices(prompt.question, answer)
    case 'list-items':
      return list(prompt.action, prompt.title, labels(answer, 'and'))
    case 'list-name':
      return list('list', sentence(answer), prompt.items)
    case 'list-target': {
      const title = answer.replace(/^(?:the |our |my )/i, '').replace(/ (?:checklist|list)$/i, '')
      return list('add', title, prompt.items)
    }

    case 'create-list':
      if (/^(?:yes|yes please|sure|create it)$/i.test(answer)) {
        const { title, items } = prompt.intent
        return list('list', sentence(title), items)
      }
      return /^(?:no|no thanks|cancel)$/i.test(answer) ? { kind: 'cancel' } : null
    case 'select-target': {
      if (/^(?:no|no thanks|cancel)$/i.test(answer)) return { kind: 'cancel' }
      if (prompt.choices.length === 1 && /^(?:yes|yes please|sure)$/i.test(answer))
        return prompt.choices[0].intent
      return /^[1-5]$/.test(answer) ? (prompt.choices[Number(answer) - 1]?.intent ?? null) : null
    }
    case 'expense-split': {
      if (/^(?:no|no thanks|cancel)$/i.test(answer)) return { kind: 'cancel' }
      if (prompt.choices && /^\d+$/u.test(answer)) {
        const choice = prompt.choices[Number(answer) - 1]
        if (!choice) return null
        return splitAnswer(prompt, [{ id: choice.id }])
      }
      const names = expenseNames(answer)
      return names.length && (prompt.index === null || names.length === 1) ? splitAnswer(prompt, names) : null
    }
    case 'choose-list':
    case 'choose-item': {
      if (!/^[1-5]$/.test(answer)) return null
      const choice = prompt.choices[Number(answer) - 1]
      if (!choice) return null
      return {
        ...prompt.intent,
        ...(prompt.type === 'choose-list' ? { listId: choice.id } : { itemId: choice.id }),
      }
    }
  }
  return null
}

function splitAnswer(prompt, names) {
  const parsed = prompt.intent.parsed
  const split =
    prompt.index === null
      ? names
      : parsed.split.map((entry, index) => (index === prompt.index ? names[0] : entry))
  return { kind: 'budget', parsed: { ...parsed, split } }
}

export function clarificationQuestion(prompt) {
  switch (prompt.type) {
    case 'poll-choices':
      return 'Ooh, a vote! What are the options? Reply with two or more, like Hiking or Museum.'
    case 'list-items':
      return `What should I ${prompt.action === 'list' ? 'put on' : 'add to'} ${prompt.title}?`
    case 'list-target':
      return 'Which list should I add that to?'
    case 'list-name':
      return 'What should I call the list?'

    case 'create-list':
      return `Create ${sentence(prompt.intent.title)} with ${prompt.intent.items.join(', ')}? Reply yes or no.`
    case 'select-target': {
      if (prompt.choices.length === 1) return `${prompt.question} Reply yes or no.`
      return (
        `${prompt.question} Reply with its number.\n` +
        prompt.choices.map((choice, index) => `${index + 1}. ${choice.label}`).join('\n')
      )
    }
    case 'choose-list':
    case 'choose-item': {
      const choices = prompt.choices.map((choice, index) => `${index + 1}. ${choice.label}`).join('\n')
      return `Which ${prompt.type === 'choose-list' ? 'list' : 'item'}? Reply with its number.\n${choices}`
    }
  }
}
