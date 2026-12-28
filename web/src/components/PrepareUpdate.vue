<script lang="ts">
import { reactive as keep, ref as keepRef, shallowReactive as keepShallow, watch as keepWatch } from 'vue'
import { readDrafts, type Draft, type Lang as L } from '../updateMessage'
interface Shot { key: string; src: string; alt: string; title: string; mine?: File }
interface Shots { added: Shot[]; files: Map<string, File | null> }
// What you picked and wrote for a period, kept in this tab: a phone drops a page in the background. Pictures are kept until a reload.
const DRAFTS = 'aw-update-drafts-2' // another shape needs another name
const drafts = keep<Record<string, Draft>>((() => { try { return readDrafts(sessionStorage.getItem(DRAFTS)) } catch { return {} } })())
keepWatch(drafts, () => { try { sessionStorage.setItem(DRAFTS, JSON.stringify(drafts)) } catch { /* full or private: this visit only */ } })
const kept: Record<string, Shots> = {}
const read = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const store = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* private window: this visit only */ } }
const lang = keepRef<L>((read('aw-update-lang') ?? navigator.language).startsWith('ar') ? 'ar' : 'en')
/** Projects you always leave out: of every period, until you tick the whole project. */
const LEFT = 'aw-update-left-out'
const readLeft = (): string[] => { try { const v = JSON.parse(read(LEFT) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [] } catch { return [] } }
const leftOut = keep(new Set(readLeft()))
// Another tab changed them: this one must not write its older list over it.
window.addEventListener('storage', (e) => { if (e.key === LEFT) { leftOut.clear(); for (const k of readLeft()) leftOut.add(k) } })
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { pictureSrc, showToast, writeUpdate } from '../store'
import { copyText } from '../clipboard'
import type { Period } from '../updates'
import { periodText } from '../updates'
import { aboutOf, isTicked, mailLink, messageText, pictureName, plainMessage, replaced, swapped, tick, titleText, whatsappLink, type Lang, type Pick, type PickGroup } from '../updateMessage'
import { enterRow, leaveRow, openOverlay, pop, slideIn } from '../motion'
import ImageViewer from './ImageViewer.vue'

/** Pick what to tell, let it be written in plain words, change it, and send it yourself. The slot picks the period. */
const props = defineProps<{ period: Period; ready: boolean; loading: boolean; error: string; groups: PickGroup[]; missing: string[] }>()
const emit = defineEmits<{ close: []; retry: [] }>()
const id = computed(() => `${props.period.from}-${props.period.to}`)
const draft = computed(() => { drafts[id.value] ??= { off: [], on: [], out: [], texts: {} }; return drafts[id.value] }) // read back: `??=` gives the plain object, whose changes nothing sees
/** As the period was when you came to it: rows must not move under your finger. */
const groups = shallowRef<PickGroup[]>([])
const asked = shallowRef<string[]>([])
function take() { groups.value = props.ready ? props.groups : []; asked.value = props.ready ? props.missing : [] }
watch([id, () => props.ready], take, { immediate: true })
/** Came in since: said, and shown when you ask. Sessions come and go, so they don't count. */
const newer = computed(() => { const have = new Set(all.value.map((p) => p.key)); return props.ready ? props.groups.flatMap((g) => g.picks).filter((p) => p.group !== 'doing' && !have.has(p.key)).length : 0 })
/** Of this list, not of a later answer. */
const unasked = computed(() => asked.value.filter((h) => newer.value || props.missing.includes(h)))
const all = computed(() => groups.value.flatMap((g) => g.picks))
watch(lang, (l) => store('aw-update-lang', l))
watch(leftOut, (s) => store(LEFT, JSON.stringify([...s])))

// ---- 1: items ----
const isAlways = (g: PickGroup) => g.picks[0].on && leftOut.has(g.key)
const isOut = (g: PickGroup) => g.picks[0].on && (leftOut.has(g.key) || draft.value.out.includes(g.key))
const isOn = (p: Pick, g: PickGroup) => isTicked(p, isOut(g), draft.value)
const set = (p: Pick, g: PickGroup) => tick(p, isOut(g), draft.value, !isOn(p, g))
const onIn = (g: PickGroup) => g.picks.filter((p) => isOn(p, g)).length
function setAll(g: PickGroup) {
  const on = onIn(g) < g.picks.length
  const out = draft.value.out.filter((k) => k !== g.key)
  if (on) leftOut.delete(g.key); else if (g.picks[0].on) out.push(g.key)
  draft.value.out = out
  for (const p of g.picks) tick(p, isOut(g), draft.value, on)
}
function always(g: PickGroup) { leftOut.add(g.key); for (const p of g.picks) tick(p, true, draft.value, false) }
const picked = computed(() => groups.value.flatMap((g) => g.picks.filter((p) => isOn(p, g))))
const SHORT = 12
const toggled = ref(new Set<string>())
/** A short list is open; a long one starts as counts. */
const isOpen = (g: PickGroup) => (all.value.length <= SHORT) !== toggled.value.has(g.key)
const toggle = (g: PickGroup) => { if (!toggled.value.delete(g.key)) toggled.value.add(g.key) }
const HEAD = { done: 'Done', doing: 'In progress', next: 'Next' } as const
const MAX = 500

// ---- 2: message, one for each language: changing the language never touches what you wrote ----
const LANGS: { id: Lang; name: string; own: string }[] = [{ id: 'en', name: 'English', own: 'English' }, { id: 'ar', name: 'Arabic', own: 'العربية' }]
const langName = computed(() => LANGS.find((l) => l.id === lang.value)!.name)
const other = computed(() => LANGS.find((l) => l.id !== lang.value && draft.value.texts[l.id]))
const now = computed(() => draft.value.texts[lang.value])
/** Narrow windows show one step at a time. */
const step = ref<1 | 2>(now.value ? 2 : 1)
const writing = ref(false), secs = ref(0)
const signature = computed(() => picked.value.map((p) => p.key).join('\n'))
const stale = computed(() => !!now.value && !writing.value && props.ready && now.value.items !== signature.value)
const cant = computed(() => writing.value || !props.ready || !picked.value.length || picked.value.length > MAX)
const writeLabel = computed(() => (writing.value ? 'Writing…' : !props.ready ? (props.loading ? 'Getting the items…' : 'Pick the days first') : !picked.value.length ? 'Tick at least one item' : `${now.value ? 'Write again' : 'Write'} in ${langName.value} from ${picked.value.length} ${picked.value.length === 1 ? 'item' : 'items'}`))
let clock: ReturnType<typeof setInterval> | undefined
let turn = 0
let asking: AbortController | undefined
/** Claude did not answer: the text you had is left alone. */
const failed = ref(false)
async function write() {
  if (cant.value) return
  const mine = ++turn, items = picked.value, l = lang.value, d = draft.value, from = signature.value, period = props.period
  writing.value = true; failed.value = false; secs.value = 0; go(2); keepFocus()
  asking = new AbortController()
  clock = setInterval(() => { secs.value++ }, 1000)
  const r = await writeUpdate(l, items.map(({ group, project, title }) => ({ group, project, title })), asking.signal)
  if (mine !== turn) return
  stop()
  const was = d.texts[l]
  keepFocus()
  if (!r.ok && was?.text.trim()) { failed.value = true; return }
  const m = r.ok ? r.data.message : plainMessage(items)
  d.texts[l] = replaced(was, { ...aboutOf(m, items), text: messageText(m, period, l), items: from, plain: !r.ok })
  void nextTick(() => { grow(); if (box.value) enterRow(box.value, () => {}) })
}
function stop() { clearInterval(clock); writing.value = false }
function cancel() { turn++; asking?.abort(); stop(); if (!now.value) go(1); keepFocus() }
function putBack() { failed.value = false; draft.value.texts[lang.value] = swapped(now.value!) }
/** The button you pressed can go away or be switched off: the keyboard then goes on from the message, or the items. */
function keepFocus() {
  void nextTick(() => {
    const a = document.activeElement as HTMLElement | null
    if (!a || a === document.body || a.matches(':disabled') || !a.getClientRects().length) root.value?.querySelector<HTMLElement>(step.value === 2 ? '#pu-message-h' : '#pu-items-h')?.focus({ preventScroll: true })
  })
}
const box = ref<HTMLTextAreaElement | null>(null)
/** As tall as its text: the page scrolls, not a box in it. */
function grow() { const b = box.value; if (b) { b.style.height = 'auto'; b.style.height = `${b.scrollHeight + 2}px` } }
watch(() => now.value?.text, () => void nextTick(grow))
watch(id, () => { if (writing.value) cancel(); failed.value = false; go(1) })
watch(lang, () => { failed.value = false })

// ---- pictures ----
const shotsOf = (k: string) => (kept[k] ??= { added: keepShallow([]), files: keepShallow(new Map()) })
const added = computed(() => shotsOf(id.value).added)
/** Loaded when ticked, not on Share: a browser opens its share list only right after a press. null: on its way. */
const picks = computed(() => shotsOf(id.value).files)
const offered = computed<Shot[]>(() => [...added.value, ...picked.value.flatMap((p) => p.pictures.map((x) => ({ key: x.url, src: pictureSrc(x.url), alt: x.alt, title: p.title })))]
  .filter((s, i, l) => l.findIndex((x) => x.key === s.key) === i))
const FEW = 6
const allShots = ref(false)
const shots = computed(() => (allShots.value ? offered.value : offered.value.filter((s, i) => i < FEW || picks.value.has(s.key))))
const bad = ref(new Set<string>())
const chosen = computed(() => offered.value.filter((s) => picks.value.has(s.key)))
const shotFiles = computed(() => chosen.value.map((s, i) => { const f = picks.value.get(s.key); return f && new File([f], pictureName(i + 1, s.alt, f.type), { type: f.type }) }).filter((f): f is File => !!f))
const loadingShots = computed(() => shotFiles.value.length < chosen.value.length)
async function choose(s: Shot, e?: Event) {
  const files = picks.value
  if (files.has(s.key)) { files.delete(s.key); return }
  if (e) pop((e.currentTarget as HTMLElement).querySelector('i'))
  if (s.mine) { files.set(s.key, s.mine); return }
  files.set(s.key, null); bad.value.delete(s.key)
  try {
    const r = await fetch(s.src)
    if (!r.ok) throw new Error(String(r.status))
    const b = await r.blob()
    if (files.has(s.key)) files.set(s.key, new File([b], 'picture', { type: b.type }))
  } catch { files.delete(s.key); bad.value.add(s.key) }
}
const retried = ref(new Set<string>())
function again(s: Shot) { retried.value.add(s.key); bad.value.delete(s.key) }
const fileIn = ref<HTMLInputElement | null>(null)
function add() {
  for (const f of Array.from(fileIn.value?.files ?? [])) {
    if (!f.type.startsWith('image/')) { showToast(`${f.name} is not a picture`); continue }
    const s: Shot = { key: URL.createObjectURL(f), src: '', alt: f.name.replace(/\.[^.]+$/, ''), title: 'Added by you', mine: f }
    s.src = s.key; added.value.unshift(s); void choose(s)
  }
  fileIn.value!.value = ''
}
function remove(s: Shot) {
  const at = added.value.findIndex((x) => x.key === s.key)
  if (at < 0) return // a second tap while it leaves
  picks.value.delete(s.key); added.value.splice(at, 1); URL.revokeObjectURL(s.key)
}
const viewing = ref<Shot | null>(null)

// ---- sending: always by you, in an app of yours ----
const text = computed(() => now.value?.text ?? '')
const nav = navigator as Partial<Navigator>
const touch = matchMedia('(pointer: coarse)').matches
const canShare = typeof nav.share === 'function'
const canPictures = computed(() => canShare && !!shotFiles.value.length && !!nav.canShare?.({ files: shotFiles.value }))
const mail = computed(() => mailLink(titleText(props.period, lang.value), text.value, touch))
const wa = computed(() => whatsappLink(text.value))
const copied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | undefined
async function copy() {
  if (!await copyText(text.value)) { showToast('This browser did not allow copying. Select the text and copy it.'); return }
  copied.value = true; clearTimeout(copiedTimer); copiedTimer = setTimeout(() => { copied.value = false }, 2000)
}
/** The text did not fit in the link: it goes on the clipboard, to paste there. */
function follow(full: boolean) { if (!full) void copyText(text.value).then((ok) => showToast(ok ? 'The message is too long for a link. It is copied: paste it there.' : 'The message is too long for a link. Copy it here and paste it there.')) }
async function share() {
  const withPictures = canPictures.value
  try { await navigator.share({ title: titleText(props.period, lang.value), text: text.value, ...(withPictures ? { files: shotFiles.value } : {}) }) }
  catch (e) { if ((e as Error).name !== 'AbortError') showToast('This device could not open its share list. Copy the text instead.') }
}
function download() {
  for (const f of shotFiles.value) {
    const a = document.createElement('a'), url = URL.createObjectURL(f)
    a.href = url; a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
  showToast(`${shotFiles.value.length === 1 ? 'The picture is' : `${shotFiles.value.length} pictures are`} in your downloads`)
}

// ---- the page: Back and Esc close it, not Updates under it ----
const root = ref<HTMLElement | null>(null)
const scroller = ref<HTMLElement | null>(null)
const backBtn = ref<HTMLButtonElement | null>(null)
const opener = document.activeElement as HTMLElement | null
let motion: ReturnType<typeof openOverlay> = null
let closing = false
const close = () => { if (!closing) { closing = true; history.back() } }
const entry = `${Date.now()}.${Math.random()}` // its own: other entries can carry an older one, as after a reload
const onPop = () => { closing = false; if (history.state?.awPrepare !== entry) emit('close') } // Back from a picture lands on this page's own entry
const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !viewing.value) { e.stopPropagation(); close() } }
function go(to: 1 | 2) {
  if (step.value === to) return
  step.value = to
  void nextTick(() => { scroller.value?.scrollTo(0, 0); grow(); if (narrow.matches) slideIn(root.value!.querySelectorAll(to === 2 ? '.pu-message' : '.pu-items'), to === 2 ? 1 : -1) })
}
const narrow = matchMedia('(max-width: 999px)')
let widths: ResizeObserver | undefined
onMounted(() => {
  history.pushState({ ...history.state, awPrepare: entry }, '')
  window.addEventListener('popstate', onPop); window.addEventListener('keydown', onKey, true)
  motion = openOverlay(root.value!, root.value!, null, narrow.matches, true)
  backBtn.value?.focus({ preventScroll: true })
  grow()
  let w = 0
  widths = new ResizeObserver(([e]) => { if (e.contentRect.width !== w) { w = e.contentRect.width; grow() } })
  widths.observe(scroller.value!)
})
onUnmounted(() => {
  turn++; asking?.abort(); clearInterval(clock); clearTimeout(copiedTimer); widths?.disconnect(); motion?.revert()
  window.removeEventListener('popstate', onPop); window.removeEventListener('keydown', onKey, true)
  if (history.state?.awPrepare === entry) history.back()
  opener?.focus?.({ preventScroll: true })
})
</script>

