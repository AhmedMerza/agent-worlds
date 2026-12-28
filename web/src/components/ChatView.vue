<script lang="ts">
import { reactive } from 'vue'
import { stillWaiting, waitingFor, type Waiting } from '../logic'
/** What you just sent, by session, until its conversation shows it: leaving the chat must not look like losing the message. */
const sentTo = reactive<Record<string, Waiting[]>>({})
</script>

<script setup lang="ts">
import { usageText } from '../hq'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { Turn } from '../types'
import { NEEDS_YOU, changeSummary, agentLabel, agentName, cardLive, cardKey, chatItems, chatPreview, hasChat, nameOf, nextChat, stateLabel, typingWaits } from '../logic'
import { state, selected as s, worldOf, needsYou, sessionConversation, sendInput, focusTerminal, openChat, skipped, chatRun, showToast, phone, ui } from '../store'
import { renderMarkdown } from '../markdown'
import CardActions from './CardActions.vue'
import AskedLead from './AskedLead.vue'
import ReportsTo from './ReportsTo.vue'
import ChatComposer from './ChatComposer.vue'
import ChatMessage from './ChatMessage.vue'
import ImageViewer from './ImageViewer.vue'

/** The selected session as a conversation, read from its transcript and refetched as it changes. On a phone its header is PhoneSession. */

const world = computed(() => (s.value ? worldOf(s.value) : undefined))
const changes = computed(() => (s.value ? changeSummary(s.value) : null))
const turns = ref<Turn[] | null>(null)
const err = ref('')
/** No transcript yet: the session is starting, or nothing has been said. The next update tries again. */
const noTranscript = ref(false)
const box = ref<HTMLElement | null>(null)
const items = computed(() => chatItems(turns.value ?? []))
/** Agent messages as HTML, rendered once per fetched transcript (not on every keystroke in the message box). */
const html = computed(() => items.value.map((it) => (it.who === 'claude' ? renderMarkdown(it.text) : '')))
const card = computed(() => (s.value?.card && (NEEDS_YOU.includes(s.value.state) || s.value.state === 'done') ? s.value.card : null))
/** Started in a terminal of your own: nothing here can type into it. */
const noTerminal = computed(() => !!s.value && !s.value.tmux && !s.value.direct)
const holdsInput = computed(() => noTerminal.value || (!!s.value?.setup && s.value.setup.state === 'running') || typingWaits(card.value))
/** Agents whose commands "/" lists here. */
const canList = computed(() => ['claude', 'codex'].includes(s.value?.agent ?? 'claude'))
const inputHint = computed(() => noTerminal.value ? 'Read only: reply in the terminal you started it in' : s.value?.setup && s.value.setup.state === 'running' ? 'The agent starts when worktree setup finishes' : !holdsInput.value ? (canList.value ? 'Message or /command' : 'Message')
  : card.value && !cardLive(card.value) ? 'Answer its request in its terminal first' : 'Answer its request above first')

/** The photo open large. Kept here, not in its message: that one is redrawn when the agent reads it. */
const photo = ref<{ url: string; name: string } | null>(null)
const sent = computed(() => (s.value && sentTo[s.value.id]) || [])
/** What you did on its cards while this chat was open, placed after the message it followed (the transcript does not record it). */
const acted = ref<{ at: number; text: string }[]>([])
/** A long command shows its first two lines; a tap opens the rest. */
const opened = reactive(new Set<{ at: number; text: string }>())
function toggleActed(a: { at: number; text: string }, e: Event) {
  const el = e.currentTarget as HTMLElement
  if (!opened.delete(a) && el.scrollHeight > el.clientHeight + 1) { opened.add(a); void nextTick(() => el.scrollIntoView({ block: 'nearest' })) }
}
const actedAt = (n: number) => acted.value.filter((a) => a.at === n)
function onActed(text: string, id: string) {
  if (id !== s.value?.id) return // answered there, but you have moved on since: it is not this chat's line
  acted.value.push({ at: items.value.length, text }); follow = true; soon()
  moveOn(text)
}
/** Working through requests: say what you did and where you are now, and open the next one. */
function moveOn(what: string) {
  const line = what.replace(/\s+/g, ' '), did = line.length > 90 ? `${line.slice(0, 89)}…` : line // a notice, not the whole command
  const n = next.value
  const from = s.value
  if (!chatRun.value || !n || !from) return
  showToast(`${did} · now ${nameOf(n)}`)
  openChat(n.id, true)
  // The thumb that just answered is still moving: the card that replaces it takes no tap until you can have read it.
  settling.value = true; clearTimeout(settleTimer); settleTimer = setTimeout(() => { settling.value = false }, 700)
  // The toast can be replaced by the server's own, so the chat you land in also says where your tap went.
  moved.value = `${nameOf(from)}: ${did}`
  clearTimeout(movedTimer); movedTimer = setTimeout(() => { moved.value = null }, 6000)
}
const settling = ref(false)
let settleTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(settleTimer))
const moved = ref<string | null>(null)
let movedTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(movedTimer))

