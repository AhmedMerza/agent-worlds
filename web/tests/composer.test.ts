import { describe, expect, it } from 'vitest'
import { chatRows, commandQuery, matchCommands, splitUploads, withFiles } from '../src/logic'
import type { Command } from '../src/types'
import { mk } from './helpers'

const P = '/home/me/.config/agent-worlds/uploads/1766900000000-0a1b2c3d.jpg', V = P.replace('.jpg', '.mp4')

describe('attached files in a message', () => {
  it('go after the text and come back out of it', () => {
    const m = withFiles('look at this', [P, V])
    expect(m).toBe(`look at this\n${P}\n${V}`)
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
