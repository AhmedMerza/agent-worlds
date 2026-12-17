import { describe, expect, it } from 'vitest'
import { assignZones, zoneOf, slotPos, walkPos, retarget, capacity, ZONE_X, WALK_MS, pauseWalker } from '../src/zones'
import { mk, perm } from './helpers'

describe('zones', () => {
  it('maps states to zones', () => {
    expect(['working', 'idle', 'waiting', 'done', 'error'].map((s) => zoneOf(s as never))).toEqual(['desks', 'lounge', 'help', 'lounge', 'help'])
  })
  it('keeps slot order stable by start time, whatever the state changes', () => {
    const a = mk('a', { startedAt: 3 }), b = mk('b', { startedAt: 1 }), c = mk('c', { startedAt: 2 })
    expect(assignZones([a, b, c]).desks.map((s) => s.id)).toEqual(['b', 'c', 'a'])
    // c starts waiting: the others keep their relative order, nobody shuffles
    const c2 = mk('c', { startedAt: 2, state: 'waiting', card: perm })
    const z = assignZones([a, b, c2])
    expect(z.desks.map((s) => s.id)).toEqual(['b', 'a'])
    expect(z.help.map((s) => s.id)).toEqual(['c'])
    // a joins help later: ordered by start time, not by who arrived last
    expect(assignZones([mk('a', { startedAt: 3, state: 'error' }), c2]).help.map((s) => s.id)).toEqual(['c', 'a'])
    // a finished turn rests in the lounge, not at the help desk
    expect(assignZones([mk('a', { startedAt: 3, state: 'done' }), c2]).lounge.map((s) => s.id)).toEqual(['a'])
  })
  it('gives the selected session a seat when its zone is full', () => {
    const all = Array.from({ length: capacity('desks') + 1 }, (_, i) => mk('s' + i, { startedAt: i }))
    const last = all[all.length - 1].id
    expect(assignZones(all).desks.slice(0, capacity('desks')).map((s) => s.id)).not.toContain(last)
    const seated = assignZones(all, new Set(), last).desks.slice(0, capacity('desks')).map((s) => s.id)
    expect(seated).toContain(last)
    expect(seated.slice(0, -1)).toEqual(all.slice(0, capacity('desks') - 1).map((s) => s.id)) // nobody else moves
  })
  it('ties break by id', () => {
    expect(assignZones([mk('z'), mk('m')]).desks.map((s) => s.id)).toEqual(['m', 'z'])
  })
  it('a session back from the help desk takes the last desk and nobody else moves', () => {
    const arrivals = new Set<string>()
    const b = mk('b', { startedAt: 2 }), c = mk('c', { startedAt: 3 })
    // first frame: desks already occupied keep start-time order
    expect(assignZones([mk('a', { startedAt: 1 }), b, c], arrivals).desks.map((s) => s.id)).toEqual(['a', 'b', 'c'])
    expect(assignZones([mk('a', { startedAt: 1, state: 'waiting', card: perm }), b, c], arrivals).desks.map((s) => s.id)).toEqual(['b', 'c'])
    const back = assignZones([mk('a', { startedAt: 1 }), b, c], arrivals)
    expect(back.desks.map((s) => s.id)).toEqual(['b', 'c', 'a'])
    expect(back.help).toEqual([])
  })
  it('slots stay inside their zone for 0-8 sessions and spacing shrinks', () => {
    for (const zone of ['lounge', 'desks', 'help'] as const) {
      for (let n = 1; n <= 8; n++) {
        const xs = Array.from({ length: Math.min(n, capacity(zone)) }, (_, i) => slotPos(zone, i, n).x)
        for (const x of xs) { expect(x).toBeGreaterThan(ZONE_X[zone][0]); expect(x).toBeLessThan(ZONE_X[zone][1]) }
        expect(new Set(Array.from({ length: Math.min(n, capacity(zone)) }, (_, i) => slotPos(zone, i, n).x + ',' + slotPos(zone, i, n).top)).size).toBe(Math.min(n, capacity(zone)))
      }
    }
    expect(slotPos('desks', 0, 4).x - 0).toBeLessThan(slotPos('desks', 0, 1).x)
  })
  it('eight sessions fit a zone without a +N marker', () => {
    expect(capacity('lounge')).toBeGreaterThanOrEqual(8)
    expect(capacity('desks')).toBeGreaterThanOrEqual(8)
    expect(capacity('help')).toBeGreaterThanOrEqual(8)
  })
})

