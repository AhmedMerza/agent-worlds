<script lang="ts">
import { ref as keep } from 'vue'
import type { Updates as Answer } from '../types'
/** What each period showed last, also after the page was closed: it shows at once, while it is asked again. */
const known = keep<Record<string, Answer>>({})
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Session, Todo } from '../types'
import { away, fetchUpdates, needsYou, openChat, openSession, sessionList, state, ui } from '../store'
import { ageText, chatPreview, fmtWait, nameOf, nowText, since, stateLabel, waitMinutes } from '../logic'
import { dateValue, dayStart, doneTodos, openTodos, otherWork, periodOf, periodText, type PeriodId } from '../updates'
import { enterRow, leaveOverlay, leaveRow, openOverlay } from '../motion'
import { leftText } from '../away'
import DoneList from './DoneList.vue'
import TodoList from './TodoList.vue'
import PeriodPicker from './PeriodPicker.vue'
import PrepareUpdate from './PrepareUpdate.vue'
import { picksOf } from '../updateMessage'

/** What was done in a period, what runs or is stuck now, and what is next. Wide: side by side. Narrow: one at a time. */
const props = defineProps<{ at?: View }>()
const emit = defineEmits<{ away: []; close: []; start: [todo: Todo]; chats: [] }>()
const picked = ref<PeriodId>('today')
const first = ref(dateValue(dayStart(Date.now(), -6))), last = ref(dateValue(Date.now()))
/** The day stays the one you started on while you prepare an update: at midnight the text you are writing must not go away. */
const preparing = ref(false)
const clock = ref(state.now)
watch([() => state.now, preparing], () => { if (!preparing.value) clock.value = state.now })
/** The same object while the day is the same, so the clock does not reload the list. */
const period = computed<ReturnType<typeof periodOf>>((prev) => {
  const p = periodOf(picked.value, clock.value, first.value, last.value)
  return p && prev && p.from === prev.from && p.to === prev.to ? prev : p
})

const key = computed(() => (period.value ? `${period.value.from}-${period.value.to}` : ''))
const data = computed(() => known.value[key.value] ?? null)
const loading = ref(false)
const error = ref('')
const askedAt = ref(0)
let asked = 0
async function load() {
  const p = period.value, k = key.value, mine = ++asked
  if (!p) { loading.value = false; return }
  loading.value = true; error.value = ''
  const r = await fetchUpdates(p.from, p.to)
  if (r.ok) known.value[k] = r.data
  if (mine === asked) askedAt.value = Date.now()
  if (mine !== asked) return
  loading.value = false
  if (!r.ok) error.value = r.error
}
watch(period, load)

const todos = computed(() => Object.values(state.todos))
const ticked = computed(() => (period.value ? doneTodos(todos.value, period.value, data.value?.changes ?? []) : []))
/** A site that could not be asked: its work is unknown, so the count is a least, and never a plain 0. */
const doneCount = computed(() => {
  if (!data.value) return null
  const n = data.value.changes.length + ticked.value.length
  return data.value.errors.length ? (n ? `${n}+` : null) : String(n)
})
/** The longest wait first. */
const stuck = computed(() => [...needsYou.value].sort((a, b) => since(a) - since(b)))
const FEW = 5
const allStuck = ref(false)
const working = computed(() => sessionList.value.filter((s) => !s.parent && (s.state === 'working' || s.state === 'starting')))
const others = computed(() => (period.value && data.value ? otherWork(data.value.work, new Set([...needsYou.value, ...working.value].map((s) => s.id)), period.value, state.now) : []))
const resting = computed(() => sessionList.value.filter((s) => !s.parent && !needsYou.value.includes(s) && !working.value.includes(s)).length)
const next = computed(() => openTodos(todos.value).length)

/** Everything that can go in an update to someone else, for the period shown. */
/** While you type other dates there may be no period for a moment: the last good one stays. */
const lastPeriod = ref(period.value)
watch(period, (p) => { if (p) lastPeriod.value = p })
const picks = computed(() => {
  if (!period.value || !data.value) return []
  const running = state.now >= period.value.from && state.now < period.value.to
  return picksOf(data.value, ticked.value, running ? [...working.value, ...stuck.value.filter((s) => !s.parent)] : [], others.value, openTodos(todos.value))
})

type View = 'done' | 'now' | 'next'
const view = ref<View>(props.at ?? 'done')
const VIEWS = computed<{ id: View; label: string; n: number | string | null }[]>(() => [
  { id: 'done', label: 'Done', n: doneCount.value }, { id: 'now', label: 'Now', n: needsYou.value.length + working.value.length }, { id: 'next', label: 'To-do', n: next.value },
])
const body = ref<HTMLElement | null>(null)
watch(view, () => { if (body.value) body.value.scrollTop = 0 })
function show(s: Session) { emit('close'); if (ui.pane === 'chat' || !s.tmux) openChat(s.id); else openSession(s.id) }

/** Now and To-do fill in on the next two frames, so opening the page does not drop any. */
const filled = ref(0)
function fill() { if (++filled.value < 2) requestAnimationFrame(fill) }

