import { describe, expect, it } from 'vitest'
import { canFile, clock, heardText, inbox, latest, recordingName, repoOptions, stageText, waitingCount } from '../src/captures'
import { applyMessage, newState } from '../src/store'
import type { Capture, CaptureItem } from '../src/types'

const item = (id: string, status: CaptureItem['status'], repo: string | null = '/r/a'): CaptureItem => ({ id, title: id, body: '', repo, status })
const cap = (id: string, createdAt: number, status: Capture['status'], items: CaptureItem[] = []): Capture => ({ id, createdAt, status, attempts: 1, hasTranscript: true, items })

describe('captures', () => {
  const all = {
    old: cap('old', 1, 'ready', [item('o1', 'pending'), item('o2', 'filed')]),
    new: cap('new', 2, 'ready', [item('n1', 'check'), item('n2', 'dropped'), item('n3', 'filing')]),
    busy: cap('busy', 3, 'transcribing'),
    bad: cap('bad', 4, 'failed'),
  }

  it('inbox: open items of finished captures, newest first, one capture left out on request', () => {
    expect(inbox(all).map((r) => r.item.id)).toEqual(['n1', 'n3', 'o1'])
    expect(inbox(all, 'new').map((r) => r.item.id)).toEqual(['o1'])
  })

  it('waitingCount: pending and check items plus failed recordings; filing is not waiting on you', () => {
    expect(waitingCount(all)).toBe(3)
    expect(waitingCount({})).toBe(0)
  })

  it('canFile: only a pending item with a repo of a world', () => {
    expect(canFile(item('a', 'pending'), ['/r/a'])).toBe(true)
    expect(canFile(item('a', 'pending', null), ['/r/a'])).toBe(false)
    expect(canFile(item('a', 'pending', '/gone'), ['/r/a'])).toBe(false)
    expect(canFile(item('a', 'check'), ['/r/a'])).toBe(false)
  })

  it('repoOptions: one per repo, world added only when folder names clash', () => {
    const w = (id: string, repos: string[]) => ({ id, name: id.toUpperCase(), color: '#000000', repos })
    expect(repoOptions([w('x', ['/a/api', '/a/web']), w('y', ['/b/api', '/a/web'])])).toEqual([
      { path: '/a/api', label: 'api (X)' }, { path: '/b/api', label: 'api (Y)' }, { path: '/a/web', label: 'web' },
    ])
  })

  it('recordingName follows the recorder type (Safari gives mp4)', () => {
    expect(recordingName('audio/webm;codecs=opus', 5)).toBe('capture-5.webm')
    expect(recordingName('audio/mp4', 5)).toBe('capture-5.m4a')
    expect(recordingName('audio/ogg', 5)).toBe('capture-5.ogg')
    expect(recordingName('', 5)).toBe('capture-5.webm')
  })

  it('stageText and clock', () => {
    expect(stageText(cap('a', 1, 'ready'))).toMatch(/Nothing to do/)
    expect(stageText(cap('a', 1, 'ready', [item('x', 'listed'), item('y', 'listed'), item('z', 'pending')]))).toBe('2 on your to-do list, 1 to review')
    expect(waitingCount({ a: cap('a', 1, 'ready', [item('x', 'listed')]) })).toBe(0)
    expect(stageText(all.old)).toBe('1 to review')
    expect(stageText({ ...all.bad, error: 'no python' })).toBe('Failed: no python')
    expect(clock(65_400)).toBe('1:05')
  })

  it('latest: one being worked on, else the last of today; an old, empty or failed one is not brought back', () => {
    expect(latest(all, 10)).toBe('busy')
    expect(latest({ old: all.old, new: all.new, bad: all.bad }, 10)).toBe('new')
    expect(latest({ old: all.old, none: cap('none', 5, 'ready') }, 10)).toBe('old')
    expect(latest({ old: all.old }, 2 * 24 * 3600_000)).toBeNull()
  })

  it('heardText: said once, when a recording finishes', () => {
    const done = cap('busy', 3, 'ready', [item('x', 'listed')])
    expect(heardText(all.busy, done)).toBe('Your recording: 1 on your to-do list. Open Capture to see it.')
    expect(heardText(done, done)).toBeNull()
    expect(heardText(undefined, done)).toBeNull()
    expect(heardText(all.busy, cap('busy', 3, 'extracting'))).toBeNull()
  })

  it('store: snapshot, capture and capture-removed messages', () => {
    const st = newState()
    applyMessage(st, { type: 'snapshot', worlds: [], sessions: [], captures: [all.old] })
    expect(Object.keys(st.captures)).toEqual(['old'])
    applyMessage(st, { type: 'capture', capture: all.new })
    applyMessage(st, { type: 'capture-removed', id: 'old' })
    expect(Object.keys(st.captures)).toEqual(['new'])
  })
})

describe('inbox keep', () => {
  it('keeps items you acted on while looking, whatever their status', () => {
    const c = { x: { id: 'x', createdAt: 1, status: 'ready' as const, attempts: 0, hasTranscript: true, items: [{ id: 'f', title: 'f', body: '', repo: '/r', status: 'filed' as const }, { id: 'p', title: 'p', body: '', repo: '/r', status: 'pending' as const }] } }
    expect(inbox(c).map((r) => r.item.id)).toEqual(['p'])
    expect(inbox(c, undefined, new Set(['f'])).map((r) => r.item.id)).toEqual(['f', 'p'])
  })
  it('lists what you filed from a recording of the last day, with its link, but not older ones', () => {
    const now = 10 * 24 * 3600_000
    const c = { x: { ...cap('x', now - 3600_000, 'ready', [item('f', 'filed'), item('d', 'dropped')]) }, y: cap('y', now - 2 * 24 * 3600_000, 'ready', [item('g', 'filed')]) }
    expect(inbox(c, undefined, undefined, now).map((r) => r.item.id)).toEqual(['f'])
  })
})
