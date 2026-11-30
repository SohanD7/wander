import { createHash, randomBytes } from 'node:crypto'
import { editCanvas } from './hosted/edits.mjs'
import { checklistItems } from '../src/collab/checklists.mjs'
import { listKey } from './zerosettle-lists.mjs'

const promptType = 'widgetRemoval'
const title = (w) => (w.question || w.title || w.place || (w.type === 'note' && w.text?.split('\n')[0]) || w.type).trim()
const aliases = { widget: null, card: null, checklist: 'checklist', list: 'checklist', poll: 'vote', note: 'note', map: 'map', budget: 'budget' }

function snapshot(doc, cards) {
  const ids = new Set(cards.map(({ id }) => id))
  const related = ['checks', 'votes'].map((map) => [...doc.getMap(map)].filter(([id]) => ids.has(id.split('|')[0])).sort())
  return createHash('sha256').update(JSON.stringify([cards, related, cards.map((w) => w.type === 'checklist' ? checklistItems(doc, w) : null)])).digest('hex')
}

export function widgetRemovalRequest(text) {
  const request = text.trim().replace(/^(?:(?:can|could|would|will) (?:you|we|i)|please)\s+/i, '')
  if (/^(?:start|begin)\s+(?:over|fresh|from scratch)[.!?]*$/i.test(request) ||
      /^(?:remove|delete|clear|wipe|reset)\s+(?:(?:all(?:\s+of)?|the|my|our|every)\s+)*(?:widgets|cards|canvas|board|trip space)(?:\s+and\s+start\s+(?:fresh|over))?[.!?]*$/i.test(request))
    return { all: true }
  const match = /^(?:remove|delete)\s+(?:the\s+)?(.+?)[.!?]*$/i.exec(request)
  if (!match) return null
  const field = match[1].trim()
  const typed = /^(widget|card|checklist|list|poll|note|map|budget)(?:\s+(.+))?$|^(.+?)\s+(widget|card|checklist|list|poll|note|map|budget)$/i.exec(field)
  if (!typed) return null // Leave expenses, saved places, and unrelated requests to their own handlers.
  return { type: aliases[(typed[1] || typed[4]).toLowerCase()], name: (typed[2] || typed[3] || '').replace(/^["“]|["”]$/g, '') }
}

export function previewWidgetRemoval(doc, request) {
  const cards = [...doc.getMap('widgets').values()]
  const matches = request.all ? cards : cards.filter((w) => (!request.type || w.type === request.type) &&
    (!request.name || listKey(title(w)) === listKey(request.name)))
  if (!matches.length) return { reply: request.all ? 'Trip Space is already empty.' : 'I couldn’t find that card. What title does it show in Trip Space?' }
  if (!request.all && matches.length > 1)
    return { reply: 'More than one card matches. Include its exact title and type, or use the × on the card in Trip Space.' }
  const labels = matches.slice(0, 3).map((w) => '“' + [...title(w)].slice(0, 48).join('') + '”').join(', ')
  const summary = matches.length > 1 ? matches.length + ' cards (' + labels + (matches.length > 3 ? ', and others' : '') + ')' : labels
  const code = randomBytes(3).toString('hex').toUpperCase()
  return {
    prompt: { type: promptType, code, all: !!request.all, ids: matches.map(({ id }) => id), digest: snapshot(doc, matches), summary },
    reply: 'Remove ' + summary + ' from Trip Space for everyone? Itinerary and Expenses stay as they are. Reply here with “yes” or say @Wanda confirm removal ' + code + '.',
  }
}

export function resolveWidgetRemoval(doc, context, prompt) {
  const widgets = doc.getMap('widgets')
  const cards = prompt.ids.map((id) => widgets.get(id))
  if (cards.some((w) => !w) || (prompt.all && widgets.size !== cards.length) || snapshot(doc, cards) !== prompt.digest)
    return { changed: false, reply: 'The board changed since I asked. Tell me what to remove again so I can show you an updated preview.' }
  for (const card of cards) editCanvas(doc, context.senderId, context.name, { action: 'delete', card: card.id })
  return { changed: true, reply: 'Removed ' + prompt.summary + ' from Trip Space.' }
}

export function widgetRemovalAnswer(text) {
  return /^(confirm|cancel) removal(?:\s+([0-9a-f]{6}))?[.!]?$/i.exec(text.trim())
}
