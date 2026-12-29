<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Room from './components/Room.vue'
import WorldConnections from './components/WorldConnections.vue'
import Inbox from './components/Inbox.vue'
import ChatList from './components/ChatList.vue'
import ChatView from './components/ChatView.vue'
import Detail from './components/Detail.vue'
import ChangesDialog from './components/ChangesDialog.vue'
import TerminalPanel from './components/TerminalPanel.vue'
import HelpOverlay from './components/HelpOverlay.vue'
import NewTaskDialog from './components/NewTaskDialog.vue'
import WorldsPanel from './components/WorldsPanel.vue'
import PhoneBar from './components/PhoneBar.vue'
import PhoneSession from './components/PhoneSession.vue'
import PhoneDialog from './components/PhoneDialog.vue'
import UpdatesPage from './components/UpdatesPage.vue'
import AwayPage from './components/AwayPage.vue'
import DevicesPage from './components/DevicesPage.vue'
import JobsPage from './components/JobsPage.vue'
import PutInWorldDialog from './components/PutInWorldDialog.vue'
import MoveSessionDialog from './components/MoveSessionDialog.vue'
import RecentDialog from './components/RecentDialog.vue'
import CaptureDialog from './components/CaptureDialog.vue'
import { waitingCount } from './captures'
import { openTodos } from './updates'
import { awayRows, awayRuns, awayText } from './away'
import type { Todo } from './types'
import { leaveOverlay, pop, reduced, slideIn } from './motion'
import { prefs, toggleMute, toggleNotifications, notifySupported } from './notify'
import { away, awayListed, awayNew, awaySeen, freshSessions, runsNeedingYou, visit, openChat, openSession, state, groups, worldOf, screenSessions, needsYou, sessionList, connect, startClock, select, selectNext, selected, showToast, termFocusTick, chatTick, clampSplit, requestCatchup, phone, type PhoneView, ui, updateNow, focusTerminal, resumeAll, dismissRecovery } from './store'
import { routeKey, isTypingTarget, isControlTarget, defaultWorld, nameOf, needSplit } from './logic'

