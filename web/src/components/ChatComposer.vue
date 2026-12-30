<script lang="ts">
import { reactive } from 'vue'
interface Attachment { key: number; name: string; kind: 'image' | 'video' | 'file'; preview: string; pct: number; path?: string; error?: string; file: File; cancel?: () => void }
/** Unsent messages by session: they survive looking at another chat, and never end up in it. */
const drafts = reactive<Record<string, { text: string; files: Attachment[]; sending: boolean }>>({})
let keys = 0
const MAX = 500 * 1024 * 1024 // the server's limit
</script>

<script setup lang="ts">
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Command, Session } from '../types'
import { agentName, commandQuery, isTouch, matchCommands, nameOf, withFiles } from '../logic'
import { focusTerminal, selected, sessionCommands, uploadWithProgress } from '../store'
import { enterRow, leaveRow, reduced, DUR, EASE } from '../motion'
import { gsap } from 'gsap'
import ImageViewer from './ImageViewer.vue'

/** The message box: text, attached photos and videos, and a menu of commands when the message starts with "/". */
const props = defineProps<{ s: Session; hint: string; disabled: boolean; send: (text: string) => Promise<boolean> }>()
drafts[props.s.id] ??= { text: '', files: [], sending: false }
const draft = drafts[props.s.id] // read back: the assignment itself gives the plain object, which updates nothing
const box = ref<HTMLTextAreaElement | null>(null)
const picker = ref<HTMLInputElement | null>(null)
/** Android's picker for photos and videos has no camera in it, so the camera has a button of its own. */
const camera = ref<HTMLInputElement | null>(null)
const touch = isTouch()
const form = ref<HTMLElement | null>(null)
const large = ref<Attachment | null>(null)

