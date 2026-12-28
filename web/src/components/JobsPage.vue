<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import type { JobsInfo, LocalJob } from '../types'
import { jobsInfo, openChat, showToast, state } from '../store'
import { copyText } from '../clipboard'
import { durationText, nameOf } from '../logic'
import { enterRow, leaveRow, openOverlay } from '../motion'

const emit = defineEmits<{ close: [] }>()
const info = ref<JobsInfo | null>(null)
const error = ref('')
type Group = LocalJob['lane'] | 'ci'
/** One kind only, picked on its card. */
const only = ref<Group | null>(null)
const show = (g: Group) => !only.value || only.value === g
const opened = ref(new Set<string>())
const STEP = 5
const shownWaiting = ref(STEP)

async function load() {
  const r = await jobsInfo()
  if (!r.ok) { error.value = r.error; return }
  const first = !info.value
  error.value = ''; info.value = r.data
  // The cards arrive with the first answer, after the page itself has opened.
  if (first) void nextTick(() => root.value?.querySelectorAll('.job-card').forEach((c) => enterRow(c, () => {})))
}
let timer: ReturnType<typeof setInterval>
const root = ref<HTMLElement | null>(null)
const closeBtn = ref<HTMLButtonElement | null>(null)
const opener = document.activeElement
let motion: ReturnType<typeof openOverlay> = null
onMounted(() => {
  motion = openOverlay(root.value!, root.value!, opener?.tagName === 'BUTTON' ? opener : null, matchMedia('(max-width: 899px)').matches, true)
  closeBtn.value?.focus({ preventScroll: true })
  void load(); timer = setInterval(() => { if (!document.hidden) void load() }, 5000)
})
onUnmounted(() => { clearInterval(timer); motion?.revert(); (opener as HTMLElement | null)?.focus?.({ preventScroll: true }) })

const LANE: Record<Group, string> = { test: 'Tests', batch: 'Builds and big jobs', owner: 'Your own runs', ci: 'GitLab CI' }
const KIND: Record<LocalJob['lane'], string> = { test: 'Test', batch: 'Big job', owner: 'Yours' }
const cards = computed(() => [
  ...(info.value?.queue?.lanes ?? []).map((l) => ({ key: l.lane as Group, used: l.used, cap: l.cap as number | null, foot: l.waiting ? `${l.waiting} waiting` : 'none waiting' })),
  ...(info.value?.ci ? [{ key: 'ci' as Group, used: info.value.ci.length, cap: null, foot: 'on this computer' }] : []),
])
const jobs = computed(() => info.value?.queue?.jobs.filter((j) => show(j.lane)) ?? [])
/** What looks stuck first, then the longest running. */
const running = computed(() => jobs.value.filter((j) => j.state === 'running').sort((a, b) => Number(!!b.quietSince) - Number(!!a.quietSince) || a.since - b.since))
const waiting = computed(() => jobs.value.filter((j) => j.state === 'waiting'))
const ci = computed(() => (show('ci') ? info.value?.ci ?? [] : []))
const stuck = computed(() => info.value?.queue?.jobs.filter((j) => j.quietSince).length ?? 0)
const ago = (t: number) => durationText((info.value?.at ?? 0) - t)
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const folder = (j: LocalJob) => j.folder?.split('/').filter(Boolean).pop() ?? ''
const loadPct = computed(() => (info.value ? Math.min(100, (info.value.load / info.value.cpus) * 100) : 0))
const sessionOf = (j: LocalJob) => (j.pane ? Object.values(state.sessions).find((s) => s.tmux?.pane === j.pane) : undefined)
function openSession(id: string) {
  // On a phone this page has its own history entry, and leaving takes one Back: a chat opened before that would be the thing it closes.
  if (history.state?.awDialog) window.addEventListener('popstate', () => openChat(id), { once: true })
  else openChat(id)
  emit('close')
}
/** Words to send to any session: this page itself stops nothing. */
async function copyRequest(j: LocalJob) {
  const text = `A job on this computer looks stuck. It has run for ${ago(j.since)} and done almost no work for ${ago(j.quietSince!)}. Check that it is really stuck, and if so stop only this job: process ${j.id}, in ${j.folder ?? 'an unknown folder'}, command: ${j.command}`
  showToast(await copyText(text) ? 'Copied. Send it in a chat that is not waiting for your answer.' : 'Could not copy. Ask a session to check process ' + j.id + '.')
}
function toggle(id: string) { const s = new Set(opened.value); if (!s.delete(id)) s.add(id); opened.value = s }
</script>

