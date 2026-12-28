import { describe, expect, it } from 'vitest'
import { aboutOf, isTicked, mailLink, messageText, pictureName, picksOf, plainMessage, readDrafts, replaced, swapped, tick, whatsappLink, type Version } from '../src/updateMessage'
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
  it('names projects only when there are several, puts what has none first, and leaves out empty sections', () => {
    expect(messageText(plainMessage(picks.filter((p) => p.group === 'done')), day, 'en')).toBe('Work update, Mon 28 Dec\n\nDone\n• Ticked\napi:\n• Search\napp:\n• Late badge')
    expect(messageText(plainMessage(picks.slice(0, 1)), day, 'ar')).toBe('تحديث العمل، الاثنين، 28 ديسمبر\n\nما تم إنجازه\n\u200F• Search')
  })
  it('a text too long for a link is left out whole, never cut', () => {
    expect(mailLink('T', 'a & b\nc')).toEqual({ href: 'mailto:?subject=T&body=a%20%26%20b%0D%0Ac', full: true })
    expect(mailLink('T', 'م'.repeat(400))).toEqual({ href: 'mailto:?subject=T', full: false })
    expect(mailLink('T', 'م'.repeat(400), true).full).toBe(true)
    expect(whatsappLink('م'.repeat(400)).full).toBe(true)
    expect(whatsappLink('م'.repeat(2000))).toEqual({ href: 'https://wa.me/', full: false })
  })
  it('half an emoji does not stop the links', () => {
    expect(messageText({ done: [{ project: '', points: ['cut \ud83d'] }], doing: [], next: [] }, day, 'en')).toMatch(/cut $/)
    expect(mailLink('T', 'a\ud83d').href).toBe('mailto:?subject=T&body=a')
    expect(whatsappLink('🙂\ud83d').href).toBe('https://wa.me/?text=%F0%9F%99%82')
  })
  it('a project always left out stays out of other periods when one of its items is ticked', () => {
    const p = picks[0], today = { off: [], on: [], out: [] }, week = { off: [], on: [], out: [] }
    expect([isTicked(p, false, today), isTicked(p, true, today)]).toEqual([true, false])
    tick(p, true, today, true)
    expect([isTicked(p, true, today), isTicked(p, true, week)]).toEqual([true, false])
    tick(p, false, week, false)
    expect([isTicked(p, false, week), isTicked(p, false, today)]).toEqual([false, true])
  })
  it('unticking wins over an older tick, whichever way the project was left out', () => {
    const p = picks[0], t = { off: [], on: [], out: [] }
    tick(p, true, t, true); tick(p, false, t, true); tick(p, false, t, false)
    expect([isTicked(p, false, t), isTicked(p, true, t)]).toEqual([false, false])
  })
  it('a project Claude says nothing about is named, and not counted as told', () => {
    expect(aboutOf({ done: [{ project: 'app', points: ['x'] }], doing: [], next: [] }, picks.slice(0, 2))).toEqual({ about: ['app'], skipped: ['api'] })
  })
  it('every replaced text can come back; an empty one is not kept', () => {
    const v = (text: string): Version => ({ text, about: [], skipped: [], items: '', plain: false })
    let t = replaced(replaced(replaced(undefined, v('a')), v('b')), v('c'))
    const seen = [t.text]; for (let i = 0; i < 3; i++) { t = swapped(t); seen.push(t.text) }
    expect(seen).toEqual(['c', 'b', 'a', 'c'])
    expect(replaced({ ...t, text: ' ' }, v('d')).before.map((x) => x.text)).toEqual(t.before.map((x) => x.text))
  })
  it('damaged drafts are left out, good ones stay', () => {
    const good = { off: [], on: ['k'], out: [], texts: { en: replaced(undefined, { text: 'a', about: [], skipped: [], items: '', plain: false }) } }
    expect(readDrafts(JSON.stringify({ good, a: {}, b: null, c: { off: [], on: [], out: [], texts: { en: { text: 1 } } } }))).toEqual({ good })
    expect([readDrafts('null'), readDrafts('{'), readDrafts(null)]).toEqual([{}, {}, {}])
  })
  it('picture names', () => {
    expect(pictureName(2, 'After: قائمة الطلبات!', 'image/jpeg')).toBe('2-after-قائمة-الطلبات.jpg')
    expect(pictureName(1, '../..', 'image/png')).toBe('1-picture.png')
  })
})
