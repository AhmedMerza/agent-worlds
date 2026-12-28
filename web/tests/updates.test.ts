import { describe, expect, it } from 'vitest'
import { byProject, dateValue, doneTodos, openTodos, otherWork, periodOf, plainTitle } from '../src/updates'
import { applyMessage, newState } from '../src/store'
import type { Change, Todo } from '../src/types'

const now = new Date(2026, 11, 30, 15, 0).getTime() // a Wednesday
const change = (project: string, url: string): Change => ({ project, url, number: 1, title: 't', branch: 'b', mergedAt: now, pictures: [] })
const todo = (o: Partial<Todo>): Todo => ({ id: 'a', title: 'a', note: '', repo: null, createdAt: 1, doneAt: null, ...o })
const days = (id: Parameters<typeof periodOf>[0], a?: string, b?: string) => { const p = periodOf(id, now, a, b); return p && [dateValue(p.from), dateValue(p.to - 1)] }

describe('updates', () => {
  it('periods: whole days here, weeks from Sunday, picked dates include the last one', () => {
    expect(days('today')).toEqual(['2026-12-30', '2026-12-30'])
    expect(days('yesterday')).toEqual(['2026-12-29', '2026-12-29'])
    expect(days('week')).toEqual(['2026-12-27', '2027-01-02'])
    expect(days('last-week')).toEqual(['2026-12-20', '2026-12-26'])
    expect(days('dates', '2026-12-01', '2026-12-05')).toEqual(['2026-12-01', '2026-12-05'])
    expect(days('dates', '2026-12-05', '2026-12-01')).toBeNull()
    expect(days('dates', '', '2026-12-01')).toBeNull()
    expect(days('dates', '2024-01-01', '2026-12-01')).toBeNull()
  })

  it('plainTitle: drops the commit prefix, keeps every other title', () => {
    expect(plainTitle('fix(orders)!: the badge is late')).toEqual({ kind: 'Fix', text: 'The badge is late' })
    expect(plainTitle('feat: شاشة جديدة')).toEqual({ kind: 'New', text: 'شاشة جديدة' })
    expect(plainTitle('chore(ci): faster')).toEqual({ kind: null, text: 'Faster' })
    expect(plainTitle('Phone: a bottom bar')).toEqual({ kind: null, text: 'Phone: a bottom bar' })
    expect(plainTitle('fix:')).toEqual({ kind: null, text: 'fix:' })
  })

  it('byProject: busiest first; the owner shows only when two share a name', () => {
    const g = byProject([change('h/a/app', '1'), change('h/b/app', '2'), change('h/b/app', '3'), change('h/a/api', '4')])
    expect(g.map((x) => [x.name, x.changes.length])).toEqual([['b/app', 2], ['a/app', 1], ['api', 1]])
  })

  it('to-dos: one ticked by a listed pull request is not told twice', () => {
    const p = periodOf('today', now)!
    const list = [todo({ id: 'by-pr', doneAt: now, doneBy: 'u' }), todo({ id: 'by-hand', doneAt: now }), todo({ id: 'old', doneAt: p.from - 1 }), todo({ id: 'open' }), todo({ id: 'new', createdAt: 2 })]
    expect(doneTodos(list, p, [change('p', 'u')]).map((t) => t.id)).toEqual(['by-hand'])
    expect(openTodos(list).map((t) => t.id)).toEqual(['new', 'open'])
  })

  it('otherWork: a session Now lists is left out today, but still told for yesterday; a resting one is told', () => {
    const work = [{ id: 's', repo: '/r', title: 't', branches: [], hours: [1] }]
    const open = new Set(['s'])
    expect(otherWork(work, open, periodOf('today', now)!, now)).toEqual([])
    expect(otherWork(work, open, periodOf('yesterday', now)!, now)).toHaveLength(1)
    expect(otherWork(work, new Set(), periodOf('today', now)!, now)).toHaveLength(1)
  })

  it('store: to-dos come with the snapshot and change live', () => {
    const st = newState()
    applyMessage(st, { type: 'snapshot', worlds: [], sessions: [], todos: [todo({})] })
    applyMessage(st, { type: 'todo', todo: todo({ id: 'b' }) })
    applyMessage(st, { type: 'todo-removed', id: 'a' })
    expect(Object.keys(st.todos)).toEqual(['b'])
  })
})