<template>
  <div ref="root" class="pu" role="dialog" aria-modal="true" aria-labelledby="pu-title">
    <header class="up-top" data-enter>
      <div class="pu-name"><h2 id="pu-title">Prepare update</h2><span class="pu-when">{{ periodText(period) }}</span></div>
      <button ref="backBtn" class="btn close" aria-label="Back to Updates" @click="close">Back<span class="pu-wide">&nbsp;to Updates</span></button>
    </header>

    <div ref="scroller" class="pu-body" :data-step="step">
      <section class="pu-items" aria-labelledby="pu-items-h" data-enter>
        <h3 id="pu-items-h" tabindex="-1">What to tell</h3>
        <div class="pu-period"><slot /></div>
        <p v-if="error" class="err" role="alert">{{ error }} <button class="linkbtn" @click="emit('retry')">Try again</button></p>
        <template v-else-if="loading && !ready"><p class="up-none" role="status">Asking what was done in these days…</p><div v-for="n in 3" :key="n" class="up-skeleton" aria-hidden="true" /></template>
        <p v-else-if="ready && !groups.length" class="up-none">Nothing to tell in this period.</p>
        <p v-else-if="ready" class="up-none">Merged work is ticked. Your sessions and to-dos are not, as they may be private. Claude writes the text from the titles you tick, and sees nothing else.</p>
        <p v-if="newer" class="todo-undo" role="status"><span>{{ newer }} new {{ newer === 1 ? 'item' : 'items' }} since this list was made.</span><button class="btn" @click="take">Show</button></p>
        <p v-if="ready && unasked.length" class="up-missing" role="alert"><span><b>{{ unasked.join(', ') }}</b> could not be asked, so its work is not in this list.</span></p>
        <template v-for="(g, n) in groups" :key="g.key">
          <h4 v-if="g.group !== groups[n - 1]?.group">{{ HEAD[g.group] }}</h4>
          <div class="up-project">
            <div class="pu-head">
              <label class="pu-check"><input type="checkbox" :checked="onIn(g) === g.picks.length" :indeterminate.prop="onIn(g) > 0 && onIn(g) < g.picks.length" :aria-label="`All of ${g.name}`" @change="setAll(g)"></label>
              <button class="up-fold" :aria-expanded="isOpen(g)" @click="toggle(g)"><span class="up-name"><b>{{ g.name }}</b><span dir="ltr">{{ onIn(g) }} of {{ g.picks.length }}</span></span></button>
            </div>
            <p v-if="isAlways(g)" class="pu-out">Always left out, until you tick the whole project.</p>
            <p v-else-if="isOut(g)" class="pu-out">Left out this time. <button class="linkbtn" @click="always(g)">Always leave it out</button></p>
            <ul v-if="isOpen(g)" class="pu-picks">
              <li v-for="p in g.picks" :key="p.key"><label class="pu-pick"><span class="pu-check"><input type="checkbox" :checked="isOn(p, g)" @change="set(p, g)"></span>
                <span class="up-main"><b dir="auto">{{ p.title }}</b><span v-if="g.group !== 'done' && p.project" class="up-sub">{{ p.project }}</span></span></label></li>
            </ul>
          </div>
        </template>
      </section>

      <section class="pu-message" aria-labelledby="pu-message-h" data-enter>
        <h3 id="pu-message-h" tabindex="-1">Message</h3>
        <div class="pu-ask">
          <div class="pu-lang" role="group" aria-label="Language of the message">
            <button v-for="l in LANGS" :key="l.id" :lang="l.id" :aria-pressed="lang === l.id" :disabled="writing" @click="lang = l.id">{{ l.own }}</button>
          </div>
          <button :class="['btn', 'pu-write', { primary: !now || stale }]" :disabled="cant" @click="write">{{ writeLabel }}</button>
          <button class="linkbtn pu-back" @click="go(1)">Change days or items</button>
        </div>
        <p v-if="picked.length > MAX" class="up-none">That is {{ picked.length }} items. Untick some: at most {{ MAX }} fit in one message.</p>
        <p v-else-if="stale" class="up-none" role="status">The ticked items changed since this was written. Write it again to use them.</p>
        <p v-if="newer" class="up-none pu-newer" role="status">{{ newer }} new {{ newer === 1 ? 'item is' : 'items are' }} not in your list yet. <button class="linkbtn" @click="take(); go(1)">See {{ newer === 1 ? 'it' : 'them' }}</button></p>

        <div v-if="writing" class="pu-wait">
          <p class="up-none" role="status">Claude is writing it in {{ langName }} from the titles you ticked…</p>
          <p class="up-none"><span class="pu-secs">{{ secs }} s</span>, usually 10 to 25 s <button class="linkbtn" @click="cancel">Stop</button></p>
          <div v-if="!now" class="up-skeleton pu-skeleton" aria-hidden="true" />
        </div>
        <p v-else-if="!now && other" class="up-none pu-empty">Not written in {{ langName }} yet. Your {{ other.name }} text is kept: press {{ other.own }} to go back to it.</p>
        <p v-else-if="!now && picked.length" class="up-none pu-empty">Claude turns the titles you ticked into a short text without technical words. You can change every word and add pictures. Nothing is sent until you send it.</p>

        <template v-if="now">
          <p v-if="failed" class="up-missing" role="alert"><span>Claude did not answer, so this is still the text you had. You can write it again.</span></p>
          <p v-else-if="now.plain" class="up-missing" role="alert"><span>Claude did not answer, so these are the titles as they are. Change them here, or write it again.</span></p>
          <p v-if="now.skipped.length" class="up-missing" role="alert"><span>You ticked <b dir="auto">{{ now.skipped.join(', ') }}</b>, but Claude did not write about all of it. Add it here, or write it again.</span></p>
          <p v-if="now.before.length && !writing" class="todo-undo" role="status"><span>{{ now.back ? 'This is an earlier text.' : 'Your earlier text is kept.' }}</span><button class="btn" @click="putBack">{{ !now.back ? 'Put it back' : now.before.length > 1 ? 'Show the next one' : 'Show the other one' }}</button></p>
          <p class="up-none"><template v-if="now.about.length">Written about <b class="pu-about" dir="auto">{{ now.about.join(', ') }}</b>. </template>Press the text to change any word.</p>
          <textarea ref="box" v-model="now.text" class="todo-in pu-text" :dir="now.text ? 'auto' : lang === 'ar' ? 'rtl' : 'ltr'" :disabled="writing" aria-label="The message. You can change it." @input="grow" />

          <h4>Pictures <b v-if="chosen.length">{{ chosen.length }}</b></h4>
          <p class="up-none">{{ offered.length ? 'Only the ones you tick are used.' : 'The items you ticked have no pictures.' }}</p>
          <TransitionGroup tag="ul" class="pu-shots" move-class="team-move" :css="false" @enter="enterRow" @leave="leaveRow">
            <li v-for="s in shots" :key="s.key" :class="{ on: picks.has(s.key) }">
              <p v-if="bad.has(s.key)" class="pu-shot pu-gone">{{ retried.has(s.key) ? 'It still could not be loaded.' : 'This picture could not be loaded.' }}<button class="linkbtn" @click="again(s)">Try again</button></p>
              <button v-else class="pu-shot" :aria-label="`Open ${s.alt || 'the picture'} full size`" @click="viewing = s"><img :src="s.src" :alt="s.alt" loading="lazy" @error="bad.add(s.key)"></button>
              <button class="pu-choose" :aria-pressed="picks.has(s.key)" :disabled="bad.has(s.key)" @click="choose(s, $event)"><i aria-hidden="true">✓</i><span class="up-main"><b dir="auto">{{ s.alt || 'Picture' }}</b><span class="up-sub pu-of" dir="auto">{{ s.title }}</span></span></button>
              <button v-if="s.mine" class="linkbtn pu-remove" :aria-label="`Remove ${s.alt || 'the picture'}`" @click="remove(s)">Remove</button>
            </li>
          </TransitionGroup>
          <div class="pu-more">
            <button v-if="offered.length > FEW" class="linkbtn up-all" :aria-expanded="allShots" @click="allShots = !allShots">{{ allShots ? 'Show fewer' : `Show all ${offered.length} pictures` }}</button>
            <button class="btn" @click="fileIn?.click()">Add a picture of your own</button>
            <input ref="fileIn" type="file" accept="image/*" multiple hidden @change="add">
          </div>
        </template>
      </section>
    </div>

    <footer v-if="step === 1" class="pu-foot pu-first">
      <div class="pu-lang" role="group" aria-label="Language of the message">
        <button v-for="l in LANGS" :key="l.id" :lang="l.id" :aria-pressed="lang === l.id" :disabled="writing" @click="lang = l.id">{{ l.own }}</button>
      </div>
      <button v-if="now || writing" class="btn" @click="go(2)">See the message</button>
      <button :class="['btn', 'pu-write', { primary: !now || stale }]" :disabled="cant" @click="write">{{ writeLabel }}</button>
    </footer>
    <footer v-if="text && !writing" :class="['pu-foot', 'pu-send', { 'pu-hide': step === 1 }]">
      <p v-if="chosen.length && !canPictures && !loadingShots" class="up-none">Email and WhatsApp open with the text only. Download the pictures and attach them yourself.</p>
      <p v-else-if="canPictures" class="up-none">Share sends the {{ shotFiles.length === 1 ? 'picture' : 'pictures' }} too. Email and WhatsApp open with the text only.</p>
      <p v-else-if="!mail.full" class="up-none">Too long for an email link: Email opens empty and the text is copied, to paste there.</p>
      <p v-else class="up-none">Email and WhatsApp open with this text. You choose there who gets it.</p>
      <div class="pu-ways">
        <button v-if="canShare" class="btn primary" :disabled="loadingShots" @click="share">{{ loadingShots ? 'Loading pictures…' : canPictures ? `Share with ${shotFiles.length} ${shotFiles.length === 1 ? 'picture' : 'pictures'}` : 'Share…' }}</button>
        <button :class="['btn', { primary: !canShare }]" @click="copy">{{ copied ? 'Copied ✓' : 'Copy text' }}</button>
        <a class="btn" :href="mail.href" @click="follow(mail.full)">Email</a>
        <a class="btn" :href="wa.href" target="_blank" rel="noopener noreferrer" @click="follow(wa.full)">WhatsApp</a>
        <button v-if="chosen.length && !canPictures" class="btn" :disabled="loadingShots" @click="download">{{ loadingShots ? 'Loading pictures…' : `Download ${shotFiles.length} ${shotFiles.length === 1 ? 'picture' : 'pictures'}` }}</button>
      </div>
    </footer>
    <ImageViewer v-if="viewing" :src="viewing.src" :alt="viewing.alt || viewing.title" @close="viewing = null" />
  </div>
</template>
