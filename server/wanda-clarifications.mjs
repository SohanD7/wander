import { planningDetails, planningLocationAnswer, planningQuestion } from './wanda-itinerary.mjs'
import { createGeocoder } from './pilot-geocoder.mjs'
import { previewWidgetRemoval, resolveWidgetRemoval, widgetRemovalAnswer } from './wanda-widget-removal.mjs'
import { createCommandFeature } from './pilot-command-feature.mjs'
import {
  clarificationQuestion,
  interpretAnswer,
  interpretWanda,
  listMatches,
  wandaHelpReply,
  wandaHelpIntent,
} from './wanda-language.mjs'
import { hasLiteralWandaAddress, wandaCommandText, wandaConversationText, WANDA_HELP_NUDGE } from './wanda-command.mjs'
import { linkMessage } from './link-message.mjs'
import { listKey } from './zerosettle-lists.mjs'
import { editCanvas } from './hosted/edits.mjs'
import { checklistItems } from '../src/collab/checklists.mjs'
import { tripMoney } from './zerosettle-budget.mjs'
import { applyImport, draftImportPlan, lookupDraftPins, previewImport } from './wanda-plan-import.mjs'
import {
  addPlanningIdea,
  addPlanningMessage,
  endPlanning,
  planningPreferenceQuestions,
  isPlanningStop,
  ideaAck,
  ideaText,
  isDraftGo,
  memberName,
  planningBrief,
  planningBoardQuestion,
  planningInformationQuestion,
  planningSession,
  planningSessionId,
  startPlanning,
} from './wanda-planning.mjs'

const TTL = 15 * 60 * 1000
const MAX_PENDING = 50
const deliveryMap = 'pilotWandaClarificationDeliveries'
const promptMap = 'pilotWandaClarifications'
const receiptName = 'wanda-clarification'
const clip = (text) => [...text].slice(0, 60).join('')
const personKey = (name) => name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()

function matchesReply(job, target) {
  if (!target || job?.state !== 'sent') return false
  const id = job.providerMessageId == null ? undefined : String(job.providerMessageId)
  const guid = job.providerGuid
  return (
    !!((target.id && target.id === id) || (target.guid && target.guid === guid)) &&
    (!target.id || !id || target.id === id) &&
    (!target.guid || !guid || target.guid === guid)
  )
}

const replyMaps = [
  deliveryMap,
  'pilotBudgetDeliveries',
  'pilotListDeliveries',
  'pilotPollDeliveries',
  'pilotPlaceDeliveries',
  'pilotAcknowledgments',
  'pilotBoardDeliveries',
]