const help = ref(false)
const worldsPanel = ref<InstanceType<typeof WorldsPanel> | null>(null)
const newTaskWorld = ref<string | null>(null)
const newTaskRun = ref(false)
/** Opened from a room's own button: its world is the answer, not a guess. */
const newTaskFixed = ref(false)
/** The to-do the new session is for. */
const newTaskTodo = ref<Todo | undefined>()
type Tab = 'chats' | 'rooms'
const tab = ref<Tab>('chats')
// Full height layout (wide windows): the world beside the terminal or chat, split where you drag the divider; Needs you and the details float.
const wq = matchMedia('(min-width: 1000px)')
const wide = ref(wq.matches)
const onWq = () => { wide.value = wq.matches }
const captureWaiting = computed(() => waitingCount(state.captures))
// New items found in a recording: the count on the Capture button bumps.
watch(captureWaiting, (n, was) => { if (n > was) void nextTick(() => pop(document.querySelector('.cap-btn .count'), 0.6)) })
const fullLayout = computed(() => ui.layout === 'full' && wide.value && !phone.value)
watch(fullLayout, (v) => { if (!v) ui.needsOpen = false })
// A press outside the floating Needs you panel (and its button) closes it.
const onOutside = (e: PointerEvent) => { if (ui.needsOpen && !(e.target as HTMLElement).closest('#needs-panel, .needs-btn')) ui.needsOpen = false }
const sideBySide = computed(() => fullLayout.value && ui.left === 'world')
const mainCol = ref<HTMLElement | null>(null)
function onSplitDown(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  const move = (m: PointerEvent) => { const b = mainCol.value!.getBoundingClientRect(); ui.split = clampSplit(((m.clientX - b.left) / b.width) * 100) }
  const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up) }
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
}
function onSplitKey(e: KeyboardEvent) {
  const step = e.key === 'ArrowLeft' ? -2 : e.key === 'ArrowRight' ? 2 : e.key === 'Home' ? -100 : e.key === 'End' ? 100 : 0
  if (!step) return
  e.preventDefault(); e.stopPropagation(); ui.split = clampSplit(ui.split + step)
}
// On a phone a session opens over the page, like a messaging app, with its chat, terminal, changes and details one tap apart.
// It gets a history entry so Back closes it, not the app.
const chatOpen = ref(false)
/** A window's entry is on its way out (history.back is not immediate). A chat opened from that window gets its own entry after it, or that Back would close it. */
let backing = false, chatWaits = false
const pushChat = () => history.pushState({ awChat: true }, '')
function openOnPhone(v: PhoneView) {
  ui.phoneView = selected.value?.ghost ? 'details' : v
  if (!chatOpen.value) { chatOpen.value = true; if (backing) chatWaits = true; else pushChat() }
}
watch(chatTick, async () => {
  // One column (tablet, narrow window): the chat sits below the list, so bring it into view.
  if (!phone.value) { await nextTick(); document.querySelector('.chat')?.scrollIntoView({ block: 'nearest' }); return }
  // A person's card opens another view than the chat, set right after this tick was bumped: keep that one.
  openOnPhone(ui.phoneView)
}, { flush: 'post' })
watch(chatTick, () => { ui.phoneView = 'chat' }, { flush: 'sync' })
watch(termFocusTick, () => { if (phone.value) openOnPhone('term') })
// "Changes" anywhere on a phone is the open session's Changes view.
watch(() => ui.changes, (id) => { if (!phone.value || !id) return; ui.changes = null; select(id); openOnPhone('changes') })
const PANEL: Record<PhoneView, string> = { chat: '.main-col > .chat', term: '.main-col > .term:not(.chat)', changes: '.ph-changes', details: '#needs-panel > .panel:last-child' }
const ORDER: PhoneView[] = ['chat', 'term', 'changes', 'details']
/** The view you picked slides in from its side of the switch; a session slides in from the end. */
watch([chatOpen, () => ui.phoneView], async ([open, v], [was, before]) => {
  if (!phone.value || !open) return
  await nextTick()
  slideIn(document.querySelectorAll(was ? PANEL[v] : `.ph-session, ${PANEL[v]}`), was ? ORDER.indexOf(v) - ORDER.indexOf(before) : 1)
})
let leaving = false
/** Also takes away the entries of a menu, window or picture open over the chat, in one step. */
function closeChat() {
  if (!chatOpen.value || leaving) return
  const h = history.state
  if (!h?.awChat) { chatOpen.value = false; return }
  leaving = true
  history.go(-1 - [h.awSheet, h.awDialog, h.awPrepare, h.awViewer].filter(Boolean).length)
}
// A reload keeps the history entry but not the chat, window or picture it was for: without this, Back would first land on that stale entry.
if (history.state) history.replaceState(null, '')
// Back from a picture opened in the chat lands on the chat's own entry: it stays open.
const onPop = () => {
  leaving = false
  if (backing) {
    const waits = chatWaits && chatOpen.value
    backing = chatWaits = false
    if (waits) return pushChat()
  }
  if (dialogEntry && !history.state?.awDialog) { dialogEntry = false; if (!dismissDialogs()) pushDialog() }
  else if (!dialogEntry && history.state?.awDialog) return history.back() // left behind by a window that opened a chat
  else if (!dialogEntry && phone.value && dialogOpen() && !over()) pushDialog() // opened wide, then folded: Back closes it from here on
  if (!history.state?.awChat) chatOpen.value = false
}
// Phone: the Chats tab is the list or one chat. Wide: World or Chats on the left, a chat or the terminal beside it.
const listShown = computed(() => (phone.value ? tab.value === 'chats' : ui.left === 'chats'))
const chatShown = computed(() => (phone.value ? chatOpen.value : ui.pane === 'chat'))
// The open session ended: the page picks another one, and what you type next must not reach it. Back to the list instead.
let openIs: { id: string; name: string } | null = null
watch([chatOpen, selected, () => state.pending], () => {
  if (!phone.value || !chatOpen.value) { openIs = null; return }
  const now = selected.value
  if (!now) { if (!state.pending) closeChat() } // with a wait on: its terminal may be starting its next conversation (/clear)
  else if (openIs && now.id !== openIs.id && state.autoSelected) { showToast(`${openIs.name} has ended.`); closeChat() }
  else openIs = { id: now.id, name: nameOf(now) }
})
const chatList = ref<InstanceType<typeof ChatList> | null>(null)
/** The tab you are on again: back to its top, and Chats to the whole list. */
function goTab(t: Tab) { if (tab.value === t) chatList.value?.showAll(); if (tab.value !== t) { tab.value = t; void nextTick(() => scrollTo(0, 0)) } else scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' }) }
/** A chat opened from a person's card slides in over the page instead of taking the pane. */
const chatDrawer = computed(() => ui.chatDrawer && !!selected.value && !selected.value.ghost)
// Selecting a plain-terminal session (no chat) closes the drawer, so it does not pop back for the next one.
watch(selected, (s) => { if (!s || s.ghost) ui.chatDrawer = false })
const termShown = computed(() => (phone.value ? chatOpen.value && ui.phoneView === 'term' : ui.pane === 'term'))

function toChats() { ui.updatesOpen = false; updatesAt.value = undefined; ui.left = 'chats'; if (tab.value !== 'chats') goTab('chats') }
const todoCount = computed(() => openTodos(Object.values(state.todos)).length)
function startTodo(t: Todo) {
  ui.updatesOpen = false; updatesAt.value = undefined; ui.pane = 'chat'
  openNewTask(undefined, false, t)
  const w = t.repo && state.worlds.find((x) => x.repos.includes(t.repo!))
  if (w && newTaskWorld.value !== null) newTaskWorld.value = w.id
}
/** Left without starting: back to the list it was opened from. */
const updatesAt = ref<'next' | undefined>()
function closeNewTask(started?: boolean) { newTaskWorld.value = null; if (newTaskTodo.value && !started) { updatesAt.value = 'next'; ui.updatesOpen = true } }
function openNewTask(worldId?: string, run = false, todo?: Todo) {
  newTaskTodo.value = todo
  newTaskRun.value = run
  newTaskFixed.value = !!worldId
  const c = defaultWorld(state.worlds, { explicit: worldId, selectedWorldId: selected.value ? worldOf(selected.value)?.id : undefined, filter: state.filter })
  if (c.kind === 'world') newTaskWorld.value = c.id
  else if (c.kind === 'pick') newTaskWorld.value = ''
  else ui.worldsOpen = true // no worlds yet: creating one is the next step
}
const updating = ref(false)
const recovering = ref(false)
const dismissing = ref(false)
/** Why the last Resume all left sessions behind: shown on the banner, where the click was. */
const recoverFailed = ref<{ id: string; error: string }[]>([])
const recoverReasons = computed(() => [...new Set(recoverFailed.value.filter((f) => state.recoverable.some((s) => s.id === f.id)).map((f) => f.error))])
const updateError = ref('')
/** The session the update refusal names: only permission and question cards hold the server's pending requests. */
const unanswered = computed(() => needsYou.value.find((s) => s.card?.kind === 'permission' || s.card?.kind === 'question'))
async function onUpdate(force = false) {
  updating.value = true; updateError.value = ''
  const err = await updateNow(force)
  if (err) { updateError.value = err; updating.value = false }
}
async function onRecover() {
  recovering.value = true
  const r = await resumeAll()
  recovering.value = false
  if (!r) return
  recoverFailed.value = r.failed
  if (r.started.length) showToast(`Restoring ${r.started.length} saved conversation${r.started.length === 1 ? '' : 's'}…`)
}
async function onDismissRecovery() {
  dismissing.value = true
  for (const s of [...state.recoverable]) await dismissRecovery(s.id)
  dismissing.value = false
}
watch(phone, () => { if (chatOpen.value) closeChat() })
async function onNotify() {
  const r = await toggleNotifications()
  if (r === 'denied') showToast('Notifications are blocked. Allow them in the browser site settings.')
  else showToast(r === 'on' ? 'Notifications on. You will get one when a session needs you and this tab is hidden.' : 'Notifications off.')
}
function onMute() { toggleMute(); showToast(prefs.muted ? 'Sounds muted.' : 'Sounds on.') }
const split = computed(() => needSplit(needsYou.value))
const shown = computed(() => groups.value.filter((g) => state.filter === 'all' || g.world.id === state.filter))
/** The same object until the numbered sessions change, so rooms do not redraw for it. */
const numbers = computed<Record<string, number>>((prev) => {
  const ids = screenSessions.value.slice(0, 9).map((s) => s.id)
  return prev && ids.length === Object.keys(prev).length && ids.every((id, i) => prev[id] === i + 1) ? prev : Object.fromEntries(ids.map((id, i) => [id, i + 1]))
})
const count = (st: string) => sessionList.value.filter((s) => s.state === st).length

const dialogOpen = () => help.value || newTaskWorld.value !== null || ui.recentOpen || ui.worldsOpen || ui.phoneOpen || ui.devicesOpen || ui.jobsOpen || ui.updatesOpen || ui.awayOpen || ui.putSession !== null || ui.moveSession !== null || ui.changes !== null
// While you were away: opens by itself when you come back to the page. In the middle of something it is a line you can press.
/** The away time these sessions are new enough for. */
const awayReady = ref(0)
const awayList = computed(() => (awayNew.value && awayNew.value.to === awayReady.value ? awayRows(sessionList.value, awayNew.value) : null))
const awayHeld = computed(() => (awayNew.value ? awayRuns(runsNeedingYou.value, awayNew.value).rows.length : 0))
const awayNews = computed(() => !!awayList.value && awayList.value.rows.length + awayHeld.value > 0)
watch(awayList, (l) => l?.rows.forEach((r) => { if (r.id) awayListed.add(r.id) }))
/** The line says the same as the page. */
const awayLine = computed(() => (awayNew.value ? awayText(awayRows(sessionList.value, awayNew.value, awayListed).rows, awayHeld.value) : ''))
/** The click that brings you back is not yet use; a key is, as it goes on into what you type. */
let used = 0, lastInput = Date.now(), here = Date.now()
watch(() => awayNew.value?.to, async (to) => {
  if (!to) return
  awayListed.clear()
  await freshSessions()
  if (awayNew.value?.to !== to) return
  awayReady.value = to
  if (!awayNews.value) awaySeen() // nothing happened
  else if (!dialogOpen() && !ui.captureOpen && !document.querySelector('.ph-dim, .viewer') && Date.now() - used > 60_000) ui.awayOpen = true
})
watch(awayNews, (on) => { if (!on && awayList.value) awaySeen(Date.now() - lastInput < 60_000) }) // all of it is dealt with; without a list a longer time away has just replaced it
const onHere = () => {
  if (document.hidden || !state.loaded) return
  if (awayNew.value && Date.now() - here > 10 * 60_000) void freshSessions() // the phone slept with the line at the top
  here = Date.now()
  void visit()
}
const onUse = (e: Event) => {
  const t = Date.now()
  if (e.type === 'keydown' || t - lastInput < 3600_000) used = t
  lastInput = here = t
  if (state.loaded) void visit(5 * 60_000)
}
watch(() => state.loaded, onHere)
function closeAway() { ui.awayOpen = false; if (awayNew.value) showToast('You can open it again from Updates for a day.'); awaySeen() }
function closeDialogs() { if (ui.awayOpen) closeAway(); help.value = false; newTaskWorld.value = null; ui.worldsOpen = false; ui.recentOpen = false; ui.phoneOpen = false; ui.devicesOpen = false; ui.jobsOpen = false; ui.updatesOpen = false; ui.putSession = null; ui.moveSession = null; ui.changes = null }
// Phone: a window is a page there, so it gets a history entry and Back closes it.
const capture = ref<InstanceType<typeof CaptureDialog> | null>(null)
let dialogEntry = false
/** A page or picture over the window is on top: its entry has to stay the last one. Both are asked: Forward can bring back an entry whose page is gone. */
const over = () => (history.state?.awPrepare || history.state?.awViewer) && document.querySelector('.pu,.viewer')
function pushDialog() { dialogEntry = true; history.pushState({ ...history.state, awDialog: true }, '') }
/** False when it has to stay: a recording is running. */
function dismissDialogs(): boolean {
  if (ui.captureOpen && capture.value?.dismiss() === false) return false
  closeDialogs()
  return true
}
watch([() => dialogOpen() || ui.captureOpen, phone], ([open, narrow]) => {
  if (!open) { if (dialogEntry) { dialogEntry = false; if (history.state?.awDialog) { backing = true; history.back() } } return }
  if (!narrow || dialogEntry || over()) return // unfolded: its entry stays, so Back still closes it
  // Opened from a menu: that menu's own entry leaves first.
  if (!history.state?.awSheet) return pushDialog()
  window.addEventListener('popstate', () => { if (!dialogEntry && (dialogOpen() || ui.captureOpen)) pushDialog() }, { once: true })
})
function onKey(e: KeyboardEvent) {
  const a = routeKey({
    key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey,
    typing: isTypingTarget(e.target), onControl: isControlTarget(e.target), overlayOpen: dialogOpen() || chatDrawer.value || ui.needsOpen,
  })
  if (!a) return
  e.preventDefault()
  if (a.kind === 'next') selectNext()
  else if (a.kind === 'jump') { const s = screenSessions.value[a.index]; if (s) select(s.id) }
  else if (a.kind === 'help') help.value = !help.value
  else if (a.kind === 'new-task') openNewTask()
  else if (a.kind === 'catchup') { if (selected.value && !selected.value.catchupRunning) requestCatchup(selected.value.id) }
  else if (a.kind === 'worlds') ui.worldsOpen = true
  else if (a.kind === 'changes') { const s = selected.value; if (s?.changes?.files.length) ui.changes = s.id; else showToast(s ? 'This session has not changed any files yet.' : 'Select a session first.') }
  else if (a.kind === 'recent') { ui.recentRepo = null; ui.recentOpen = true }
  else if (a.kind === 'terminal') focusTerminal()
  else if (a.kind === 'leave-terminal') (document.activeElement as HTMLElement | null)?.blur()
  else if (a.kind === 'mute') onMute()
  else if (ui.worldsOpen && worldsPanel.value?.escape()) return
  else if (chatDrawer.value && !dialogOpen()) ui.chatDrawer = false
  else if (ui.needsOpen && !dialogOpen()) ui.needsOpen = false
  else closeDialogs()
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
const toastOn = ref(false)
watch(() => state.toast?.n, () => {
  toastOn.value = true
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toastOn.value = false }, Math.min(10_000, Math.max(2800, (state.toast?.text.length ?? 0) * 55)))
})
// If the filtered world disappears, show everything again.
watch(groups, (g) => { if (state.filter !== 'all' && !g.some((x) => x.world.id === state.filter)) state.filter = 'all' })

