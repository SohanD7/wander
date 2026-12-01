import { OVERLOADED } from './wanda-voice.mjs'
import { interpretClaude, modelText, requestIdentity } from './wanda-claude.mjs'
import { capabilities, decisionRoute, modelFailure, modelWrites } from './wanda-model-actions.mjs'
import { expectsWandaReply, hasLiteralWandaAddress, wandaCommandText, wandaConversationText, WANDA_TRIP_ONLY } from './wanda-command.mjs'
import { blockedModelRequest, itineraryFollowUp, itineraryRequest } from './wanda-itinerary.mjs'
import { CURRENCY_PRECISION, tripFinances } from '../src/collab/pilot-budget.mjs'
import { compileImport, importLimit, itineraryImportText, previewImport } from './wanda-plan-import.mjs'

const claims = 'pilotWandaModelClaims'

export function modelReplay(doc, context) {
  const accepted = doc?.getMap(claims).get(context.messageId)
  if (!accepted) return null
  return accepted === requestIdentity(context)
    ? { status: 200, body: { ok: true, duplicate: true } }
    : { status: 409, body: { error: 'messageId already used with different content' } }
}

// Valid exact syntax and clearly structured typos bypass inference. A command word by itself
// is not a reason to intercept an ordinary sentence starting with that word.
export function exactWithModel(command, { budget, place, list, poll }) {
  const text = command?.trim() ?? ''
  return {
    budget:
      budget &&
      (!budget.error ||
        /^(?:expense(?:$|.*\||\s+(?:[A-Z]{3}\s+)?\$?\d[\d.,]*(?:\s+(?!for\b|on\b)\S+)?$)|budget(?:$|\s+(?:target\s+[A-Z]{3}\s+\S+$|(?:[A-Z]{3}\s+)?\$?\d[\d.,]*$|.*\bper person$)))/i.test(
          text,
        ))
        ? budget
        : null,
    place:
      place &&
      /^(?:places|place|choose|confirm place|locate place|remove place)(?:\s|$)/i.test(text) &&
      (!/^place\s+/i.test(text) ||
        /^place\s+(?:https?:\/\/|www\.)/i.test(text) ||
        !/[?!]|^place\s+(?:a pin|this|that|it|the pin|on|for)\b/i.test(text)) &&
      (!/^(?:places|choose)\s+/i.test(text) || /^choose\s+\d+$/i.test(text))
        ? place
        : null,
    list: list && (list.valid || (/^(?:list|add|done|undo)\b/i.test(text) && /\|/.test(text))) ? list : null,
    poll: poll && (poll.valid || /^poll$/i.test(text) || text.includes('|')) ? poll : null,
  }
}