/** The next session waiting on you, so a pile of requests is one tap each, not back to the list every time. */
// The bar keeps the session it names until that one stops needing you: a new request arriving must not change where the
// tap goes between reading the label and tapping it.
const target = ref<string | null>(null)
const next = computed(() => {
  const held = target.value ? needsYou.value.find((x) => x.id === target.value && x.id !== s.value?.id && !skipped.has(cardKey(x))) : undefined
  return held ?? nextChat(needsYou.value, s.value?.id ?? null, skipped)
})
watch(next, (n) => { target.value = n?.id ?? null }, { immediate: true })
/** With a card still open this is "Skip": it is not offered again, until that session asks something new. */
function goNext() {
  if (!next.value) return
  if (card.value && s.value) skipped.add(cardKey(s.value))
  openChat(next.value.id, true)
}

/** At the bottom until you scroll up. A photo takes its height only once loaded: it must not push the newest line out of view. */
let atEnd = true
const onScroll = () => { const b = box.value; if (b) atEnd = b.scrollHeight - b.scrollTop - b.clientHeight < 80 }
const onMedia = () => { if (atEnd && box.value) box.value.scrollTop = box.value.scrollHeight }
// The same when the message box grows or a phone's keyboard opens.
const sizes = new ResizeObserver(onMedia)
watch(box, (b) => { sizes.disconnect(); if (b) sizes.observe(b) })
onBeforeUnmount(() => sizes.disconnect())

let lastLoad = 0
let loadSeq = 0
let follow = true
let timer: ReturnType<typeof setTimeout> | undefined
async function load() {
  const cur = s.value
  if (!cur || !hasChat(cur)) return
  lastLoad = Date.now()
  const mine = ++loadSeq
  const r = await sessionConversation(cur.id)
  if (mine !== loadSeq || s.value?.id !== cur.id) return // a newer load started, or you switched sessions
  if (!r.ok) {
    noTranscript.value = /no transcript/.test(r.error)
    err.value = noTranscript.value ? '' : r.error
    return
  }
  err.value = ''; noTranscript.value = false
  const b = box.value
  // Keep following the bottom, unless you scrolled up to read.
  const atBottom = follow || !b || b.scrollHeight - b.scrollTop - b.clientHeight < 80
  turns.value = r.data.turns
  if (sentTo[cur.id]) sentTo[cur.id] = stillWaiting(sentTo[cur.id], r.data.turns, s.value.state === 'working', Date.now())
  if (atBottom) { await nextTick(); if (box.value) box.value.scrollTop = box.value.scrollHeight }
  follow = false
}
/** At most one load every 1.5 s: a working session updates many times a second. */
function soon() {
  clearTimeout(timer)
  timer = setTimeout(load, Math.max(0, 1500 - (Date.now() - lastLoad)))
}
watch(() => s.value?.id, () => { clearTimeout(timer); turns.value = null; err.value = ''; noTranscript.value = false; acted.value = []; opened.clear(); target.value = null; follow = true; atEnd = true; void load() }, { immediate: true })
watch(() => s.value?.updatedAt, soon)
onBeforeUnmount(() => clearTimeout(timer))

/** True once the session has it. */
async function send(t: string): Promise<boolean> {
  const cur = s.value
  if (!cur || holdsInput.value) return false
  const answering = cur.card?.kind === 'asking' && NEEDS_YOU.includes(cur.state)
  const waiting = waitingFor(t, turns.value ?? [], sentTo[cur.id] ?? [], Date.now())
  if (!await sendInput(cur.id, t)) return false
  sentTo[cur.id] = [...(sentTo[cur.id] ?? []), waiting]
  if (s.value?.id !== cur.id) return true // you moved on meanwhile: not this chat's line
  if (answering) { moveOn(`You replied to ${nameOf(cur)}`); if (s.value?.id !== cur.id) return true }
  follow = true; atEnd = true
  void nextTick(() => { if (box.value) box.value.scrollTop = box.value.scrollHeight })
  soon()
  return true
}
</script>

