import { describe, expect, it } from 'vitest'
import { mailLink, messageText, pictureName, picksOf, plainMessage, whatsappLink } from '../src/updateMessage'
import type { Change, Todo } from '../src/types'

const at = new Date(2026, 11, 28).getTime(), day = { from: at, to: at + 86_400_000 }
const change = (project: string, title: string): Change => ({ project, url: project + title, number: 1, title, branch: 'b', mergedAt: at, pictures: [] })
const todo = (id: string, title: string): Todo => ({ id, title, note: 'private note', repo: null, createdAt: 1, doneAt: null })
const work = { id: 'w', repo: '/r/tools', title: 'look into it', branches: [], hours: [1] }
const groups = picksOf({ changes: [change('h/a/app', 'fix(x): late badge'), change('h/a/api', 'feat: search')], errors: [], work: [] }, [todo('t', 'Ticked')], [], [work], [todo('n', 'Pay the invoice')])
const picks = groups.flatMap((g) => g.picks)

describe('update message', () => {
  it('only merged work is ticked from the start; a note never comes along', () => {
    expect(picks.filter((p) => p.on).map((p) => p.title)).toEqual(['Search', 'Late badge'])
    expect(picks.filter((p) => !p.on).map((p) => [p.group, p.title])).toEqual([['done', 'Ticked'], ['doing', 'look into it'], ['next', 'Pay the invoice']])
    expect(JSON.stringify(picks)).not.toContain('private note')
  })
  it('names projects only when there are several, and leaves out empty sections', () => {
    expect(messageText(plainMessage(picks.filter((p) => p.group === 'done')), day, 'en')).toBe('Work update, Mon 28 Dec\n\nDone\napi:\n• Search\napp:\n• Late badge\n• Ticked')
    expect(messageText(plainMessage(picks.slice(0, 1)), day, 'ar')).toBe('تحديث العمل، الاثنين، 28 ديسمبر\n\nما تم إنجازه\n\u200F• Search')
  })
  it('a text too long for a link is left out whole, never cut', () => {
    expect(mailLink('T', 'a & b\nc')).toEqual({ href: 'mailto:?subject=T&body=a%20%26%20b%0D%0Ac', full: true })
    expect(mailLink('T', 'م'.repeat(400))).toEqual({ href: 'mailto:?subject=T', full: false })
    expect(whatsappLink('م'.repeat(400)).full).toBe(true)
    expect(whatsappLink('م'.repeat(2000))).toEqual({ href: 'https://wa.me/', full: false })
  })
  it('picture names', () => {
    expect(pictureName(2, 'After: قائمة الطلبات!', 'image/jpeg')).toBe('2-after-قائمة-الطلبات.jpg')
    expect(pictureName(1, '../..', 'image/png')).toBe('1-picture.png')
  })
})