describe('walking', () => {
  const A = { x: 0, top: 0 }, B = { x: 100, top: 40 }
  it('interpolates from start to end over ~1s', () => {
    expect(walkPos(A, B, 0, false)).toMatchObject({ x: 0, top: 0, moving: true })
    const mid = walkPos(A, B, WALK_MS / 2, false)
    expect(mid.x).toBeCloseTo(50); expect(mid.top).toBeCloseTo(20)
    expect(walkPos(A, B, WALK_MS, false)).toEqual({ x: 100, top: 40, moving: false })
  })
  it('is instant with reduced motion', () => {
    expect(walkPos(A, B, 0, true)).toEqual({ x: 100, top: 40, moving: false })
  })
  it('retarget: first sight places without walking; a new target walks from where it is now', () => {
    const w0 = retarget(undefined, A, 0, false)
    expect(walkPos(w0.from, w0.to, 0, false).moving).toBe(false)
    const w1 = retarget(w0, B, 100, false)
    expect(w1.from).toEqual(A)
    const w2 = retarget(w1, { x: 0, top: 0 }, 100 + WALK_MS / 2, false) // changes its mind halfway
    expect(w2.from.x).toBeCloseTo(50)
    expect(retarget(w2, w2.to, 5000, false)).toBe(w2) // same target keeps the walker
  })
})

import { roomHeight, ROOM_H } from '../src/zones'
describe('roomHeight', () => {
  it('grows with the busiest zone and is bounded', () => {
    const one = roomHeight([mk('a')])
    const eight = roomHeight(Array.from({ length: 8 }, (_, i) => mk('s' + i)))
    expect(eight).toBeGreaterThan(one)
    expect(roomHeight([])).toBeGreaterThanOrEqual(150)
    expect(roomHeight(Array.from({ length: 30 }, (_, i) => mk('s' + i)))).toBeLessThanOrEqual(ROOM_H)
  })
})

describe('walking sprites', () => {
  it('a held walk resumes where it stopped', () => {
    const w = { from: { x: 0, top: 0 }, to: { x: 100, top: 0 }, start: 0 }
    const at = (t: number) => walkPos(w.from, w.to, t - w.start, false).x
    const before = at(400)
    pauseWalker(w, 300)
    expect(at(700)).toBeCloseTo(before)
  })
})

import { look } from '../src/canvas'
describe('look', () => {
  it('gives every session a hair and skin colour, whatever its id hashes to', () => {
    for (let i = 0; i < 500; i++) { const l = look('session-' + i); expect(l.hair).toMatch(/^#/); expect(l.skin).toMatch(/^#/); expect(l.shirt).toMatch(/^#/) }
  })
})

import { zoneBounds, slotWidth, ROOM_W } from '../src/zones'
describe('zoneBounds', () => {
  const all = (b: ReturnType<typeof zoneBounds>) => [b.lounge, b.desks, b.help]
  it('keeps the quiet layout when no zone is crowded', () => {
    expect(zoneBounds({ lounge: 1, desks: 4, help: 1 })).toEqual(ZONE_X)
  })
  it('widens a crowded help desk so three name tags fit, taking room from quiet desks', () => {
    const b = zoneBounds({ lounge: 0, desks: 1, help: 3 })
    expect(slotWidth('help', 3, b)).toBeGreaterThanOrEqual(54)
    expect(slotWidth('help', 3, b)).toBeGreaterThan(slotWidth('help', 3))
  })
  it('always covers the room edge to edge with no gaps, however full', () => {
    for (const c of [{ lounge: 0, desks: 0, help: 0 }, { lounge: 9, desks: 8, help: 9 }, { lounge: 3, desks: 0, help: 3 }, { lounge: 2, desks: 8, help: 0 }]) {
      const b = zoneBounds(c)
      expect(b.lounge[0]).toBe(0); expect(b.help[1]).toBe(ROOM_W)
      expect(b.lounge[1]).toBe(b.desks[0]); expect(b.desks[1]).toBe(b.help[0])
      for (const [x0, x1] of all(b)) expect(x1 - x0).toBeGreaterThanOrEqual(100)
      for (const zone of ['lounge', 'desks', 'help'] as const) for (let i = 0; i < Math.min(c[zone], capacity(zone)); i++) {
        const x = slotPos(zone, i, c[zone], b).x
        expect(x).toBeGreaterThan(b[zone][0]); expect(x).toBeLessThan(b[zone][1])
      }
    }
  })
})
