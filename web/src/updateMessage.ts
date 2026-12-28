import type { Session, Todo, UpdateMessage, Updates, Work } from './types'
import { byProject, periodText, plainTitle, type Period } from './updates'
import { baseName, nameOf } from './logic'

export type Lang = 'en' | 'ar'
export type Group = keyof UpdateMessage
/** One thing you can tell. on: ticked from the start. */
export interface Pick { key: string; group: Group; project: string; title: string; on: boolean; pictures: { alt: string; url: string }[] }
export interface PickGroup { key: string; group: Group; name: string; picks: Pick[] }

/** Merged work is ticked. Sessions and your own list may be private: you add those yourself. */
export function picksOf(data: Updates, ticked: Todo[], doing: Session[], others: Work[], next: Todo[]): PickGroup[] {
  const todo = (group: Group) => (t: Todo): Pick => ({ key: `todo:${t.id}`, group, project: t.repo ? baseName(t.repo) : '', title: t.title, on: false, pictures: [] })
  return [
    ...byProject(data.changes).map((g): PickGroup => ({ key: g.project, group: 'done', name: g.name, picks: g.changes.map((c) => ({ key: c.url, group: 'done', project: g.name, title: plainTitle(c.title).text, on: true, pictures: c.pictures })) })),
    { key: 'ticked', group: 'done' as const, name: 'To-dos you ticked off', picks: ticked.map(todo('done')) },
    { key: 'doing', group: 'doing' as const, name: 'Sessions', picks: [
      ...doing.map((s): Pick => ({ key: `work:${s.id}`, group: 'doing', project: s.repoName, title: nameOf(s), on: false, pictures: [] })),
      ...others.map((w): Pick => ({ key: `work:${w.id}`, group: 'doing', project: baseName(w.repo), title: w.title, on: false, pictures: [] })),
    ].filter((p, i, all) => all.findIndex((x) => x.key === p.key) === i) },
    { key: 'next', group: 'next' as const, name: 'Open to-dos', picks: next.map(todo('next')) },
  ].filter((g) => g.picks.length)
}

/** The picked titles as they are: what you get when Claude can't be asked. */
export function plainMessage(picks: Pick[]): UpdateMessage {
  const out: UpdateMessage = { done: [], doing: [], next: [] }
  for (const p of picks) {
    const same = out[p.group].find((x) => x.project === p.project)
    if (same) same.points.push(p.title); else out[p.group].push({ project: p.project, points: [p.title] })
  }
  return out
}

const HEADS: Record<Lang, Record<Group | 'title', string>> = {
  en: { title: 'Work update', done: 'Done', doing: 'In progress', next: 'Next' },
  ar: { title: 'تحديث العمل', done: 'ما تم إنجازه', doing: 'قيد العمل', next: 'التالي' },
}
const arDay = new Intl.DateTimeFormat('ar-u-nu-latn-ca-gregory', { weekday: 'long', day: 'numeric', month: 'long' })
export function titleText(p: Period, lang: Lang): string {
  if (lang === 'en') return `${HEADS.en.title}, ${periodText(p)}`
  const a = arDay.format(p.from), b = arDay.format(p.to - 1)
  return `${HEADS.ar.title}، ${a === b ? a : `${a} إلى ${b}`}`
}
/** Keeps a line that starts with an English name on the right in an Arabic message, in WhatsApp and email too. */
const RLM = '\u200F'
/** Plain text: it has to read the same in an email and in WhatsApp. A project is named only when there are several. */
export function messageText(m: UpdateMessage, p: Period, lang: Lang): string {
  const groups = (['done', 'doing', 'next'] as const).filter((g) => m[g].length)
  const named = new Set(groups.flatMap((g) => m[g].map((x) => x.project))).size > 1
  return [titleText(p, lang), ...groups.map((g) => [HEADS[lang][g], ...m[g].flatMap((x) => [...(named && x.project ? [`${lang === 'ar' ? RLM : ''}${x.project}:`] : []), ...x.points.map((t) => `${lang === 'ar' ? RLM : ''}• ${t}`)])].join('\n'))].join('\n\n')
}

/** A link can carry only so much text: past this some mail programs and browsers cut it or open nothing. */
const LINK_MAX = 1900, WHATSAPP_MAX = 6000
/** full: the whole text is in the link. When not, it has to be pasted. */
export function mailLink(title: string, text: string): { href: string; full: boolean } {
  const href = `mailto:?subject=${encodeURIComponent(title)}`, body = `&body=${encodeURIComponent(text.replace(/\r?\n/g, '\r\n'))}`
  return href.length + body.length <= LINK_MAX ? { href: href + body, full: true } : { href, full: false }
}
export function whatsappLink(text: string): { href: string; full: boolean } {
  const href = `https://wa.me/?text=${encodeURIComponent(text)}`
  return href.length <= WHATSAPP_MAX ? { href, full: true } : { href: 'https://wa.me/', full: false }
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' }
/** `2-after.png`: in the order you picked them, named by what they show. */
export const pictureName = (n: number, alt: string, type: string): string => `${n}-${alt.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'picture'}.${EXT[type] ?? 'png'}`