<template>
  <section class="term chat" aria-label="Session chat" :style="{ '--tint': world?.color ?? 'var(--idle)' }">
    <div v-if="!phone" class="term-head">
      <template v-if="s">
        <span :class="['dot', s.state]" /><b>{{ nameOf(s) }}</b><span v-if="agentLabel(s)" class="tag">{{ agentLabel(s) }}</span> <span class="chat-world">{{ world?.name }} ·</span> {{ stateLabel(s, state.now) }}
        <span v-if="s.branch" class="tag">{{ s.branch }}</span>
        <span v-if="s.context || s.usage" class="chat-world" title="How full its context is, and tokens this conversation (in, out and cache)">· <template v-if="s.context">{{ s.context.pct }}% context</template><template v-if="s.context && s.usage"> · </template><template v-if="s.usage">{{ usageText(s.usage) }}</template></span>
        <ReportsTo :key="s.id" :s="s" compact />
        <button v-if="!s.ghost && changes" class="hdr-btn chat-term" :title="`Files changed since this session started`" :aria-label="`Changes: ${changes.files} files, ${changes.unseen} not viewed`" @click="ui.changes = s.id">Changes · {{ changes.files }}<span v-if="changes.unseen" class="ch-dot" aria-hidden="true" /></button>
        <button v-if="!s.ghost" class="hdr-btn chat-term" @click="focusTerminal()">Terminal</button>
      </template>
      <span v-else>No session selected</span>
    </div>

    <p v-if="!s" class="term-view">Pick a session to see its chat.</p>
    <template v-else>
      <div v-if="!hasChat(s)" class="chat-body">
        <p class="why">{{ agentName(s) }}'s conversation shows in its terminal.</p>
        <button v-if="!s.ghost" class="btn" @click="focusTerminal()">Open its terminal</button>
      </div>
      <div v-else ref="box" class="chat-body" @scroll.passive="onScroll" @load.capture="onMedia" @loadedmetadata.capture="onMedia">
        <p v-if="err" class="err" role="alert">{{ err }} <button class="linkbtn" @click="load">Try again</button></p>
        <p v-else-if="noTranscript" class="why">No conversation to show yet. It appears once the session has said something; until then, its terminal has it.</p>
        <p v-else-if="!turns" class="why">Loading the conversation…</p>
        <p v-else-if="!items.length && !sent.length" class="why">Nothing said yet.</p>
        <p v-for="(a, j) in actedAt(0)" :key="'a' + j" class="chat-acted"><button :aria-expanded="opened.has(a)" title="Show all of it" @click="toggleActed(a, $event)">{{ a.text }}</button></p>
        <template v-for="(it, i) in items" :key="i">
          <details v-if="it.who === 'steps'" class="chat-steps">
            <summary>{{ it.lines.length }} {{ it.lines.length === 1 ? 'step' : 'steps' }}</summary>
            <ul><li v-for="(l, j) in it.lines" :key="j">{{ l }}</li></ul>
          </details>
          <ChatMessage v-else-if="it.who === 'you'" :text="it.text" @open="photo = $event" />
          <!-- eslint-disable-next-line vue/no-v-html -- markdown-it with html off escapes raw HTML (tests/chat.test.ts) -->
          <div v-else class="bubble claude md" v-html="html[i]" />
          <p v-for="(a, j) in actedAt(i + 1)" :key="'a' + j" class="chat-acted"><button :aria-expanded="opened.has(a)" title="Show all of it" @click="toggleActed(a, $event)">{{ a.text }}</button></p>
        </template>
        <ChatMessage v-for="(w, i) in sent" :key="`${w.at}-${w.ahead}-${w.text}`" class="sending" :text="w.text" :note="i < sent.length - 1 ? undefined : s.state === 'working' ? `Sent. ${agentName(s)} is busy and reads it when it can.` : `Sent. Waiting for ${agentName(s)}…`" @open="photo = $event" />
      </div>
      <Teleport to="body"><ImageViewer v-if="photo" :src="photo.url" :name="photo.name" alt="Attached photo" @close="photo = null" /></Teleport>
      <p v-if="moved" class="chat-moved" role="status">✓ {{ moved }}</p>
      <div v-if="card" :class="['card', 'chat-card', { settling, risky: card.kind === 'permission' && card.risky }]" :aria-busy="settling"><CardActions :key="cardKey(s)" :s="s" :c="card" :no-reply="true" :on-acted="onActed" fold-scopes /></div>
      <AskedLead :s="s" />
      <button v-if="next" class="chat-next" @click="goNext"><span class="lbl">{{ card ? 'Skip to' : 'Next' }}</span><b>{{ nameOf(next) }}</b><span class="chat-prev">{{ next.card ? chatPreview(next.card) : '' }}</span><span aria-hidden="true">→</span></button>
      <ChatComposer :key="s.id" :s="s" :hint="inputHint" :disabled="holdsInput" :send="send" />
    </template>
  </section>
</template>
