import { randomUUID } from 'node:crypto'
import { problem } from './claim.mjs'
import { expenseParticipants, parseBudgetAmount, validBudget } from '../../src/collab/pilot-budget.mjs'

function fieldText(value, limit, optional = false) {
  if (typeof value !== 'string' || value.length > limit || (!optional && !value.trim()))
    throw problem(400, 'That trip detail can’t be changed here.')
  return value.trim()
}
// Chat and canvas share the same split validation and active trip roster.
export function saveExpense(doc, details, existing) {
  const { title, currency, minor, category = 'other', paidBy } = details
  const members = doc.getMap('pilotRoster')
  if (
    (!existing && !members.has(paidBy)) ||
    !['gas', 'food', 'activities', 'lodging', 'other'].includes(category) ||
    !validBudget({ currency, minor }) ||
    minor <= 0
  )
    throw problem(400, 'Add a title, an amount and a currency for the expense.')
  const selection = details.splitAmong
  if (
    selection !== undefined &&
    (!Array.isArray(selection) || !selection.length || !selection.every((id) => members.has(id)))
  )
    throw problem(400, 'Pick at least one current trip member to share the expense.')
  const splitAmong =
    selection === undefined
      ? expenseParticipants(existing ?? {}, [...members.keys()])
      : expenseParticipants(details)
  const id = existing?.id ?? randomUUID()
  doc.getMap('expenses').set(id, {
    id,
    title: fieldText(title, 200),
    currency,
    minor,
    category,
    paidBy,
    splitAmong,
    date: existing?.date ?? new Date().toISOString().slice(0, 10),
    createdAt: existing?.createdAt ?? Date.now(),
  })
  return id
}

export function addWorkspaceDay(doc, title = 'new day', number) {
  const days = doc.getMap('days')
  const id = randomUUID()
  const n = number ?? 1 + Math.max(0, ...[...days.values()].map((day) => day.n))
  days.set(id, { id, n, title: fieldText(title, 200), date: 'day ' + n })
  return id
}

export function addWorkspaceStop(doc, dayId, stop) {
  if (
    !doc.getMap('days').has(dayId) ||
    !['pin', 'food', 'coffee', 'camera', 'mountain', 'car', 'home', 'ticket'].includes(stop.icon)
  )
    throw problem(400, 'Pick a day and an icon for the stop.')
  const stops = doc.getMap('stops')
  const id = randomUUID()
  const order = 10 + Math.max(0, ...[...stops.values()].filter((x) => x.dayId === dayId).map((x) => x.order))
  stops.set(id, {
    id,
    dayId,
    order,
    title: fieldText(stop.title, 200),
    time: fieldText(stop.time, 30, true),
    sub: fieldText(stop.sub, 300, true),
    icon: stop.icon,
  })
}

export function workspaceEdit(doc, edit, identity) {
  const days = doc.getMap('days'),
    stops = doc.getMap('stops'),
    expenses = doc.getMap('expenses'),
    members = doc.getMap('members')
  switch (edit.action) {
    case 'rename-trip':
      doc.getMap('meta').set('name', fieldText(edit.value, 60))
      break
    case 'add-day':
      addWorkspaceDay(doc)
      break
    case 'add-stop':
      addWorkspaceStop(doc, edit.day, edit)
      break
    case 'remove-stop':
      stops.delete(edit.id)
      break
    case 'move-stop': {
      const s = stops.get(edit.id)
      if (!s || !days.has(edit.day) || !Number.isSafeInteger(edit.index) || edit.index < 0)
        throw problem(400, 'That stop moved already. Try the drag again.')
      const list = [...stops.values()]
        .filter((x) => x.dayId === edit.day && x.id !== s.id)
        .sort((a, b) => a.order - b.order)
      const index = Math.min(edit.index, list.length),
        prev = list[index - 1]?.order,
        next = list[index]?.order
      stops.set(s.id, {
        ...s,
        dayId: edit.day,
        order: prev === undefined ? (next ?? 20) - 10 : next === undefined ? prev + 10 : (prev + next) / 2,
      })
      break
    }
    case 'sample-plan': {
      const day = addWorkspaceDay(doc, 'a day in Athens')
      addWorkspaceStop(doc, day, { title: 'Acropolis walk', time: '9:00a', sub: 'Athens', icon: 'camera' })
      addWorkspaceStop(doc, day, { title: 'Lunch in Plaka', time: '12:00p', sub: 'Athens', icon: 'food' })
      break
    }
    case 'add-expense':
    case 'edit-expense': {
      const existing = edit.action === 'edit-expense' ? expenses.get(edit.id) : null
      if (edit.action === 'edit-expense' && (!existing || existing.paidBy !== identity))
        throw problem(403, 'Only the person who paid can edit this expense.')
      const money =
        typeof edit.amount === 'number'
          ? parseBudgetAmount(edit.currency ?? 'USD', String(edit.amount))
          : parseBudgetAmount(edit.currency, edit.value)
      if (money.error) throw problem(400, 'Add an amount and a currency, like USD 85.43.')
      saveExpense(doc, { ...edit, ...money, paidBy: existing?.paidBy ?? edit.paidBy }, existing)
      break
    }
    case 'remove-expense':
      expenses.delete(edit.id)
      break
    case 'settle': {
      if (typeof edit.key !== 'string') throw problem(400, 'That payment isn’t in Settle Up anymore. Refresh to see the latest.')
      const [prefix, transfer] = edit.key.includes(':') ? edit.key.split(':') : ['USD', edit.key]
      const ids = (transfer ?? '').split('>')
      if (!validBudget({ currency: prefix, minor: 0 })) throw problem(400, 'That payment isn’t in Settle Up anymore. Refresh to see the latest.')
      if (ids.length !== 2 || ids.some((id) => !members.has(id)) || typeof edit.selected !== 'boolean')
        throw problem(400, 'That payment isn’t in Settle Up anymore. Refresh to see the latest.')
      doc.getMap('paid').set(edit.key, edit.selected)
      break
    }
    default:
      return false
  }
  return true
}
