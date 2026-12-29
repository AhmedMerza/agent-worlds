import { describe, expect, it } from 'vitest'
import { awayRows, awayRuns, awayText, leftText } from '../src/away'
import type { Run, Session } from '../src/types'

const HOUR = 3600_000, FROM = 1000 * HOUR + 20 * 60_000, TO = FROM + 9 * HOUR
const work = (id: string, hours: number[]) => ({ id, repo: '/r/shop', title: `Work ${id}`, branches: [], hours })
const s = (id: string, o: Partial<Session>): Session => ({ id, repo: '/r/shop', repoName: 'shop', state: 'idle', label: id, task: null, now: '', card: null, waitingSince: null, updatedAt: FROM - HOUR, startedAt: 0, parent: null, ...o } as Session)
const done = (summary: string) => ({ kind: 'done', summary } as const)
const rows = (list: Session[], w = [] as ReturnType<typeof work>[]) => awayRows(list, { from: FROM, to: TO, seen: false, work: w })

describe('awayRows', () => {
  it('puts errors first, then what waits for you, finished and working sessions', () => {
    const r = rows([
      s('busy', { state: 'working', now: 'Editing', updatedAt: TO - 1 }),
      s('fin', { state: 'done', card: done('All green'), updatedAt: FROM + HOUR }),
      s('bad', { state: 'error', card: { kind: 'error', summary: 'It broke' }, waitingSince: FROM + HOUR }),
      s('ask', { state: 'waiting', card: { kind: 'asking', summary: 'Which one?' }, waitingSince: FROM + 2 * HOUR }),
    ])
    expect(r.rows.map((x) => [x.key, x.group, x.text])).toEqual([['bad', 'failed', 'It broke'], ['ask', 'ask', 'Which one?'], ['fin', 'done', 'All green'], ['busy', 'working', 'Editing']])
    expect(awayText(r.rows)).toBe('1 stopped with an error, 1 waits for your answer, 1 finished')
  })
  it('counts what already waited when you left, and leaves out what finished before', () => {
    const r = rows([s('old', { state: 'waiting', card: { kind: 'asking', summary: '?' }, waitingSince: FROM - 1 }), s('fin', { state: 'done', card: done('x'), updatedAt: FROM - 1 }), s('idle', {})])
    expect(r).toEqual({ rows: [], before: 1 })
  })
  it('tells a worker only when it asks you itself', () => {
    const r = rows([s('w1', { parent: 'lead', state: 'done', card: done('x'), updatedAt: TO - 1 }), s('w2', { parent: 'lead', state: 'waiting', card: { kind: 'asking', summary: '?' }, waitingSince: TO - 1 })])
    expect(r.rows.map((x) => x.key)).toEqual(['w2'])
  })
  it('keeps work of sessions that ended, but not from the hour you left in', () => {
    const r = rows([s('open', {}), s('restarted', { stateAt: TO - 1 })], [work('gone', [1003]), work('before', [1000]), work('open', [1002]), work('restarted', [1000])])
    expect(r.rows.map((x) => [x.key, x.id, x.group])).toEqual([['open', 'open', 'other'], ['gone', null, 'other']])
    expect(awayText(r.rows)).toBe('2 sessions worked')
  })
  it('uses a catch-up written since you left, never an older or outdated one', () => {
    const o = { state: 'done', card: done('Last message'), updatedAt: TO - 1, catchup: { asked: '', did: 'Short story', needs: null } } as const
    const text = (x: Partial<Session>) => rows([s('a', { ...o, ...x })]).rows[0].text
    expect(text({ catchupAt: TO })).toBe('Short story')
    expect(text({ catchupAt: FROM - 1 })).toBe('Last message')
    expect(text({ catchupAt: TO, catchupStale: true })).toBe('Last message')
  })
  it('goes by when the state changed: a later update of an old session is no news', () => {
    const old = { stateAt: FROM - 1, updatedAt: TO - 1 }
    const r = rows([s('d', { ...old, state: 'done', card: done('x') }), s('e', { ...old, state: 'error', card: { kind: 'error', summary: 'x' } }), s('i', old)], [work('i', [1000])])
    expect(r).toEqual({ rows: [], before: 1 })
  })
  it('leaves out what came after you were back, but not what was running then', () => {
    const after = { stateAt: TO, updatedAt: TO }
    const r = rows([s('ask', { state: 'waiting', card: { kind: 'asking', summary: '?' }, waitingSince: TO }), s('new', { ...after, state: 'done', card: done('x') }), s('ran', { ...after, state: 'done', card: done('y') }), s('started', { state: 'working', startedAt: TO })], [work('ran', [1003])])
    expect(r).toMatchObject({ rows: [{ key: 'ran', group: 'done' }], before: 0 })
  })
  it('lists a session that asks in its terminal only', () => {
    expect(rows([s('t', { state: 'waiting', waitingSince: FROM + HOUR })]).rows[0]).toMatchObject({ group: 'ask', text: 'Asks you something in its terminal' })
  })
  it('keeps what was listed: a worker you answered, a session that asks or stops after you are back', () => {
    const list = [s('w', { parent: 'lead', state: 'working', now: 'Going on', stateAt: TO + 1 })], away = { from: FROM, to: TO, seen: false, work: [] }
    expect(awayRows(list, away).rows).toEqual([])
    expect(awayRows(list, away, new Set(['w'])).rows).toMatchObject([{ key: 'w', group: 'working' }])
    expect(awayRows([{ ...list[0], state: 'done', card: done('x') } as Session], away, new Set(['w'])).rows).toMatchObject([{ key: 'w', group: 'done' }])
    expect(awayRows([{ ...list[0], state: 'waiting', waitingSince: TO + 2 } as Session], away, new Set(['w'])).rows).toMatchObject([{ key: 'w', group: 'ask' }])
    expect(awayRows([s('m', { state: 'error', card: { kind: 'error', summary: 'x' }, stateAt: TO + 2 }), s('i', { stateAt: TO + 2 })], away, new Set(['m', 'i'])).rows).toMatchObject([{ key: 'm', group: 'failed' }, { key: 'i', group: 'other' }])
  })
  it('tells only runs held since you left; older ones are no news', () => {
    const run = (id: string, o: Partial<Run>) => ({ id, status: 'waiting', startedAt: 0, ...o } as Run)
    const r = awayRuns([run('old', { heldAt: FROM - 1 }), run('new', { heldAt: FROM + 1 }), run('later', { heldAt: TO }), run('olderServer', {})], { from: FROM, to: TO, seen: false, work: [] })
    expect([r.rows.map((x) => x.id), r.before]).toEqual([['new'], 2])
  })
  it('names the day you left', () => {
    const now = new Date(2026, 11, 28, 8).getTime()
    expect([new Date(2026, 11, 28, 1, 5), new Date(2026, 11, 27, 22, 4), new Date(2026, 11, 24, 9)].map((d) => leftText(d.getTime(), now))).toEqual(['today 01:05', 'yesterday 22:04', 'Thursday 24 Dec 09:00'])
  })
})
