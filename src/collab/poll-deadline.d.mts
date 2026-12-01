export interface PollDeadlineSource {
  dueAt?: string
  dueTz?: string
  due?: string
}
export interface Deadline {
  at: number
  timeZone: string
  legacy: boolean
}
export function isPollDate(value: unknown): value is string
export function isTimeZone(value: unknown): value is string
export function pollDateBounds(now?: number): { today: string; max: string }
export function maxDeadline(now?: number): number
export function isSettablePollDate(value: unknown, now?: number): value is string
export function isSettableDeadline(at: number, now?: number): boolean
export function zonedTimeToInstant(date: string, time: string, timeZone: string): number
export function instantToZoned(ms: number, timeZone: string): { date: string; time: string }
export function pollDeadline(poll: PollDeadlineSource | string | undefined | null): Deadline | null
export function deadlineLabel(deadline: { at: number; timeZone: string } | null, timeZone?: string, locale?: string): string
export function countdownText(at: number, now?: number): string
export function countdownTick(at: number, now?: number): number | null
export function replyByText(poll: PollDeadlineSource | string | undefined): string | null
export function isPastDue(poll: PollDeadlineSource | string | undefined, now?: number): boolean
export function deadlineFields<W extends object>(widget: W, at: number | null, timeZone?: string): W & { closes: string }
export function parseDeadlineEdit(
  value: unknown,
  tz: unknown,
  now?: number,
): { at: number; timeZone: string } | { clear: true } | { error: string }
export function parseDeadlinePhrase(
  phrase: string,
  timeZone: string,
  now?: number,
): { at: number; timeZone: string } | { error: string } | null
export function splitDeadline(text: string): { rest: string; phrase: string } | null
export function waitingOn(pollId: string, memberIds: Iterable<string>, voteKeys: Iterable<string>): string[]
export function pollWaiting(pollId: string, rosterIds: Iterable<string>, memberIds: Iterable<string>, voteKeys: Iterable<string>): string[] | null
export function reminderText(input: { question: string; poll?: PollDeadlineSource; due?: string; names: string[]; link?: string }): string
