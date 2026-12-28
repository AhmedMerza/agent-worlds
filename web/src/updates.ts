import type { Change, Session, Todo, Work } from './types'

export type PeriodId = 'today' | 'yesterday' | 'week' | 'last-week' | 'dates'
export interface Period { from: number; to: number }
export const PERIODS: { id: PeriodId; label: string }[] = [
  { id: 'today', label: 'Today' }, { id: 'yesterday', label: 'Yesterday' }, { id: 'week', label: 'This week' }, { id: 'last-week', label: 'Last week' }, { id: 'dates', label: 'Pick dates' },
]
/** Midnight here, `add` days on. By the calendar, not 24 h steps: a day is 23 or 25 h when the clocks change. */
export const dayStart = (t: number, add = 0): number => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + add).getTime() }
/** `2026-12-28`, as a date field wants it, in this time zone. */
export const dateValue = (t: number): string => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const fromValue = (v: string): number | null => { const m = v.match(/^(\d{4})-(\d\d)-(\d\d)$/); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : null }

/** Weeks start on Sunday. Null when the dates you picked make no period of at most a year. */
export function periodOf(id: PeriodId, now: number, first = '', last = ''): Period | null {
  const day = (add: number) => dayStart(now, add), sunday = -new Date(now).getDay()
  if (id === 'today') return { from: day(0), to: day(1) }
  if (id === 'yesterday') return { from: day(-1), to: day(0) }
  if (id === 'week') return { from: day(sunday), to: day(sunday + 7) }
  if (id === 'last-week') return { from: day(sunday - 7), to: day(sunday) }
  const from = fromValue(first), end = fromValue(last)
  if (from === null || end === null || end < from) return null
  const to = dayStart(end, 1)
  return to > dayStart(from, 366) ? null : { from, to }
}

const KIND: Record<string, Kind> = { feat: 'New', fix: 'Fix', hotfix: 'Fix' }
export type Kind = 'New' | 'Fix' | null
/** `fix(orders)!: the badge is late` reads as "The badge is late", a Fix. Any other title stays as written. */
export function plainTitle(title: string): { kind: Kind; text: string } {
  const m = title.match(/^(feat|fix|hotfix|chore|docs|style|refactor|perf|test|tests|build|ci|revert)(?:\([^)]*\))?!?:\s*(\S.*)$/is)
  return m ? { kind: KIND[m[1].toLowerCase()] ?? null, text: m[2][0].toUpperCase() + m[2].slice(1) } : { kind: null, text: title }
}

export interface ProjectGroup { project: string; name: string; changes: Change[] }
/** One group per project, the busiest first. Two projects of one name show their owner too. */
export function byProject(changes: Change[]): ProjectGroup[] {
  const by = new Map<string, Change[]>()
  for (const c of changes) by.set(c.project, [...(by.get(c.project) ?? []), c])
  const last = (p: string) => p.split('/').pop()!
  const names = [...by.keys()].map(last)
  return [...by].map(([project, list]) => ({ project, name: names.filter((n) => n === last(project)).length > 1 ? project.split('/').slice(1).join('/') : last(project), changes: list }))
    .sort((a, b) => b.changes.length - a.changes.length || a.name.localeCompare(b.name))
}

/** Ticked in the period, and not already told by the pull request that ticked it. */
export const doneTodos = (todos: Todo[], p: Period, changes: Change[]): Todo[] =>
  todos.filter((t) => t.doneAt !== null && t.doneAt >= p.from && t.doneAt < p.to && !changes.some((c) => c.url === t.doneBy)).sort((a, b) => b.doneAt! - a.doneAt!)
/** Newest first: what you just added is at the top. */
export const openTodos = (todos: Todo[]): Todo[] => todos.filter((t) => t.doneAt === null).sort((a, b) => b.createdAt - a.createdAt)

/** The session started from a to-do, while it is open. Until its first message arrives it is known by its terminal only. */
export const todoSession = (t: Todo, sessions: Record<string, Session>): Session | null => (!t.start ? null : t.start.sessionId ? sessions[t.start.sessionId]
  : Object.values(sessions).find((s) => (s.tmux?.session ?? s.direct) === t.start!.terminal)) ?? null

/** Sessions that worked in the period without a merge. listed: the ones Now shows, left out while the period runs. */
export const otherWork = (work: Work[], listed: Set<string>, p: Period, now: number): Work[] =>
  work.filter((w) => !(now >= p.from && now < p.to && listed.has(w.id)))
/** When it last worked in the period. */
export const lastWorked = (w: Work, p: Period): number => Math.max(p.from, ...w.hours.map((h) => h * 3600_000).filter((t) => t < p.to))

const timeOf = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const dayOf = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
/** The time alone when the period is one day, else its day. */
export const whenText = (t: number, p: Period): string => (p.to - p.from <= 25 * 3600_000 ? timeOf : dayOf).format(t)
export const periodText = (p: Period): string => { const a = dayOf.format(p.from), b = dayOf.format(p.to - 1); return a === b ? a : `${a} to ${b}` }