// ---- photos and videos
function add(files: Iterable<File>) {
  if (props.disabled) return
  for (const f of files) {
    draft.files.push({ key: ++keys, name: f.name || 'photo', kind: f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') ? 'video' : 'file', preview: URL.createObjectURL(f), pct: 0, file: markRaw(f) })
    void upload(draft.files[draft.files.length - 1])
  }
}
async function upload(a: Attachment) {
  a.error = undefined; a.pct = 0
  if (a.file.size > MAX) { a.error = 'Too large: 500 MB at most'; return }
  const { done, cancel } = uploadWithProgress(props.s.id, a.file, (p) => { a.pct = p })
  a.cancel = cancel
  const r = await done
  a.cancel = undefined
  if (r.ok) a.path = r.data.path; else a.error = `Not added: ${r.error}`
}
function remove(a: Attachment) {
  a.cancel?.()
  URL.revokeObjectURL(a.preview)
  draft.files = draft.files.filter((x) => x.key !== a.key)
}
function picked(e: Event) {
  const el = e.target as HTMLInputElement
  add([...(el.files ?? [])]); el.value = '' // so the same photo can be picked again
}
function onPaste(e: ClipboardEvent) {
  const files = [...(e.clipboardData?.files ?? [])]
  if (files.length) { e.preventDefault(); add(files) }
}
function onDrop(e: DragEvent) { add([...(e.dataTransfer?.files ?? [])]) }
const uploading = computed(() => draft.files.some((a) => !a.path && !a.error))
const failed = computed(() => draft.files.some((a) => a.error))
/** Why Send is off, said beside it: the chip that explains it may be scrolled out of sight. */
const waiting = computed(() => {
  const n = draft.files.length, up = draft.files.filter((a) => a.path).length
  return failed.value ? 'A file was not added. Retry or remove it to send.' : uploading.value ? (n > 1 ? `Uploading: ${up} of ${n} done. You can send when all are.` : 'You can send when the upload is done.') : ''
})
const status = (a: Attachment) => a.error ?? (a.path ? 'Ready to send' : a.pct >= 100 ? 'Saving…' : `Uploading ${a.pct}%`)

// ---- the "/" menu
const all = ref<Command[] | null>(null)
const menuError = ref('')
const closed = ref(false) // Esc, until the text changes
const active = ref(0)
const listEl = ref<HTMLElement | null>(null)
const query = computed(() => commandQuery(draft.text))
const menu = computed(() => query.value !== null && !closed.value && !props.disabled)
const found = computed(() => matchCommands(all.value ?? [], query.value ?? ''))
async function loadCommands() {
  menuError.value = ''
  const r = await sessionCommands(props.s.id)
  if (r.ok) all.value = r.data.commands; else if (!all.value) menuError.value = r.error
}
watch(menu, (on) => { if (on) { void loadCommands(); fit() } }, { immediate: true })
watch(() => draft.text, () => { closed.value = false; active.value = 0; if (listEl.value) listEl.value.scrollTop = 0 })
/** The menu ends where the screen you can see does: a phone's keyboard shrinks that, not the page. */
const room = ref(320)
function fit() {
  if (form.value) room.value = Math.max(120, Math.min(360, form.value.getBoundingClientRect().top - (visualViewport?.offsetTop ?? 0) - 14))
}
onMounted(() => { visualViewport?.addEventListener('resize', fit); visualViewport?.addEventListener('scroll', fit) })
onBeforeUnmount(() => { visualViewport?.removeEventListener('resize', fit); visualViewport?.removeEventListener('scroll', fit) })
function pick(c: Command) {
  draft.text = c.name + ' '
  void nextTick(() => { box.value?.focus(); box.value?.setSelectionRange(draft.text.length, draft.text.length) })
}
function step(by: number) {
  active.value = (active.value + by + found.value.length) % found.value.length
  void nextTick(() => listEl.value?.children[active.value]?.scrollIntoView({ block: 'nearest' }))
}
const FROM = { project: 'This project', 'built-in': 'Built in', yours: 'Yours', plugin: 'Plugin' } as const
const openMenu = (el: Element, done: () => void) => { if (reduced()) return done(); gsap.from(el, { y: 8, opacity: 0, duration: DUR.exit, ease: EASE.content, clearProps: 'transform,opacity', onComplete: done }) }
const closeMenu = (el: Element, done: () => void) => { if (reduced()) return done(); gsap.to(el, { y: 4, opacity: 0, duration: 0.1, ease: EASE.exit, onComplete: done }) }

// ---- sending
// a lone "/" is an open menu, not a message
const canSend = computed(() => draft.text.trim() !== '/' && !!(draft.text.trim() || draft.files.length) && !draft.sending && !uploading.value && !failed.value && !props.disabled)
async function submit() {
  if (!canSend.value) return
  const text = draft.text.trim(), files = [...draft.files]
  const id = props.s.id
  draft.sending = true
  try {
    if (!await props.send(withFiles(text, files.map((a) => a.path!)))) return
    if (draft.text.trim() === text) draft.text = '' // keep what you typed while it was on its way
    for (const a of files) remove(a)
    const c = all.value?.find((x) => x.name === text.split(/\s/)[0])
    if (c?.terminal && selected.value?.id === id) focusTerminal() // its picker or answer is drawn there
  } finally { draft.sending = false }
}
// Enter sends, Shift+Enter is a new line (not while an IME is composing a word). In the menu, Enter and Tab pick.
function onKey(e: KeyboardEvent) {
  if (e.isComposing) return
  if (menu.value) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closed.value = true; return }
    if (found.value.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); step(e.key === 'ArrowDown' ? 1 : -1); return }
      const c = found.value[active.value]
      if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'Enter' && !e.shiftKey && c.name !== draft.text)) { e.preventDefault(); pick(c); return }
    }
  }
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit() }
}
</script>