export function createWandaClarifications(options) {
  const { config } = options
  const clock = options.clock ?? Date.now
  if (!config?.naturalLanguage && !config?.boardCommand) return null
  const runningImports = new Set()
  const importAbort = new AbortController()
  const lookup = config.geocoderEnabled
    ? createGeocoder({ config, room: () => feature.room(), persistNow: options.persistNow, fetchImpl: options.geocodeFetch })
    : null
  async function finishImport(room, progressId) {
    const { doc } = room
    const jobs = doc.getMap(deliveryMap)
    const job = jobs.get(progressId)
    if (runningImports.has(progressId) || !job?.importWork || !['sent', 'failed', 'uncertain'].includes(job.state)) return
    runningImports.add(progressId)
    try {
      await applyConfirmedImport(room, progressId, job)
    } finally {
      runningImports.delete(progressId)
    }
  }

  function runImport(room, id) {
    void finishImport(room, id).catch(() => {
      // The confirmed job remains durable and can be resumed.
    })
  }

  async function applyConfirmedImport(room, progressId, job) {
    const { doc } = room
    const jobs = doc.getMap(deliveryMap)
    const { importWork: { draft, requester, name, messageId }, ...delivered } = job
    const permitted = () => !config.authorizedSenderId || config.authorizedSenderId(requester)
    const pins = lookup && permitted() && draft.plan.places.some(({ query }) => query)
      ? await lookupDraftPins(doc, draft.plan, lookup, AbortSignal.any([importAbort.signal, AbortSignal.timeout(4500)]))
      : undefined
    if (importAbort.signal.aborted) return
    const receipts = doc.getMap('pilotMessageReceipts')
    doc.transact(() => {
      const result = permitted()
        ? applyImport(doc, { senderId: requester, name }, draft, pins)
        : { changed: false, reply: 'I couldn’t finish the import because the requester no longer has trip access.' }
      const outcome = result.revised ? { changed: false, reply: result.revised.reply } : result
      if (result.revised?.prompt) {
        doc.getMap(promptMap).set(messageId, { prompt: result.revised.prompt, senderId: requester, expiresAt: clock() + TTL })
        outcome.asked = true
      }
      jobs.set(progressId, delivered)
      receipts.set(messageId, { ...receipts.get(messageId), outcome })
      feature.recordReply(doc, messageId, outcome.reply)
      if (outcome.changed)
        doc.getArray('feed').push([{ id: 'f_' + messageId, by: name, byId: requester, text: outcome.reply, ts: clock() }])
    }, receiptName)
    if (options.persistNow(room)) feature.resume()
  }

  function resume() {
    const room = feature.room()
    if (!feature.usable(room)) return
    for (const [id, job] of room.doc.getMap(deliveryMap))
      if (job.importWork && job.chatId === config.chatId) runImport(room, id)
    feature.resume()
  }

  const feature = createCommandFeature({
    ...options,
    enabled: true,
    mapName: deliveryMap,
    commandName: receiptName,
    afterDelivery: runImport,
    apply(doc, context, { prompt, reply, rename, itinerary, planReview, removal, removalReview, planningStart, planningIdea, planningEnd }) {
      if (removalReview) return resolveWidgetRemoval(doc, context, removalReview)
      // Group planning: open a session, or add someone's idea to it (see wanda-planning.mjs).
      if (planningStart) startPlanning(doc, { ...planningStart, messageId: context.messageId }, clock())
      if (planningIdea) addPlanningIdea(doc, { ...planningIdea, messageId: context.messageId }, clock())
      if (planningEnd) endPlanning(doc, planningEnd)
      if (itinerary && context.chatId) addPlanningMessage(doc, context.chatId, context.messageId, clock())
      if (removal) ({ prompt, reply } = previewWidgetRemoval(doc, removal))
      if (planReview) {
        const progress = '⏳ Importing the itinerary into Wander…'
        feature.recordReply(doc, context.messageId + ':import-progress', progress, {
          importWork: { draft: planReview, requester: context.senderId, name: context.name, messageId: context.messageId },
        })
        return { changed: false, importing: true, deferReply: true, reply: progress }
      }
      if (rename) {
        editCanvas(doc, context.senderId, context.name, {
          action: 'field',
          card: rename.id,
          value: rename.newTitle,
          previous: rename.previous,
        })
        return { changed: true, widgetId: rename.id, reply }
      }
      if (prompt) {
        const pending = doc.getMap(promptMap),
          now = clock()
        for (const [id, entry] of pending) if (entry.expiresAt <= now) pending.delete(id)
        if (pending.size >= MAX_PENDING)
          return { changed: false, reply: 'I’ve got a lot of open questions going right now. Give me a few minutes, then ask again.' }
        pending.set(context.messageId, { prompt, senderId: context.senderId, expiresAt: now + TTL })
      }
      return {
        changed: false,
        ...(prompt ? { asked: true } : {}),
        ...(itinerary ? { itinerary: { ...itinerary, expiresAt: clock() + TTL } } : {}),
        reply: reply ?? clarificationQuestion(prompt),
      }
    },
  })

  function clarify(needs, reply, prompt) {
    return { feature: 'clarify', needs, parsed: { prompt, reply } }
  }

  function resolveRename(doc, widgets, intent) {
    const { widgetType, title, newTitle, widgetId } = intent
    const isList = widgetType === 'checklist'
    const featureName = isList ? 'list' : 'poll'
    const getTitle = (widget) => (isList ? widget.title : widget.question)
    const candidates = widgets.filter((widget) => widget.type === widgetType)
    const matches = isList
      ? listMatches(candidates, title)
      : candidates.filter((widget) => listKey(getTitle(widget)) === listKey(title))
    const widget = widgetId ? matches.find((entry) => entry.id === widgetId) : matches[0]
    if (!widget)
      return clarify(
        featureName,
        widgetId
          ? `That ${featureName} just changed. Send it again with the current name and I’ll take care of it.`
          : `I don’t see a ${featureName} called “${clip(title)}”. What’s it called on the canvas?`,
      )
    if (!widgetId && matches.length > 1) {
      const choices = matches.map((entry) => {
        const description =
          (isList ? 'Checklist' : 'Poll') +
          ' · ' +
          clip(getTitle(entry)) +
          ' · ' +
          clip(
            (isList ? checklistItems(doc, entry) : (entry.options ?? []))
              .slice(0, 2)
              .map((option) => option.text)
              .join(', '),
          )
        return { label: description, intent: { ...intent, widgetId: entry.id } }
      })
      if (
        choices.length > 5 ||
        new Set(choices.map((choice) => listKey(choice.label))).size !== choices.length
      )
        return clarify(featureName, `A few ${featureName}s match that. Give them different names on the canvas and I’ll know which one you mean.`)
      return clarify(featureName, undefined, {
        type: 'select-target',
        question: `Which ${featureName} should I rename?`,
        choices,
      })
    }
    const previous = getTitle(widget)
    if (previous === newTitle)
      return clarify(featureName, `That ${featureName} is already called “${newTitle}”.`)
    if (candidates.some((entry) => entry.id !== widget.id && listKey(getTitle(entry)) === listKey(newTitle)))
      return clarify(
        featureName,
        `There’s already a ${featureName} called “${newTitle}”. Want to pick another name?`,
      )
    return {
      feature: 'clarify',
      needs: featureName,
      parsed: {
        rename: { id: widget.id, previous, newTitle },
        reply: `Renamed the ${isList ? 'list' : 'canvas poll'} to “${newTitle}”.`,
      },
    }
  }

  function completion(doc, intent, named) {
    const {
      title,
      items: [text],
      listId,
      itemId,
    } = intent
    const key = listKey(text)
    const scope = listId ? named.filter((widget) => widget.id === listId) : named
    const candidates = scope.flatMap((widget) =>
      checklistItems(doc, widget).map((item, index) => ({ widget, item, index })),
    )
    const exact = candidates.filter(
      ({ item }) => (!itemId || item.id === itemId) && listKey(item.text) === key,
    )
    if (itemId && !exact.length)
      return clarify('list', 'That item just changed. Send it again with the current name and I’ll take care of it.')
    const prefix = exact.length
      ? []
      : candidates.filter(({ item }) => listKey(item.text).startsWith(key + ' '))
    const matches = exact.length ? exact : prefix
    const execute = ({ widget, item }) => ({
      feature: 'list',
      parsed: {
        action: 'done',
        title: widget.title,
        items: [item.text],
        listId: widget.id,
        itemId: item.id,
        valid: true,
      },
    })
    // Exact, unique labels can be checked off directly. Confirm shorter labels and alternate lists.
    if (exact.length === 1 && (!title || listMatches([exact[0].widget], title).length))
      return execute(exact[0])
    if (!matches.length) return null
    if (matches.length > 5)
      return clarify('list', 'A few items match that. Include the full item and list names and I’ll find the right one.')
    const choices = matches.map(({ widget, item, index }) => ({
      label: `${clip(item.text)} · ${clip(widget.title || 'Untitled list')} · item ${index + 1}`,
      intent: {
        kind: 'list',
        action: 'done',
        title: widget.title,
        items: [item.text],
        listId: widget.id,
        itemId: item.id,
      },
    }))
    if (new Set(choices.map((choice) => listKey(choice.label))).size !== choices.length)
      return clarify('list', 'Those items look the same to me. Give their lists different names on the canvas and I’ll sort it out.')
    const first = matches[0]
    return clarify('list', undefined, {
      type: 'select-target',
      choices,
      question:
        matches.length === 1
          ? `Mark “${clip(first.item.text)}” done in ${clip(first.widget.title || 'the untitled list')}?`
          : 'Which item should I check off?',
    })
  }

  function resolveBudget(doc, intent, context) {
    const { parsed } = intent
    const execute = (fields) => ({ feature: 'budget', parsed: fields })
    if (!['expense', 'hypothetical'].includes(parsed.action) || parsed.split === undefined)
      return execute(parsed)
    const money = tripMoney(doc, parsed)
    if (money.error || !money.minor) return execute(parsed)
    if (parsed.split.length > 30)
      return clarify('budget', 'I can split between up to 30 people here. For more, pick them in Expenses.')

    const draft = { ...intent, parsed: { ...parsed, split: [...parsed.split], currency: money.currency } }
    const ask = (reply, index, choices) =>
      clarify('budget', reply, { type: 'expense-split', intent: draft, index, choices })
    if (!parsed.split.length)
      return ask(`Who should share ${parsed.label || 'this expense'}?`, null)
    const roster = doc.getMap('pilotRoster')
    const members = [...roster.values()]
    const ids = new Set()
    for (const [index, requested] of parsed.split.entries()) {
      if (typeof requested !== 'string') {
        if (!roster.has(requested.id))
          return ask('Looks like that person left the trip. Who should take their share?', index)
        ids.add(requested.id)
        continue
      }
      const key = personKey(requested)
      if (key === 'me' || key === 'myself') {
        if (!roster.has(context.senderId))
          return execute({ error: 'I can’t see you on this trip’s roster yet. Ask someone to check you’re in the group chat, then try again.' })
        draft.parsed.split[index] = { id: context.senderId }
        ids.add(context.senderId)
        continue
      }
      const exact = members.filter(({ name }) => personKey(name) === key)
      if (exact.length === 1) {
        draft.parsed.split[index] = { id: exact[0].id }
        ids.add(exact[0].id)
        continue
      }
      const matches = exact.length
        ? exact
        : members.filter(({ name }) => personKey(name).startsWith(key + ' '))
      const choices = matches.map(({ id, name }) => ({ id, label: clip(name) }))
      if (
        choices.length &&
        choices.length <= 5 &&
        new Set(choices.map(({ label }) => personKey(label))).size === choices.length
      ) {
        const options = choices.map(({ label }, i) => `${i + 1}. ${label}`).join('\n')
        return ask(`Which ${clip(requested)} did you mean? Reply with their name or number.\n${options}`, index, choices)
      }
      if (matches.length)
        return ask(`Which ${clip(requested)} do you mean? Their full name from the board will do it.`, index)
      return ask(`I don’t see ${clip(requested)} on the trip. Who should take that share?`, index)
    }
    return execute({ ...parsed, ...money, splitAmong: [...ids] })
  }

  function resolve(doc, intent, context) {
    if (intent.kind === 'help') return clarify(undefined, wandaHelpReply(intent.topic, config, doc))
    if (intent.kind === 'budget') return resolveBudget(doc, intent, context)
    if (intent.kind === 'ask')
      return clarify(intent.prompt.type === 'poll-choices' ? 'poll' : 'list', undefined, intent.prompt)
    if (intent.kind === 'poll') return { feature: 'poll', parsed: { ...intent, valid: true } }
    if (intent.kind === 'cancel')
      return { feature: 'clarify', parsed: { reply: 'Okay, left the board as it is.' } }
    const widgets = [...doc.getMap('widgets').values()]
    if (intent.kind === 'rename') return resolveRename(doc, widgets, intent)
    if (intent.kind !== 'list') return null
    const { action, title, items, listId, itemId } = intent
    if (action === 'list') return { feature: 'list', parsed: { action, title, items, valid: true } }
    const lists = widgets.filter((w) => w.type === 'checklist')
    const matches = title === undefined ? [] : listMatches(lists, title)
    if (action === 'done') {
      const target = completion(doc, intent, matches.length || listId ? matches : lists)
      if (target) return target
      if (title === undefined)
        return clarify('list', `I don’t see “${clip(items[0])}”. What’s the item’s full name?`)
    }
    const ask = (prompt, reply) => ({ feature: 'clarify', needs: 'list', parsed: { prompt, reply } })
    if (listId && !matches.some((w) => w.id === listId))
      return ask(null, 'That list just changed. Send it again with the current name and I’ll take care of it.')
    if (!matches.length) {
      if (items.join(', ').length > 220)
        return ask(null, 'I don’t see that list yet. Send a shorter request and I’ll create it.')
      return ask({ type: 'create-list', intent })
    }
    if (!listId && matches.length > 1) {
      if (matches.length > 5)
        return ask(null, 'A few lists match that. Could you give them different names on the board?')
      const choices = matches.map((w) => {
        const items = checklistItems(doc, w)
        const preview = items
          .slice(0, 2)
          .map((item) => item.text)
          .join(', ')
        return {
          id: w.id,
          label: clip(w.title) + (items.length ? ` · ${items.length} items: ${clip(preview)}` : ' · empty'),
        }
      })
      if (new Set(choices.map((choice) => listKey(choice.label))).size !== choices.length) {
        return ask(null, 'Those lists look the same to me. Could you give them different names on the board?')
      }
      return ask({ type: 'choose-list', intent, choices })
    }
    const widget = matches.find((w) => w.id === listId) ?? matches[0]
    return {
      feature: 'list',
      parsed: { action, title: widget.title, items, valid: true, listId: widget.id, itemId },
    }
  }

  function route(context, { allowFresh = true, allowAnswer = true, modelEnabled = false } = {}) {
    const room = feature.room()
    if (!feature.usable(room)) return null
    const { doc } = room,
      receipts = doc.getMap('pilotMessageReceipts')
    const previous = receipts.get(context.messageId)
    if (previous?.interpreted || previous?.command === receiptName) {
      return {
        feature:
          { 'wanda-poll': 'poll', 'wanda-list': 'list', 'wanda-budget': 'budget', 'wanda-places': 'place' }[
            previous.command
          ] ?? 'clarify',
      }
    }
    if (previous || !allowAnswer) return null
    const request = wandaHelpIntent(context.text) ?? (allowFresh && interpretWanda(context.text))
    // Help is a separate request even when sent in a reply to an active prompt.
    if (request?.kind === 'help') return resolve(doc, request, context)
    const pending = doc.getMap(promptMap),
      jobs = doc.getMap(deliveryMap)
    const now = clock()
    const address = wandaCommandText(context.text)?.trim()
    const addressed = address || hasLiteralWandaAddress(context.text)
    const importAction = addressed &&
      /^(confirm|cancel) (?:the )?itinerary[.!]?$/i.exec(wandaConversationText(context.text))?.[1]?.toLowerCase()
    const explicit = modelEnabled
      ? /^answer\b/i.test(address ?? '')
      : /^\s*@wanda\s+answer\b/i.test(context.text)
    const removalAnswer = widgetRemovalAnswer(wandaConversationText(context.text))
    // An open group-planning session takes replies from anyone in the chat, not just the requester.
    const session = modelEnabled ? planningSession(doc, context.chatId, now) : null
    const phrasing = wandaConversationText(context.text)
    const inSession = context.replyTo && session?.askIds.some((id) => matchesReply(jobs.get(id), context.replyTo))
    const repliedToDraft = context.replyTo && reference(context)?.outcome?.itinerary
    const addDraft = /^(?:(?:please|can you|could you)\s+)?(?:add|save|import|put) (?:this|it|that|the (?:plan|draft|itinerary)) (?:to|on|onto) (?:wander|(?:(?:the|our) )?(?:board|canvas|itinerary))[.!?]*$/i.test(phrasing)
    if (config.boardCommand && addDraft && (addressed || repliedToDraft || inSession)) {
      const recentDraftId = session && [...session.askIds].reverse().find((id) =>
        jobs.get(id)?.state === 'sent' && receipts.get(id)?.outcome?.itinerary)
      const latest = recentDraftId && receipts.get(recentDraftId)?.outcome?.itinerary
      const draft = repliedToDraft || latest
      if (!draft || !Array.isArray(draft.stops) || (!inSession && draft.expiresAt <= now))
        return clarify(undefined, 'Reply “Add this to Wander” directly to a recent itinerary draft so I can show you a preview.')
      return { feature: 'clarify', parsed: previewImport(doc, draftImportPlan(draft)) }
    }
    const addressedIdea = addressed && /^trip idea:\s*(.+)$/is.exec(phrasing)
    if (!addressedIdea && (inSession || repliedToDraft || (session && addressed && !context.replyTo)) &&
        planningBoardQuestion(phrasing)) {
      return clarify(undefined, session && !session.drafted && !repliedToDraft
        ? 'We’re still gathering ideas. Reply “create the draft” to see a plan here in chat.'
        : 'I shared the draft in chat. Reply “Add this to Wander” to the draft and I’ll show what will go on the board.')
    }
    const locationAnswer = modelEnabled && planningLocationAnswer(phrasing.replace(/^answer\s+/i, ''))
    if (session && locationAnswer && (inSession || !context.replyTo)) {
      const known = planningDetails(session.original)
      const cityKey = (destination) => destination?.toLowerCase().replace(/^(?:nyc|new york)$/, 'new york city')
      const sameTrip = cityKey(known.destination) === cityKey(locationAnswer.destination) &&
        known.days === locationAnswer.days
      // A bare reply may fill missing details or repeat the current trip. An explicit reply
      // to Wanda can also correct earlier details without being filed as a general idea.
      if (sameTrip || inSession || addressed || (!session.drafted && (!known.destination || !known.days))) {
        if (locationAnswer.days > 3) return clarify(undefined, planningQuestion(locationAnswer).question)
        return { feature: 'clarify', parsed: {
          reply: planningPreferenceQuestions(locationAnswer),
          planningIdea: { chatId: context.chatId, ...(sameTrip ? {} : { details: locationAnswer }) },
        } }
      }
    }
    if (session) {
      const stop = isPlanningStop(phrasing)
      if (inSession || addressedIdea || (!context.replyTo && addressed && (isDraftGo(phrasing) || stop))) {
        if (stop)
          return {
            feature: 'clarify',
            parsed: { reply: 'No problem, I’ll stop gathering trip ideas. Ask me anytime to start again!', planningEnd: context.chatId },
          }
        if (isDraftGo(phrasing))
          return {
            pendingModel: {
              id: planningSessionId(session),
              prompt: { type: 'model', draft: 'itinerary', reason: 'itinerary_draft', original: planningBrief(session) },
              answer: 'Yes, please create the draft itinerary now from everyone’s ideas.',
            },
          }
        if (!addressedIdea && planningInformationQuestion(phrasing))
          return clarify(undefined, 'I don’t have an answer for that from the draft. If you want to add a suggestion, send it after “@Wanda trip idea:”.')
        const text = ideaText(addressedIdea ? addressedIdea[1] : phrasing)
        if (!text) return { ignore: true }
        const name = memberName(doc, context.senderId)
        return {
          feature: 'clarify',
          parsed: {
            reply: ideaAck(name, session.ideas.length + 1, session.drafted),
            planningIdea: { chatId: context.chatId, senderId: context.senderId, name, text },
          },
        }
      }
    }
    let selected
    if (context.replyTo) {
      selected = [...pending].find(([id]) => matchesReply(jobs.get(id), context.replyTo))
      if (selected && (selected[1].senderId !== context.senderId || selected[1].expiresAt <= now))
        return { ignore: true }
      if (!selected && explicit) return { ignore: true }
      if (!selected && importAction) return clarify(undefined, 'Reply right to my itinerary preview to confirm or cancel it.')
    } else if (removalAnswer && addressed) {
      const code = removalAnswer[2]?.toUpperCase()
      if (!code) return clarify(undefined, 'Reply right to my removal preview, or include its confirmation code.')
      selected = [...pending].find(([id, entry]) =>
        entry.prompt.type === 'widgetRemoval' && entry.prompt.code === code &&
        entry.senderId === context.senderId && entry.expiresAt > now && jobs.get(id)?.state === 'sent')
      if (!selected) return clarify(undefined, 'That code doesn’t match an open removal preview of yours. Ask me to remove the cards again and I’ll make a fresh one.')
    } else if (importAction) {
      const plans = [...pending].filter(([, entry]) =>
        entry.prompt.type === 'planImport' && entry.senderId === context.senderId && entry.expiresAt > now)
      if (plans.length !== 1) return clarify(undefined, plans.length
        ? 'Reply right to the itinerary preview you want to confirm or cancel.'
        : 'There’s no itinerary preview open right now. Send @Wanda import itinerary to start one.')
      selected = plans[0]
    } else if (explicit) {
      const active = [...pending].filter(
        ([, entry]) => entry.senderId === context.senderId && entry.expiresAt > now,
      )
      if (active.length !== 1)
        return {
          feature: 'clarify',
          parsed: {
            reply: active.length
              ? 'Reply right to the question you’re answering so I know which one it is.'
              : 'I don’t have a question open for you right now. Send your request again and we’ll pick it up.',
          },
        }
      selected = active[0]
    } else if (locationAnswer) {
      const active = [...pending].filter(([id, entry]) =>
        entry.senderId === context.senderId && entry.expiresAt > now && jobs.get(id)?.state === 'sent' &&
        entry.prompt.type === 'model' && ['itinerary_destination', 'itinerary_days', 'itinerary_preference'].includes(entry.prompt.reason))
      if (active.length === 1) selected = active[0]
    } else if (modelEnabled && address) {
      const active = [...pending].filter(
        ([, entry]) =>
          entry.senderId === context.senderId &&
          entry.expiresAt > now &&
          shortModelAnswer(entry.prompt, address),
      )
      if (active.length === 1) selected = active[0]
    }

    if (!selected && removalAnswer && addressed)
      return clarify(undefined, 'That removal preview has closed. Ask me to remove the cards again and I’ll show a fresh one.')
    if (selected) {
      const [id, entry] = selected
      if (entry.prompt.type === 'widgetRemoval') {
        const answer = wandaConversationText(context.text)
        if (/^(?:cancel|no|never mind|stop)[.!]?$/i.test(answer) || removalAnswer?.[1].toLowerCase() === 'cancel')
          return { ...clarify(undefined, 'No problem, the cards stay put.'), consumed: id }
        const confirmed = context.replyTo
          ? /^(?:yes|yep|confirm|go ahead|remove (?:it|them))[.!]?$/i.test(answer) ||
            (removalAnswer?.[1].toLowerCase() === 'confirm' && (!removalAnswer[2] || removalAnswer[2].toUpperCase() === entry.prompt.code))
          : removalAnswer?.[1].toLowerCase() === 'confirm' && removalAnswer[2]?.toUpperCase() === entry.prompt.code
        return confirmed
          ? { feature: 'clarify', parsed: { removalReview: entry.prompt }, consumed: id }
          : clarify(undefined, 'Reply “yes” to remove those cards, or “cancel” to keep them.')
      }
      if (removalAnswer && addressed) return clarify(undefined, 'Reply right to my removal preview to confirm or cancel it.')
      if (entry.prompt.type === 'planImport') {
        const confirmation = wandaConversationText(context.text).replace(/^answer\s+/i, '')
        if (importAction === 'cancel' || (!importAction && /^(?:cancel|never mind|stop)[.!]?$/i.test(confirmation)))
          return { ...clarify(undefined, 'No problem, I left the itinerary as it was.'), consumed: id }
        if (importAction === 'confirm' || /^(?:yes|confirm|go ahead|apply it)[.!]?$/i.test(confirmation))
          return { feature: 'clarify', parsed: { planReview: entry.prompt }, consumed: id }
        return clarify(undefined, 'Reply “confirm” to add this plan, or “cancel” to leave the board as it is.')
      }
      if (importAction) return clarify(undefined, 'Reply right to my itinerary preview to confirm or cancel it.')
      if (entry.prompt.type === 'model') {
        if (!modelEnabled) return { ignore: true }
        if (locationAnswer && ['itinerary_destination', 'itinerary_days', 'itinerary_preference'].includes(entry.prompt.reason)) {
          if (locationAnswer.days > 3) return clarify(undefined, planningQuestion(locationAnswer).question)
          const { destination, days } = locationAnswer
          const original = destination + ' for ' + days + ' days\n' + entry.prompt.original
          return { feature: 'clarify', parsed: {
            reply: planningPreferenceQuestions(locationAnswer),
            planningStart: { chatId: context.chatId, startedBy: context.senderId, original },
          }, consumed: id }
        }
        const answer = wandaConversationText(context.text).trim().replace(/^answer\s+/i, '')
        if (/^(?:cancel|never mind|stop)[.!]?$/i.test(answer))
          return { ...resolve(doc, { kind: 'cancel' }, context), consumed: id }
        return { pendingModel: { id, prompt: entry.prompt, answer } }
      }
      const intent = interpretAnswer(entry.prompt, context.text)
      if (!intent) return { ignore: true }
      if (entry.prompt.type === 'create-list' && intent.kind === 'list') {
        const lists = [...doc.getMap('widgets').values()].filter((w) => w.type === 'checklist')
        if (listMatches(lists, intent.title).length)
          return {
            feature: 'clarify',
            consumed: id,
            parsed: { reply: `${intent.title} now exists. Send your request again.` },
          }
      }
      // The handler deletes the answered prompt in the same transaction as its receipt and edits.
      return { ...resolve(doc, intent, context), consumed: id }
    }
    if (locationAnswer && addressed && !context.replyTo) {
      if (locationAnswer.days > 3) return clarify(undefined, planningQuestion(locationAnswer).question)
      const { destination, days } = locationAnswer
      return { feature: 'clarify', parsed: {
        reply: planningPreferenceQuestions(locationAnswer),
        planningStart: { chatId: context.chatId, startedBy: context.senderId, original: destination + ' for ' + days + ' days' },
      } }
    }
    if (request) return resolve(doc, request, context)
    if (allowFresh && context.text.length <= 4000 && hasLiteralWandaAddress(context.text)) {
      const { urls, voteText } = linkMessage(context.text)
      if (!urls.length && !voteText)
        return clarify(undefined, WANDA_HELP_NUDGE)
    }
    return null
  }

  function active(id, context) {
    const doc = feature.room()?.doc
    // A planning session is shared: anyone in the chat can ask for the draft while it's open.
    if (doc && typeof id === 'string' && id.startsWith('plan:')) {
      const session = planningSession(doc, context.chatId, clock())
      return !!session && id === planningSessionId(session)
    }
    const entry = doc?.getMap(promptMap).get(id)
    return entry?.senderId === context.senderId && entry.expiresAt > clock()
  }

  function reference(context) {
    if (!context.replyTo) return null
    const doc = feature.room()?.doc
    if (!doc) return null
    for (const map of replyMaps) {
      for (const [id, job] of doc.getMap(map)) {
        if (id.endsWith(':import-progress') || job.chatId !== context.chatId || !matchesReply(job, context.replyTo)) continue
        const receipt = doc.getMap('pilotMessageReceipts').get(id)
        return { ...receipt, trusted: true }
      }
    }
    return null
  }

  function itineraryFor(context, reference, useRecent) {
    const own = (receipt) => receipt?.senderId === context.senderId && receipt.outcome?.itinerary?.expiresAt > clock()
    const plan = (receipt) => {
      // Only the plan's shape goes back to the model: destination, day count and stop names it wrote.
      const { destination, days, stops } = receipt.outcome.itinerary
      return { destination, days, ...(Array.isArray(stops) ? { stops } : {}) }
    }
    if (context.replyTo) return own(reference) ? plan(reference) : null
    if (!useRecent) return null
    const doc = feature.room()?.doc
    if (!doc) return null
    const receipts = doc.getMap('pilotMessageReceipts')
    const latest = [...doc.getMap(deliveryMap)].reverse().find(([id, job]) => {
      return job.state === 'sent' && job.chatId === context.chatId && own(receipts.get(id))
    })
    return latest ? plan(receipts.get(latest[0])) : null
  }

  function record(doc, context, route) {
    if (route.consumed) doc.getMap(promptMap).delete(route.consumed)
    const receipts = doc.getMap('pilotMessageReceipts'),
      receipt = receipts.get(context.messageId)
    receipts.set(context.messageId, { ...receipt, interpreted: true })
  }

  return {
    ...feature, resume, route, record, active, reference, itineraryFor, resolve,
    close() { importAbort.abort(); feature.close() },
  }
}

function shortModelAnswer(prompt, text) {
  if (prompt.type !== 'model') return false
  if (/^(?:cancel|never mind|stop)[.!]?$/i.test(text)) return true
  switch (prompt.reason) {
    case 'currency':
      return /^[A-Za-z]{3}[.!]?$/.test(text)
    case 'amount':
      return /^(?:[A-Z]{3}\s+)?[$€£¥]?\s*\d[\d.,]*$/i.test(text)
    case 'kind':
      return /^(?:(?:my|personal|group|trip) budget|(?:group |trip )?target|(?:an )?expense)[.!]?$/i.test(
        text,
      )
    case 'itinerary_days':
      return /^[123](?:\s+days?)?[.!]?$/i.test(text)
    default:
      return false
  }
}
