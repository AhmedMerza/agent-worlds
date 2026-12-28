import type { Session, Todo, UpdateMessage, Updates, Work } from './types'
import { byProject, periodText, plainTitle, type Period } from './updates'
import { baseName, nameOf } from './logic'

export type Lang = 'en' | 'ar'
export type Group = keyof UpdateMessage
/** One thing you can tell. on: ticked from the start. */
export interface Pick { key: string; group: Group; project: string; title: string; on: boolean; pictures: { alt: string; url: string }[] }
export interface PickGroup { key: string; group: Group; name: string; picks: Pick[] }

/** What you changed for one period. on: ticked by you; off: unticked by you; out: projects left out as a whole, with what is merged in them later. */
export interface Ticks { off: string[]; on: string[]; out: string[] }
/** out: its project is left out, so there only what you ticked yourself counts. */
export const isTicked = (p: Pick, out: boolean, t: Ticks) => (p.on && !out ? !t.off.includes(p.key) : t.on.includes(p.key))
export function tick(p: Pick, out: boolean, t: Ticks, on: boolean) {
  for (const l of [t.off, t.on]) { const at = l.indexOf(p.key); if (at >= 0) l.splice(at, 1) }
  if (on !== (p.on && !out)) (on ? t.on : t.off).push(p.key)
}

/** One writing. about: the projects in it; skipped: picked projects Claude said nothing about; items: what it was written from. */
export interface Version { text: string; about: string[]; skipped: string[]; items: string; plain: boolean }
/** One language's text, with the ones it replaced, the newest last. back: an earlier one was put back. */
export interface Text extends Version { before: Version[]; back: boolean }
export interface Draft extends Ticks { texts: Partial<Record<Lang, Text>> }
const versionOf = ({ text, about, skipped, items, plain }: Version): Version => ({ text, about, skipped, items, plain })
/** A new writing in place of `was`, which is kept. */
export const replaced = (was: Text | undefined, v: Version): Text => ({ ...v, back: false, before: was ? [...was.before, ...(was.text.trim() ? [versionOf(was)] : [])].slice(-10) : [] })
/** The newest earlier text comes back, and this one goes to the end of the line: pressing on shows them all. */
export const swapped = (t: Text): Text => ({ ...t.before[t.before.length - 1], back: true, before: [...(t.text.trim() ? [versionOf(t)] : []), ...t.before.slice(0, -1)] })
/** Drafts as this tab stored them; a damaged one is left out. */
export function readDrafts(raw: string | null): Record<string, Draft> {
  const list = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === 'string')
  const version = (v: Version) => !!v && typeof v.text === 'string' && typeof v.items === 'string' && list(v.about) && list(v.skipped)
  try {
    return Object.fromEntries(Object.entries(JSON.parse(raw ?? '{}') as Record<string, Draft>).filter(([, d]) => d && list(d.off) && list(d.on) && list(d.out) && d.texts && typeof d.texts === 'object'
      && Object.values(d.texts).every((t) => version(t) && Array.isArray(t.before) && t.before.every(version))))
  } catch { return {} }
}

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
/** Half an emoji, left by a cut title: a link can't be made of it. */
const whole = (s: string) => s.replace(/\p{Surrogate}/gu, '')
/** Plain text: it has to read the same in an email and in WhatsApp. A project is named only when there are several; what belongs to none comes first, so it is not read as part of one. */
export function messageText(m: UpdateMessage, p: Period, lang: Lang): string {
  const groups = (['done', 'doing', 'next'] as const).filter((g) => m[g].length)
  const named = new Set(groups.flatMap((g) => m[g].map((x) => x.project))).size > 1
  return whole([titleText(p, lang), ...groups.map((g) => [HEADS[lang][g], ...[...m[g]].sort((a, b) => Number(!!a.project) - Number(!!b.project)).flatMap((x) => [...(named && x.project ? [`${lang === 'ar' ? RLM : ''}${x.project}:`] : []), ...x.points.map((t) => `${lang === 'ar' ? RLM : ''}• ${t}`)])].join('\n'))].join('\n\n'))
}

/** The projects a message is about, and the picked ones it says nothing about in their section. */
export function aboutOf(m: UpdateMessage, picks: Pick[]): { about: string[]; skipped: string[] } {
  const once = (l: string[]) => [...new Set(l)]
  return { about: once(Object.values(m).flat().map((x) => x.project).filter(Boolean)), skipped: once(picks.filter((p) => !m[p.group].some((x) => x.project === p.project)).map((p) => p.project || 'what has no project')) }
}

/** A link can carry only so much text: past this some mail programs on a computer and browsers cut it or open nothing. Phones take more. */
const LINK_MAX = 1900, PHONE_LINK_MAX = 8000, WHATSAPP_MAX = 6000
/** full: the whole text is in the link. When not, it has to be pasted. */
export function mailLink(title: string, text: string, phone = false): { href: string; full: boolean } {
  const href = `mailto:?subject=${encodeURIComponent(title)}`, body = `&body=${encodeURIComponent(whole(text).replace(/\r?\n/g, '\r\n'))}`
  return href.length + body.length <= (phone ? PHONE_LINK_MAX : LINK_MAX) ? { href: href + body, full: true } : { href, full: false }
}
export function whatsappLink(text: string): { href: string; full: boolean } {
  const href = `https://wa.me/?text=${encodeURIComponent(whole(text))}`
  return href.length <= WHATSAPP_MAX ? { href, full: true } : { href: 'https://wa.me/', full: false }
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/heic': 'heic', 'image/heif': 'heif', 'image/avif': 'avif', 'image/bmp': 'bmp' }
/** `2-after.png`: in the order you picked them, named by what they show. */
export const pictureName = (n: number, alt: string, type: string): string => `${n}-${alt.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'picture'}.${EXT[type] ?? 'png'}`