onMounted(() => { document.addEventListener('visibilitychange', onHere); window.addEventListener('focus', onHere); document.addEventListener('pointerdown', onUse, true); document.addEventListener('keydown', onUse, true); connect(); startClock(); window.addEventListener('keydown', onKey); window.addEventListener('popstate', onPop); wq.addEventListener('change', onWq); document.addEventListener('pointerdown', onOutside) })
onBeforeUnmount(() => { document.removeEventListener('visibilitychange', onHere); window.removeEventListener('focus', onHere); document.removeEventListener('pointerdown', onUse, true); document.removeEventListener('keydown', onUse, true); window.removeEventListener('keydown', onKey); window.removeEventListener('popstate', onPop); wq.removeEventListener('change', onWq); document.removeEventListener('pointerdown', onOutside) })
</script>

<template>
  <div class="wrap">
    <header v-if="!phone" class="top">
      <h1 class="brand"><i aria-hidden="true" />Agent Worlds</h1>
      <div class="stats" aria-label="Summary">
        <span class="stat opt"><b>{{ sessionList.length }}</b> sessions</span>
        <span class="stat"><span class="dot working" /><b>{{ count('working') }}</b> working</span>
        <span class="stat need"><span class="dot waiting" /><b>{{ split.waiting }}</b> waiting on you · <b>{{ split.review }}</b> failed</span>
        <span class="stat opt"><span class="dot" /><b>{{ count('idle') }}</b> idle</span>
      </div>
      <button class="hdr-btn cap-btn" title="Record or upload a voice note or meeting; what it asks for goes on your to-do list" @click="ui.captureOpen = true">
        <i class="cap-mic" aria-hidden="true" />Capture<span v-if="captureWaiting" class="count" :aria-label="`${captureWaiting} waiting`">{{ captureWaiting }}</span>
      </button>
      <button class="hdr-btn" title="What was done, what runs now and what is next" @click="ui.updatesOpen = true">Updates<span v-if="todoCount" class="count quiet">{{ todoCount }} to do</span></button>
      <div class="ctrl">
        <nav class="filters" aria-label="Show world">
          <button :aria-pressed="state.filter === 'all'" @click="state.filter = 'all'">All worlds</button>
          <button v-for="g in groups" :key="g.world.id" :aria-pressed="state.filter === g.world.id" @click="state.filter = g.world.id">{{ g.world.name }}</button>
        </nav>
        <button class="hdr-btn" title="One task through plan, review, build and review, each step on its own agent" @click="openNewTask(undefined, true)">New run</button>
        <button class="hdr-btn" @click="ui.worldsOpen = true"><kbd>W</kbd> Manage worlds</button>
        <label class="world-design">World design
          <select v-model="ui.worldDesign" class="hdr-btn" aria-label="World design">
            <option value="classic">Classic</option>
            <option value="illustrated">Illustrated</option>
          </select>
        </label>
        <label class="world-design" title="Full height: the world and the terminal or chat side by side at full height; Needs you and the details open from a button">Layout
          <select v-model="ui.layout" class="hdr-btn" aria-label="Layout">
            <option value="full">Full height</option>
            <option value="stacked">Stacked</option>
          </select>
        </label>
        <button class="hdr-btn" @click="ui.recentRepo = null; ui.recentOpen = true"><kbd>R</kbd> Recent sessions</button>
        <button class="hdr-btn toggle" :aria-pressed="!prefs.muted" title="Sound for new requests (M)" @click="onMute"><i aria-hidden="true" />Sound {{ prefs.muted ? 'off' : 'on' }}</button>
        <button v-if="notifySupported" class="hdr-btn toggle" :aria-pressed="prefs.notify" @click="onNotify"><i aria-hidden="true" />Notifications {{ prefs.notify ? 'on' : 'off' }}</button>
        <button class="hdr-btn" @click="ui.phoneOpen = true">Connect a device</button>
        <button class="hdr-btn" @click="ui.devicesOpen = true">Devices</button>
        <button class="hdr-btn" title="Tests, builds and CI jobs running and waiting on this computer" @click="ui.jobsOpen = true">Jobs</button>
        <button class="hdr-btn" aria-label="Keyboard shortcuts" @click="help = true"><kbd>?</kbd> Shortcuts</button>
      </div>
    </header>
    <div v-if="state.update || updating" class="banner update" role="status">
      <span>{{ updating ? 'Updating… the page reloads when the new version is up. Your sessions keep running.' : 'A new version of Agent Worlds is ready.' }}</span>
      <button v-if="!updating" class="btn primary" @click="onUpdate()">Update now</button>
      <button v-if="!updating && /will end/.test(updateError)" class="btn" @click="onUpdate(true)">Update anyway</button>
      <button v-if="!updating && /waiting for your answer/.test(updateError) && unanswered" class="btn" @click="select(unanswered.id)">Show it</button>
      <pre v-if="updateError" class="err">{{ updateError }}</pre>
    </div>
    <div v-else-if="!state.connected" class="banner" role="alert">Disconnected from the server. Reconnecting… what you see may be out of date.</div>
    <div v-if="state.connected && state.recoverable.length" class="banner recovery" role="status">
      <span><b>{{ state.recoverable.length }}</b> session{{ state.recoverable.length === 1 ? '' : 's' }} interrupted when this computer or Agent Worlds stopped.</span>
      <button class="btn primary" :disabled="recovering || dismissing" @click="onRecover">{{ recovering ? 'Resuming…' : 'Resume all' }}</button>
      <button class="btn" @click="ui.recentRepo = null; ui.recentOpen = true">Review individually</button>
      <button class="btn" :disabled="recovering || dismissing" title="Remove this restart reminder without deleting the agents' saved conversations" @click="onDismissRecovery">Dismiss reminder</button>
      <p v-if="recoverReasons.length" class="err">Could not resume: {{ recoverReasons.join('; ') }}. <b>Dismiss reminder</b> keeps the conversation in Recent sessions.</p>
    </div>
    <div v-if="awayList && awayNews && !ui.awayOpen" class="banner away" role="status">
      <span><b>While you were away:</b> {{ awayLine }}.</span>
      <button class="btn" @click="ui.awayOpen = true">Show</button>
      <button class="btn" @click="closeAway">Dismiss</button>
    </div>
    <p v-if="!state.loaded" class="loading">Waiting for the server…</p>
    <nav v-if="!phone && state.loaded" class="views" aria-label="Show">
      <button :aria-pressed="ui.left === 'world'" @click="ui.left = 'world'">World</button>
      <button :aria-pressed="ui.left === 'chats'" @click="ui.left = 'chats'">Chats<span v-if="needsYou.length" class="count">{{ needsYou.length }}</span></button>
      <span class="views-gap" />
      <button :aria-pressed="ui.pane === 'chat'" @click="ui.pane = 'chat'">Conversation</button>
      <button :aria-pressed="ui.pane === 'term'" @click="ui.pane = 'term'">Terminal</button>
      <button v-if="fullLayout" :class="['needs-btn', { on: needsYou.length }]" :aria-expanded="ui.needsOpen" aria-controls="needs-panel" @click="ui.needsOpen = !ui.needsOpen">Needs you<span class="count">{{ needsYou.length }}</span></button>
    </nav>
    <div v-if="state.loaded" :class="['layout', { full: fullLayout }]">
      <div ref="mainCol" :class="['main-col', { 'chats-mode': !phone && ui.left === 'chats', split: sideBySide }]" :style="sideBySide ? { '--split': `${ui.split}%` } : undefined">
        <ChatList v-if="listShown" ref="chatList" @new-task="ui.pane = 'chat'; openNewTask()" />
        <section v-show="phone ? tab === 'rooms' : ui.left === 'world'" :class="['worlds', ui.worldDesign, { single: state.filter !== 'all' || shown.length === 1, campus: ui.worldDesign === 'illustrated' && state.filter === 'all' && shown.length > 1 }]" aria-label="Worlds">
          <div v-if="phone" class="ph-title"><h1>Rooms</h1></div>
          <nav v-if="phone && groups.length > 1" class="chat-worlds" aria-label="Show world">
            <button :aria-pressed="state.filter === 'all'" @click="state.filter = 'all'">All</button>
            <button v-for="g in groups" :key="g.world.id" :aria-pressed="state.filter === g.world.id" :style="{ '--tint': g.world.color }" @click="state.filter = g.world.id">{{ g.world.name }}</button>
          </nav>
          <div v-if="!state.worlds.length" class="empty-world">
            <h2>Create your first world</h2>
            <p class="why">A world is a named group of repos. Its sessions get their own room.</p>
            <button class="btn primary" @click="ui.worldsOpen = true">Create your first world</button>
          </div>
          <Room v-for="g in shown" :key="g.world.id" :group="g" :numbers="numbers" @new-task="openNewTask" />
          <WorldConnections v-if="ui.worldDesign === 'illustrated' && state.filter === 'all' && shown.length > 1 && shown.length <= 6" :worlds="shown.map(g => g.world.id)" />
        </section>
        <div v-if="sideBySide" class="splitter" role="separator" aria-orientation="vertical" aria-label="Resize the world and the terminal" tabindex="0" :aria-valuenow="ui.split" aria-valuemin="25" aria-valuemax="75" title="Drag to resize" @pointerdown="onSplitDown" @keydown="onSplitKey" @dblclick="ui.split = 45" />
        <ChatView v-if="chatShown && !chatDrawer" :class="{ 'ph-off': phone && ui.phoneView !== 'chat' }" />
        <TerminalPanel v-show="termShown" />
      </div>
      <aside id="needs-panel" :class="{ floating: fullLayout, open: ui.needsOpen }" :aria-label="fullLayout ? 'Needs you and details' : undefined">
        <Inbox v-if="!phone" v-show="fullLayout || ui.left !== 'chats'" />
        <Detail v-show="!phone || (chatOpen && ui.phoneView === 'details')" />
      </aside>
    </div>
    <template v-if="phone && state.loaded">
      <PhoneSession v-if="chatOpen" @back="closeChat" />
      <ChangesDialog v-if="chatOpen && ui.phoneView === 'changes' && selected" :id="selected.id" :key="selected.id" embedded />
      <PhoneBar v-if="!chatOpen" :tab="tab" :captures="captureWaiting" @go="goTab" @new="ui.pane = 'chat'; openNewTask()" @new-run="ui.pane = 'chat'; openNewTask(undefined, true)" @mute="onMute" @notify="onNotify" />
    </template>
    <HelpOverlay v-if="help" @close="help = false" />
    <WorldsPanel v-if="ui.worldsOpen" ref="worldsPanel" @close="ui.worldsOpen = false" />
    <PhoneDialog v-if="ui.phoneOpen" @close="ui.phoneOpen = false" @devices="ui.phoneOpen = false; ui.devicesOpen = true" />
    <Transition :css="false" @leave="leaveOverlay"><DevicesPage v-if="ui.devicesOpen" @close="ui.devicesOpen = false" @connect="ui.devicesOpen = false; ui.phoneOpen = true" /></Transition>
    <Transition :css="false" @leave="leaveOverlay"><UpdatesPage v-if="ui.updatesOpen" :at="updatesAt" @close="ui.updatesOpen = false; updatesAt = undefined" @start="startTodo" @chats="toChats" @away="ui.updatesOpen = false; updatesAt = undefined; ui.awayOpen = true" /></Transition>
    <Transition :css="false" @leave="leaveOverlay"><AwayPage v-if="ui.awayOpen && away" :key="away.to" :away="away" @close="closeAway" @leave="ui.awayOpen = false" @chats="ui.awayOpen = false; toChats()" @updates="ui.awayOpen = false; ui.updatesOpen = true" /></Transition>
    <Transition :css="false" @leave="leaveOverlay"><JobsPage v-if="ui.jobsOpen" @close="ui.jobsOpen = false" /></Transition>
    <MoveSessionDialog v-if="ui.moveSession" :session-id="ui.moveSession" @close="ui.moveSession = null" />
    <PutInWorldDialog v-if="ui.putSession" :session-id="ui.putSession" @close="ui.putSession = null" @open-worlds="ui.worldsOpen = true" />
    <div v-if="ui.drag" class="drag-tag" :style="{ left: `${ui.drag.x}px`, top: `${ui.drag.y}px` }" aria-hidden="true">
      {{ state.sessions[ui.drag.id]?.repoName }}<template v-if="ui.drag.over && ui.drag.over !== state.sessions[ui.drag.id]?.worldId"> → {{ state.worlds.find((w) => w.id === ui.drag!.over)?.name }}</template>
    </div>
    <Transition name="hq-drawer">
      <aside v-if="chatDrawer" class="hq-drawer" aria-label="Conversation">
        <button class="hq-x hq-drawer-x" aria-label="Close the conversation" @click="ui.chatDrawer = false">×</button>
        <ChatView />
      </aside>
    </Transition>
    <ChangesDialog v-if="ui.changes" :id="ui.changes" @close="ui.changes = null" />
    <RecentDialog v-if="ui.recentOpen" @close="ui.recentOpen = false" />
    <Transition :css="false" @leave="leaveOverlay"><CaptureDialog v-if="ui.captureOpen" ref="capture" @close="ui.captureOpen = false" @start="(t) => { ui.captureOpen = false; startTodo(t) }" @session="(s) => { ui.captureOpen = false; if (ui.pane === 'chat' || !s.tmux) openChat(s.id); else openSession(s.id) }" @list="ui.captureOpen = false; updatesAt = 'next'; ui.updatesOpen = true" /></Transition>
    <NewTaskDialog v-if="newTaskWorld !== null" :world-id="newTaskWorld" :run="newTaskRun" :fixed-world="newTaskFixed" :todo="newTaskTodo" @close="closeNewTask" />
    <div :class="['toast', { on: toastOn }]" role="status"><span>{{ state.toast?.text }}</span><button v-if="toastOn" aria-label="Close this message" @click="toastOn = false">×</button></div>
  </div>
</template>