<template>
  <form ref="form" class="chat-input" @submit.prevent="submit" @dragover.prevent @drop.prevent="onDrop">
    <Transition :css="false" @enter="openMenu" @leave="closeMenu">
      <div v-if="menu" class="chat-cmds" :style="{ maxHeight: `${room}px` }">
        <p v-if="menuError" role="alert">Could not load the commands: {{ menuError }} <button type="button" class="linkbtn" @click="loadCommands">Try again</button></p>
        <p v-else-if="!all">Loading commands…</p>
        <p v-else-if="!all.length">{{ agentName(s) }} lists its commands in its terminal. <button type="button" class="linkbtn" @click="focusTerminal()">Open its terminal</button></p>
        <p v-else-if="!found.length" role="status">No command matches “/{{ query }}”.</p>
        <!-- mousedown.prevent: a tap must not take the focus, or the phone's keyboard closes and the list moves away -->
        <template v-else>
        <p v-if="!query && found.length > 7" class="tip">{{ found.length }} commands. Keep typing to narrow them.</p>
        <ul id="chat-cmds" ref="listEl" role="listbox" aria-label="Commands" @mousedown.prevent>
          <li v-for="(c, i) in found" :id="`chat-cmd-${i}`" :key="c.name" role="option" :aria-selected="i === active" :class="{ on: i === active }" @click="pick(c)">
            <b dir="ltr">{{ c.name }}</b><span class="from">{{ c.terminal ? 'Opens terminal' : FROM[c.from] }}</span>
            <span v-if="c.description" class="what" dir="auto">{{ c.description }}</span>
          </li>
        </ul>
        </template>
      </div>
    </Transition>
    <TransitionGroup v-if="draft.files.length" tag="ul" class="chat-files" aria-label="Attached files" :css="false" appear @enter="enterRow" @leave="leaveRow">
      <li v-for="a in draft.files" :key="a.key" :class="['chat-file', { failed: a.error }]">
        <button v-if="a.kind === 'image'" type="button" class="thumb" :aria-label="`See ${a.name} large`" @click="large = a"><img :src="a.preview" alt="" @error="a.kind = 'file'"></button>
        <span v-else class="thumb still"><video v-if="a.kind === 'video'" :src="`${a.preview}#t=0.1`" muted playsinline preload="metadata" /><template v-else>File</template></span>
        <div class="info">
          <b dir="auto">{{ a.name }}</b>
          <span>{{ status(a) }}</span>
          <div v-if="!a.path && !a.error" class="bar" role="progressbar" :aria-label="`Uploading ${a.name}`" :aria-valuenow="a.pct" aria-valuemin="0" aria-valuemax="100"><i :style="{ transform: `scaleX(${a.pct / 100})` }" /></div>
        </div>
        <button v-if="a.error && a.file.size <= MAX" type="button" class="x retry" @click="upload(a)">Retry</button>
        <button type="button" class="x" :aria-label="`Remove ${a.name}`" @click="remove(a)">✕</button>
      </li>
    </TransitionGroup>
    <p v-if="waiting" class="chat-wait" role="status">{{ waiting }}</p>
    <input ref="picker" type="file" accept="image/*,video/*" multiple hidden @change="picked">
    <button v-if="!disabled" type="button" class="btn tool" aria-label="Attach a photo or video" title="Attach a photo or video" @click="picker?.click()">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21 11-8.6 8.6a6 6 0 0 1-8.5-8.5l8.6-8.6a4 4 0 0 1 5.7 5.7l-8.6 8.6a2 2 0 0 1-2.8-2.9l7.9-7.8" /></svg>
    </button>
    <template v-if="touch && !disabled">
      <input ref="camera" type="file" accept="image/*" capture="environment" hidden @change="picked">
      <button type="button" class="btn tool" aria-label="Take a photo" title="Take a photo" @click="camera?.click()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8a2 2 0 0 1 2-2h2.5L9 4h6l1.5 2H19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><circle cx="12" cy="13" r="3.5" /></svg>
      </button>
    </template>
    <textarea
      ref="box" v-model="draft.text" rows="1" dir="auto" enterkeyhint="send" aria-autocomplete="list" :aria-controls="menu ? 'chat-cmds' : undefined" :aria-activedescendant="menu && found.length ? `chat-cmd-${active}` : undefined"
      :aria-label="`Message ${nameOf(s)}`" :placeholder="hint" :disabled="disabled" @keydown="onKey" @paste="onPaste"
    />
    <button class="btn primary" :disabled="!canSend">{{ draft.sending ? 'Sending…' : 'Send' }}</button>
    <Teleport to="body"><ImageViewer v-if="large" :src="large.preview" :name="large.name" :alt="large.name" @close="large = null" /></Teleport>
  </form>
</template>