const root = ref<HTMLElement | null>(null)
const closeBtn = ref<HTMLButtonElement | null>(null)
const opener = document.activeElement
let motion: ReturnType<typeof openOverlay> = null
let timer: ReturnType<typeof setInterval>
onMounted(() => {
  motion = openOverlay(root.value!, root.value!, opener?.tagName === 'BUTTON' ? opener : null, matchMedia('(max-width: 899px)').matches, true)
  void nextTick(() => closeBtn.value?.focus({ preventScroll: true }))
  void load()
  requestAnimationFrame(() => requestAnimationFrame(fill))
  timer = setInterval(() => { if (!document.hidden && period.value && state.now < period.value.to) void load() }, 120_000)
})
onUnmounted(() => { asked++; clearInterval(timer); motion?.revert(); (opener as HTMLElement | null)?.focus?.({ preventScroll: true }) })
</script>

<template>
  <div ref="root" class="updates" role="dialog" aria-modal="true" aria-labelledby="updates-title">
    <header class="up-top" :inert="preparing" data-enter>
      <h2 id="updates-title">Updates</h2>
      <button ref="closeBtn" class="btn close" @click="emit('close')">Close</button>
    </header>
    <nav class="up-seg" :inert="preparing" aria-label="Show" :style="{ '--at': VIEWS.findIndex((v) => v.id === view) }" data-enter>
      <i aria-hidden="true" />
      <button v-for="v in VIEWS" :key="v.id" :aria-pressed="view === v.id" @click="view = v.id">{{ v.label }}<b v-if="v.n !== null">{{ v.n }}</b></button>
    </nav>

    <div ref="body" :inert="preparing" class="up-body" :data-view="view">
      <section class="up-done" aria-labelledby="up-done-h" data-enter>
        <h3 id="up-done-h"><span class="up-h">Done <b v-if="doneCount !== null">{{ doneCount }}</b></span><span v-if="period" class="up-when">{{ periodText(period) }}</span></h3>
        <PeriodPicker v-model:picked="picked" v-model:first="first" v-model:last="last" :valid="!!period" />
        <button class="btn up-prepare" :disabled="!lastPeriod" @click="preparing = true">Prepare update<span>A short message for your boss or team</span></button>
        <button v-if="away && state.now - away.to < 86_400_000" class="btn up-prepare" @click="emit('away')">While you were away<span>Since {{ leftText(away.from, state.now) }}</span></button>
        <DoneList v-if="period" :key="key" :period="period" :data="data" :loading="loading" :asked-at="askedAt" :error="error" :todos="ticked" :others="others" @retry="load" />
      </section>

      <section class="up-now" aria-labelledby="up-now-h" data-enter>
        <h3 id="up-now-h"><span class="up-h">Now</span></h3>
        <template v-if="filled > 1">
        <h4>Stuck, waiting for you <b>{{ needsYou.length }}</b></h4>
        <p v-if="!needsYou.length" class="up-none">Nothing is waiting for you.</p>
        <TransitionGroup tag="ul" class="up-rows" move-class="team-move" :css="false" @enter="enterRow" @leave="leaveRow">
          <li v-for="s in allStuck ? stuck : stuck.slice(0, FEW)" :key="s.id"><button class="up-row" @click="show(s)">
            <span :class="['dot', s.state]" />
            <span class="up-main"><b dir="auto">{{ nameOf(s) }}</b><span dir="auto" class="up-ask">{{ chatPreview(s.card!) }}</span><span class="up-sub">{{ s.repoName }} · {{ s.state === 'error' ? `stopped ${ageText(since(s), state.now)}` : fmtWait(waitMinutes(s, state.now)) }}</span></span>
          </button></li>
        </TransitionGroup>
        <button v-if="stuck.length > FEW" class="linkbtn up-all" :aria-expanded="allStuck" @click="allStuck = !allStuck">{{ allStuck ? 'Show fewer' : `Show all ${stuck.length}` }}</button>
        <h4>Working on <b>{{ working.length }}</b></h4>
        <p v-if="!working.length" class="up-none">No session is working right now.</p>
        <TransitionGroup tag="ul" class="up-rows" move-class="team-move" :css="false" @enter="enterRow" @leave="leaveRow">
          <li v-for="s in working" :key="s.id"><button class="up-row" @click="show(s)">
            <span :class="['dot', s.state]" />
            <span class="up-main"><b dir="auto">{{ nameOf(s) }}</b><span class="up-sub">{{ s.repoName }} · {{ s.busy || s.state === 'starting' ? stateLabel(s, state.now) : nowText(s.now) }}</span></span>
          </button></li>
        </TransitionGroup>
        <p v-if="resting" class="up-none">{{ resting }} more open {{ resting === 1 ? 'session is' : 'sessions are' }} waiting for a next task. <button class="linkbtn" @click="emit('chats')">See them in Chats</button></p>
        </template>
      </section>

      <section class="up-next" aria-labelledby="up-next-h" data-enter>
        <h3 id="up-next-h"><span class="up-h">To-do <b>{{ next }}</b></span></h3>
        <TodoList v-if="filled" @start="(t) => emit('start', t)" @open="show" />
      </section>
    </div>
    <Transition :css="false" @leave="leaveOverlay"><PrepareUpdate v-if="preparing && lastPeriod" :period="lastPeriod" :ready="!!period && !!data" :loading="loading" :error="error" :groups="picks" :missing="data?.errors.map((e) => e.host) ?? []" @close="preparing = false" @retry="load">
      <div @click="clock = state.now"><PeriodPicker v-model:picked="picked" v-model:first="first" v-model:last="last" :valid="!!period" /></div>
    </PrepareUpdate></Transition>
  </div>
</template>
