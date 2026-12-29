import type { Away, Run, Session, Work } from './types'
import { baseName, chatPreview, nameOf, nowText, queue } from './logic'
import { dayStart } from './updates'

export type AwayGroup = 'ask' | 'failed' | 'done' | 'working' | 'other'
/** One line for each session. id: null when it ended, so there is nothing to open. */
export interface AwayRow { key: string; id: string | null; group: AwayGroup; state: Session['state']; title: string; text: string; repo: string; at: number | null; files: number; added: number; deleted: number }
export interface AwayList { rows: AwayRow[]; /** Were already waiting for you when you left. */ before: number }

export const AWAY_HEADS: Record<AwayGroup, string> = { failed: 'Stopped with an error', ask: 'Waiting for your answer', done: 'Finished', working: 'Still working', other: 'Also worked' }
const ORDER = Object.keys(AWAY_HEADS) as AwayGroup[]
const HOUR = 3600_000

/**
 * What each session did while you were away, what went wrong and what needs your answer first. Only from what is already known:
 * its catch-up when one was written since, else its request or last message.
 * A worker is its lead's work, unless it asks you something itself. kept: were listed before, and stay whatever they do next.
 */
export function awayRows(sessions: Session[], away: Away, kept: ReadonlySet<string> = new Set()): AwayList {
  /** updatedAt moves for other reasons too, so it only stands in on an older server. */
  const at = (s: Session) => s.waitingSince ?? s.stateAt ?? s.updatedAt
  const then = (t: number) => t >= away.from && t < away.to
  // Some agents ask in their terminal only, without a card.
  const waiting = [...queue(sessions), ...sessions.filter((s) => s.state === 'waiting' && !s.card)]
  const before = waiting.filter((s) => at(s) < away.from), asks = waiting.filter((s) => then(at(s)) || (kept.has(s.id) && at(s) >= away.to)), listed = new Set(waiting)
  const worked = new Map(away.work.map((w) => [w.id, w])), open = new Set(sessions.map((s) => s.id))
  /** Not the hour you left in: that may have been before you left. */
  const after = (w: Work | undefined) => !!w?.hours.some((h) => h * HOUR >= away.from && h * HOUR < away.to)
  const line = (s: Session, group: AwayGroup): AwayRow => {
    const told = !s.catchupStale && (s.catchupAt ?? 0) >= away.from ? s.catchup?.did : null
    const files = s.changes?.files ?? []
    return {
      key: s.id, id: s.id, group, state: s.state, title: nameOf(s), repo: s.repoName, at: at(s),
      text: (group === 'ask' ? null : told) ?? (s.card ? (s.card.kind === 'done' ? s.card.summary ?? '' : chatPreview(s.card)) : group === 'working' ? nowText(s.now) : group === 'ask' ? 'Asks you something in its terminal' : ''),
      files: files.length + (s.changes?.more ?? 0), added: files.reduce((n, f) => n + (f.added ?? 0), 0), deleted: files.reduce((n, f) => n + (f.deleted ?? 0), 0),
    }
  }
  const rest = sessions.filter((s) => (!s.parent || kept.has(s.id)) && !listed.has(s)).flatMap((s): AwayRow[] => {
    if ((s.state === 'working' || s.state === 'starting') && s.startedAt < away.to) return [line(s, 'working')]
    if (s.state === 'done' && (then(at(s)) || (at(s) >= away.to && worked.has(s.id)) || kept.has(s.id))) return [line(s, 'done')]
    return after(worked.get(s.id)) || kept.has(s.id) ? [line(s, 'other')] : []
  })
  const ended = away.work.filter((w) => !open.has(w.id) && after(w)).map((w): AwayRow => ({ key: w.id, id: null, group: 'other', state: 'idle', title: w.title, text: '', repo: baseName(w.repo), at: null, files: 0, added: 0, deleted: 0 }))
  const rows = [...asks.map((s) => line(s, s.state === 'error' ? 'failed' : 'ask')), ...rest.sort((a, b) => b.at! - a.at!), ...ended]
  return { rows: ORDER.flatMap((g) => rows.filter((r) => r.group === g)), before: before.length }
}

/** Runs held for you in that time, and how many were before it. */
export function awayRuns(runs: Run[], away: Away): { rows: Run[]; before: number } {
  const at = (r: Run) => r.heldAt ?? r.startedAt
  return { rows: runs.filter((r) => at(r) >= away.from && at(r) < away.to), before: runs.filter((r) => at(r) < away.from).length }
}

/** "1 stopped with an error", "4 wait for your answer", "3 finished", each with its part of the page. Sessions that only go on are no news. */
export function awayParts(rows: AwayRow[], runs = 0): { id: AwayGroup | 'runs'; text: string }[] {
  const n = (g: AwayGroup) => rows.filter((r) => r.group === g).length
  const parts = [
    { id: 'runs' as const, n: runs, text: runs === 1 ? 'run waits for you' : 'runs wait for you' },
    { id: 'failed' as const, n: n('failed'), text: 'stopped with an error' },
    { id: 'ask' as const, n: n('ask'), text: n('ask') === 1 ? 'waits for your answer' : 'wait for your answer' },
    { id: 'done' as const, n: n('done'), text: 'finished' },
  ].filter((p) => p.n).map((p) => ({ id: p.id, text: `${p.n} ${p.text}` }))
  return parts.length || !rows.length ? parts : [{ id: rows[0].group, text: `${rows.length} ${rows.length === 1 ? 'session' : 'sessions'} worked` }]
}
export const awayText = (rows: AwayRow[], runs = 0): string => awayParts(rows, runs).map((p) => p.text).join(', ')

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }), day = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })
/** "yesterday 22:04": you left on another day more often than not. */
export function leftText(from: number, now: number): string {
  const name = from >= dayStart(now) ? 'today' : from >= dayStart(now, -1) ? 'yesterday' : day.format(from)
  return `${name} ${clock.format(from)}`
}
