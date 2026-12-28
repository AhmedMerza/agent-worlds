import { describe, expect, it } from 'vitest'
import { chatRows, commandQuery, matchCommands, splitUploads, stillWaiting, waitingFor, withFiles } from '../src/logic'
import type { Command, Turn } from '../src/types'
import { mk } from './helpers'

const P = '/home/me/.config/agent-worlds/uploads/1766900000000-0a1b2c3d.jpg', V = P.replace('.jpg', '.mp4')

describe('attached files in a message', () => {
  it('go after the text and come back out of it', () => {
    const m = withFiles('look at this', [P, V])
    expect(m).toBe(`look at this\n${P} ${V}`)
    expect(splitUploads(m)).toEqual({ text: 'look at this', files: [
      { kind: 'image', name: '1766900000000-0a1b2c3d.jpg', url: '/api/uploads/1766900000000-0a1b2c3d.jpg' },
      { kind: 'video', name: '1766900000000-0a1b2c3d.mp4', url: '/api/uploads/1766900000000-0a1b2c3d.mp4' },
    ] })
  })
  it('a photo alone never starts the message with "/", which an agent reads as a command', () => {
    expect(withFiles('', [P])[0]).not.toBe('/')
    expect(splitUploads(withFiles('', [P])).text).toBe('')
  })
  it('stay on the line of a command, as its arguments', () => expect(withFiles('/review this', [P])).toBe(`/review this ${P}`))
  it('leaves other paths and plain text alone', () => {
    for (const t of ['see /srv/uploads/report.jpg', 'Attached:', P.replace('.jpg', '.html')]) expect(splitUploads(t)).toEqual({ text: t, files: [] })
  })
  it('show as a word in the chats list, not as a path', () => {
    expect(chatRows([mk('a', { lastPrompt: `fix this ${P} and ${V}` })])[0].preview).toBe('fix this [photo] and [video]')
  })
})

describe('the "/" menu', () => {
  const c = (name: string, description = ''): Command => ({ name, description, from: 'yours' })
  it('opens on a leading slash and closes at the first space', () => {
    expect(['/', '/Com', '/compact ', 'a /b', '', '/a\n'].map(commandQuery)).toEqual(['', 'com', null, null, null, null])
  })
  it('puts names that start with the query first, then names and descriptions holding it', () => {
    const all = [c('/issue', 'claim it'), c('/re-claim'), c('$claim-all'), c('/claim'), c('/zzz')]
    expect(matchCommands(all, 'claim').map((x) => x.name)).toEqual(['/claim', '$claim-all', '/re-claim', '/issue'])
    expect(matchCommands(all, '')).toEqual(all)
  })
})

describe('messages the conversation does not show yet', () => {
  const you = (text: string): Turn => ({ who: 'you', text })
  it('keeps each one until it appears, also the same words sent again', () => {
    const before = [you('go')]
    const first = waitingFor('go', before, [], 0)
    const second = waitingFor('go', before, [first], 0)
    const other = waitingFor('/compact', before, [first, second], 0)
    const all = [first, second, other]
    expect(stillWaiting(all, before, true, 1)).toEqual(all)
    expect(stillWaiting(all, [...before, you('go')], true, 1)).toEqual([second, other])
    expect(stillWaiting(all, [...before, you('go'), you('go'), you('/compact')], true, 1)).toEqual([])
  })
  it('drops one the conversation has moved on past, and counts only what was said since', () => {
    const before = [you('continue'), { who: 'claude', text: 'ok' } as Turn]
    const w = [waitingFor('continue', before, [], 0)]
    expect(stillWaiting(w, before, true, 1)).toEqual(w)
    expect(stillWaiting(w, [...before.slice(1), you('continue')], true, 1)).toEqual([])
    expect(stillWaiting(w, [you('much later')], true, 1)).toEqual([])
  })
  it('does not show one as waiting for ever once the agent is idle', () => {
    const w = [waitingFor('/usage', [], [], 0)]
    expect(stillWaiting(w, [], true, 600_000)).toEqual(w)
    expect(stillWaiting(w, [], false, 60_000)).toEqual(w)
    expect(stillWaiting(w, [], false, 120_000)).toEqual([])
  })
})
