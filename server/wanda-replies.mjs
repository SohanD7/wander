import { amountText } from '../src/collab/pilot-budget.mjs'

export function chatMoney(money) {
  const formatted = amountText(money)
  return money.currency === 'USD' ? '$' + formatted.slice(4) : formatted
}

export function chatList(labels) {
  return labels.length > 2
    ? labels.slice(0, -1).join(', ') + ', and ' + labels.at(-1)
    : labels.join(' and ')
}

export function expenseSaved(expense, roster, namedSplit) {
  const { paidBy, splitAmong, title } = expense
  const added = `Added ${title} for ${chatMoney(expense)}`
  if (splitAmong.length === 1) {
    const id = splitAmong[0]
    return id === paidBy
      ? added + ', just for you.'
      : `${added}, all on ${roster.get(id)?.name ?? 'that traveler'}’s share.`
  }
  if (!namedSplit) return `${added}, split evenly across all ${splitAmong.length} travelers.`
  if (splitAmong.length > 5) return `${added}, split evenly across ${splitAmong.length} travelers.`
  const names = splitAmong.filter((id) => id !== paidBy).map((id) => roster.get(id)?.name ?? 'a traveler')
  if (splitAmong.includes(paidBy)) names.unshift('you')
  return `${added}, split between ${chatList(names)}.`
}

export function expenseSubject(title, original) {
  if (typeof title !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ’'&-]{0,49}$/u.test(title)) return null
  const start = original.toLowerCase().indexOf(title.toLowerCase())
  return start < 0 ? null : original.slice(start, start + title.length)
}