export function createWandaModel({ config, language, persistNow, service }) {
  if (!service?.settings.enabled || !language) return null
  const { settings, reserve, fetchImpl, logger } = service
  const stop = new AbortController()

  function accept(context, pending, dispatch) {
    const room = language.room()
    if (!language.usable(room)) return null
    const { doc } = room
    const reference = language.reference(context)
    const explicit = hasLiteralWandaAddress(context.text)
    const replyExpected = expectsWandaReply(context.text) || !!pending
    const recoveryJobs = doc.getMap('pilotWandaClarificationDeliveries')
    const removeRecovery = () => {
      if (recoveryJobs.get(context.messageId)?.state === 'interpreting') recoveryJobs.delete(context.messageId)
    }
    const text = pending?.answer ?? wandaConversationText(context.text)
    const normalImport = config.boardCommand ? itineraryImportText(context.text) : null
    const importPrompt = pending?.prompt.draft === 'plan_import' ? pending.prompt : null
    const source = importPrompt ? importPrompt.source ?? text : normalImport
    const importing = source !== null
    const currencyAnswer = importPrompt?.source ? text.replace(/[.!?]$/, '').trim().toUpperCase() : undefined
    const itineraryContext = language.itineraryFor(context, reference, explicit && itineraryFollowUp(text))
    if (reference?.outcome?.itinerary && !itineraryContext) {
      return replyExpected ? dispatch(null) : { status: 200, body: { ok: true, ignored: 'unavailable itinerary context' } }
    }
    if (reference?.outcome?.asked && !pending) {
      if (
        !wandaCommandText(context.text) ||
        /^(?:answer\b|[A-Z]{3}[.!]?$|\d+[.!]?$)/i.test(wandaCommandText(context.text).trim())
      )
        return replyExpected
          ? dispatch(null)
          : { status: 200, body: { ok: true, ignored: 'closed clarification' } }
    }
    if (!pending && !reference && !(explicit ? text : wandaCommandText(context.text)?.trim())) return null
    if (doc.getMap('pilotMessageReceipts').has(context.messageId)) return null
    const replay = modelReplay(doc, context)
    if (replay) return replay
    if (blockedModelRequest(importing ? source : text)) {
      return replyExpected || importPrompt
        ? dispatch({ feature: 'clarify', parsed: { reply: WANDA_TRIP_ONLY } })
        : { status: 200, body: { ok: true, ignored: 'outside trip scope' } }
    }
    if (importing && !source.trim()) {
      return dispatch({ feature: 'clarify', parsed: {
        reply: 'Paste the plan as a reply here, or right after @Wanda import itinerary, and I’ll preview it.',
        prompt: { type: 'model', draft: 'plan_import', reason: 'plan_source' },
      } })
    }
    if (currencyAnswer && !Object.hasOwn(CURRENCY_PRECISION, currencyAnswer)) {
      return dispatch({ feature: 'clarify', parsed: { reply: 'Reply with the currency code for the estimates, such as USD or EUR.' } })
    }
    if (importing ? source.length > importLimit : (pending?.answer ?? context.text).length > 1800) {
      return dispatch({
        feature: 'clarify',
        parsed: { reply: importing ? 'That’s a big plan! Send a few days at a time and I’ll preview each part.' : 'That’s a lot in one go! Send one trip request at a time and I’ll keep up.' },
      })
    }
    const map = doc.getMap(claims)
    map.set(context.messageId, requestIdentity(context))
    if (replyExpected) recoveryJobs.set(context.messageId, {
      state: 'interpreting', chatId: context.chatId, createdAt: Date.now(),
      reply: 'I got interrupted partway through. Send that again and I’ll pick it right back up.',
    })
    if (!persistNow(room)) {
      removeRecovery()
      map.delete(context.messageId)
      return { status: 503, body: { error: 'could not persist; retry the same message' } }
    }

    let admitted = false
    try {
      admitted = reserve()
    } catch {
      /* Exact commands remain available when quota storage is unavailable. */
    }
    const input = pending ? { ...context, text: pending.answer } : context
    const planning = Boolean(itineraryContext || pending?.prompt.draft === 'itinerary' || itineraryRequest(text))
    const meta = {
      capabilities: capabilities(config),
      ...(importing ? { importSource: source } : {}),
      tripCurrency: tripFinances(doc.getMap('meta').toJSON(), [...doc.getMap('expenses').values()]).preferred,
      ...(itineraryContext ? { itineraryContext } : {}),
      ...(reference
        ? {
            replyToWanda:
              reference.senderId === context.senderId && reference.outcome?.expenseId
                ? 'own expense'
                : reference.senderId === context.senderId && reference.outcome?.budgetAction === 'set'
                  ? 'own personal budget'
                  : 'message',
          }
        : {}),
      ...(pending && !importing
        ? {
            followUp: {
              original: modelText(pending.prompt.original),
              action: pending.prompt.draft,
              questionType: pending.prompt.reason,
            },
          }
        : {}),
    }

    // The signature, membership, receipt and quota are checked before accepting. A provider
    // response can take longer than its webhook deadline. No transaction remains open here.
    const interpret = admitted
      ? interpretClaude(settings, input, meta, fetchImpl, stop.signal)
      : Promise.resolve({ category: 'daily_cap_or_quota_unavailable', latencyMs: 0 })
    void interpret
      .then(async (result) => {
        if (stop.signal.aborted || !language.usable(room)) return
        if (!planning && result.decision && modelWrites(result.decision.kind)) await config.refreshMembership?.()
        if (stop.signal.aborted || !language.usable(room)) return
        removeRecovery()
        if (config.memberAllowed && !config.memberAllowed(context.senderHandle)) {
          persistNow(room)
          return
        }
        if (pending && !language.active(pending.id, context)) {
          if (replyExpected) dispatch({ feature: 'clarify', parsed: { reply: 'That question expired. Send your request again.' } })
          return
        }
        const route = importing
          ? importRoute(doc, result.decision, source, currencyAnswer, config)
          : result.decision
          ? decisionRoute({ decision: result.decision, context, doc, config, language, pending, reference, planning, itineraryContext })
          : modelFailure(context, pending, config, planning)
        // Keep the original clarification open if inference failed or did not understand the answer.
        const applied = dispatch(
          route && pending && result.decision && (!planning || importing || route.parsed?.itinerary || route.parsed?.prompt)
            ? { ...route, consumed: pending.id }
            : route,
        )
        if (applied.status >= 400 && replyExpected && !doc.getMap('pilotMessageReceipts').has(context.messageId))
          dispatch({ feature: 'clarify', parsed: { reply: OVERLOADED } })
        if (replyExpected) persistNow(room)
        logger({
          outcome: route?.feature ?? (applied.body?.reply ? 'clarify' : 'silent'),
          status: applied.status,
          changed: !!applied.body?.changed,
          latency_ms: result.latencyMs,
          category: result.category,
        })
      })
      .catch(() => {
        if (replyExpected && !stop.signal.aborted && language.usable(room) && !doc.getMap('pilotMessageReceipts').has(context.messageId)) {
          try {
            removeRecovery()
            if (!config.memberAllowed || config.memberAllowed(context.senderHandle)) dispatch(null)
          } catch { /* An unavailable room cannot safely persist a reply. */ }
        }
        logger({ outcome: 'error', category: 'dispatch_error' })
      })
    return { status: 200, body: { ok: true, accepted: true } }
  }

  return { accept, close: () => stop.abort() }
}

function importRoute(doc, decision, source, currencyAnswer, config) {
  const compiled = decision
    ? compileImport(decision, source, modelText(source, importLimit), currencyAnswer)
    : { error: 'I’m having trouble reading that plan right now. Give me a minute, then send @Wanda import itinerary again.' }
  let parsed
  if (compiled.currencyNeeded) {
    parsed = {
      reply: 'What currency are the estimates without a code in? Reply with USD, EUR, or whichever code fits.',
      prompt: { type: 'model', draft: 'plan_import', reason: 'currency', source },
    }
  } else if (compiled.plan && (
    (!config.lists && compiled.plan.packing.length) ||
    (!config.places && compiled.plan.places.length) ||
    (!config.budgets && compiled.plan.estimates.length)
  )) {
    parsed = { reply: 'Part of this plan needs a tool that isn’t switched on for this trip. Send @Wanda help to see what’s on, then resend those sections.' }
  } else parsed = compiled.error ? { reply: compiled.error } : previewImport(doc, compiled.plan)
  return { feature: 'clarify', parsed }
}