<template>
  <div ref="root" class="devices jobs" role="dialog" aria-modal="true" aria-labelledby="jobs-title">
    <header class="devices-top" data-enter>
      <h2 id="jobs-title">Jobs</h2>
      <p class="soon">Tests, builds and CI running on this computer.</p>
      <button ref="closeBtn" class="btn close" @click="emit('close')">Close</button>
    </header>
    <p v-if="error" class="err devices-err" role="alert">{{ error }}<template v-if="info"> This list is from {{ clock(info.at) }}.</template> <button class="linkbtn" @click="load">Try again</button></p>
    <p v-if="!info && !error" class="soon jobs-loading">Looking at what is running…</p>
    <div v-if="info" class="jobs-body">
      <div v-if="info.queue?.pausedSince || stuck" class="jobs-notes" role="status">
        <p v-if="info.queue?.pausedSince"><b>New tests and builds are paused</b> since {{ clock(info.queue.pausedSince) }}, usually because this computer is too busy. Running jobs go on.</p>
        <p v-if="stuck"><b>{{ stuck === 1 ? '1 job looks stuck' : `${stuck} jobs look stuck` }}</b> and {{ stuck === 1 ? 'takes' : 'take' }} a place that waiting jobs need. Press <b>Copy a request</b> on it and send that in a chat that is not waiting for your answer. The job leaves this list once it has stopped.</p>
      </div>
      <div class="job-cards">
        <button v-for="(c, i) in cards" :key="c.key" class="job-card" :aria-pressed="only === c.key" :data-index="i" @click="only = only === c.key ? null : c.key">
          <span class="job-card-name">{{ LANE[c.key] }}</span>
          <span class="job-fig"><b>{{ c.used }}</b> <template v-if="c.cap">of {{ c.cap }} running</template><template v-else>running</template></span>
          <span v-if="c.cap" class="job-slots" aria-hidden="true"><i v-for="n in Math.max(c.cap, c.used)" :key="n" :class="{ on: n <= c.used }" /></span>
          <span class="soon">{{ c.foot }}</span>
        </button>
        <div class="job-card" :data-index="cards.length">
          <span class="job-card-name">This computer</span>
          <span class="job-fig"><b>{{ Math.round(info.load) }}</b> {{ Math.round(info.load) === 1 ? 'task' : 'tasks' }} for {{ info.cpus }} cores</span>
          <span class="meter" aria-hidden="true"><i :style="{ width: `${loadPct}%`, background: info.load > info.cpus ? 'var(--wait)' : 'var(--work)' }" /></span>
          <span class="soon">{{ info.load > info.cpus ? 'too busy' : 'room to spare' }}</span>
        </div>
      </div>

      <div class="jobs-cols">
        <section v-if="info.queue && only !== 'ci'" aria-labelledby="jobs-run">
          <h3 id="jobs-run" class="sec">Running tests and builds <span class="dev-count">{{ running.length }}</span></h3>
          <p v-if="!running.length" class="hint">Nothing is running{{ only ? ' here' : '' }}{{ info.queue.pausedSince ? ': new jobs are paused' : '' }}.</p>
          <TransitionGroup tag="ul" class="dev-rows" :css="false" appear @enter="enterRow" @leave="leaveRow">
            <li v-for="(j, i) in running" :key="j.id" :class="['job-row', { stuck: j.quietSince }]" :data-index="i">
              <button class="job-cmd" :aria-expanded="opened.has(j.id)" title="Show the whole command" @click="toggle(j.id)"><code>{{ j.command }}</code></button>
              <span class="job-time">{{ ago(j.since) }}</span>
              <span v-if="j.quietSince" class="job-stuck"><b>Looks stuck</b> almost no work done for {{ ago(j.quietSince) }} <button class="btn" @click="copyRequest(j)">Copy a request to stop it</button></span>
              <span class="job-meta"><span class="tag">{{ KIND[j.lane] }}</span><button v-if="sessionOf(j)" class="linkbtn" @click="openSession(sessionOf(j)!.id)">{{ nameOf(sessionOf(j)!) }}</button><span v-else>session ended or not known</span><span v-if="folder(j)" class="job-folder">{{ folder(j) }}</span></span>
            </li>
          </TransitionGroup>
        </section>
        <section v-if="show('ci')" aria-labelledby="jobs-ci">
          <h3 id="jobs-ci" class="sec">GitLab CI <span v-if="info.ci" class="dev-count">{{ ci.length }}</span></h3>
          <p v-if="!info.ci" class="hint">No answer from Podman or Docker, so CI jobs on this computer can't be listed.</p>
          <p v-else-if="!ci.length" class="hint">No CI job is running on this computer.</p>
          <TransitionGroup tag="ul" class="dev-rows" :css="false" appear @enter="enterRow" @leave="leaveRow">
            <li v-for="(c, i) in ci" :key="c.id" class="job-row" :data-index="i">
              <b class="job-name">{{ c.project }}</b>
              <span class="job-time">{{ ago(c.since) }}</span>
              <span v-if="c.limitMs" class="job-limit"><span class="meter" aria-hidden="true"><i :style="{ width: `${Math.min(100, ((info.at - c.since) / c.limitMs) * 100)}%`, background: info.at - c.since > c.limitMs * 0.8 ? 'var(--wait)' : 'var(--work)' }" /></span>stops at {{ durationText(c.limitMs) }}</span>
              <span class="job-meta"><a v-if="c.url" class="linkbtn" :href="c.url" target="_blank" rel="noopener noreferrer">Job {{ c.id }}</a><span v-else>Job {{ c.id }}</span><span class="job-folder">{{ c.ref }}</span></span>
            </li>
          </TransitionGroup>
        </section>
        <section v-if="info.queue && only !== 'ci'" aria-labelledby="jobs-wait">
          <h3 id="jobs-wait" class="sec">Waiting <span class="dev-count">{{ waiting.length }}</span></h3>
          <p v-if="!waiting.length" class="hint">Nothing is waiting.</p>
          <TransitionGroup tag="ul" class="dev-rows" :css="false" appear @enter="enterRow" @leave="leaveRow">
            <li v-for="(j, i) in waiting.slice(0, shownWaiting)" :key="j.id" class="job-row" :data-index="i % STEP">
              <button class="job-cmd" :aria-expanded="opened.has(j.id)" title="Show the whole command" @click="toggle(j.id)"><code>{{ j.command }}</code></button>
              <span class="job-time"><span class="soon">waiting</span> {{ ago(j.since) }}</span>
              <span class="job-meta"><span class="tag">{{ KIND[j.lane] }}</span><button v-if="sessionOf(j)" class="linkbtn" @click="openSession(sessionOf(j)!.id)">{{ nameOf(sessionOf(j)!) }}</button><span v-else>session ended or not known</span><span v-if="folder(j)" class="job-folder">{{ folder(j) }}</span></span>
            </li>
          </TransitionGroup>
          <div v-if="waiting.length > STEP" class="jobs-more">
            <button v-if="waiting.length > shownWaiting" class="btn subtle" @click="shownWaiting += STEP">Show {{ Math.min(STEP, waiting.length - shownWaiting) }} more · {{ waiting.length - shownWaiting }} left</button>
            <button v-if="waiting.length > shownWaiting && shownWaiting > STEP" class="btn subtle" @click="shownWaiting = waiting.length">Show all</button>
            <button v-if="shownWaiting > STEP" class="btn subtle" @click="shownWaiting = STEP">Show less</button>
          </div>
        </section>
        <p v-if="!info.queue" class="hint">No shared test queue was found on this computer.</p>
      </div>
    </div>
  </div>
</template>
