<script setup lang="ts">
import { copyText } from '../clipboard'
import { computed } from 'vue'
import { nameOf, teamOf, stateLabel, ctxColor, ctxLevel, UNSORTED, nowText, isTouch, ageText, agentName, changeSummary } from '../logic'
import { selected, worldOf, focusTerminal, askClaude, showToast, ui, state, runOf, teamRoles, phone } from '../store'
import ReportsTo from './ReportsTo.vue'
import ResumeButton from './ResumeButton.vue'
import ContinueIn from './ContinueIn.vue'
import Catchup from './Catchup.vue'
import RunCard from './RunCard.vue'
import { tokenText, usageTotal } from '../hq'

const s = computed(() => selected.value)
const world = computed(() => (s.value ? worldOf(s.value) : undefined))
const touch = isTouch()
const run = computed(() => (s.value && !s.value.ghost ? runOf(s.value) : null))
const level = computed(() => (s.value?.context ? ctxLevel(s.value.context.pct) : 0))
const changes = computed(() => (s.value && !s.value.ghost ? changeSummary(s.value) : null))
const team = computed(() => s.value ? Object.values(state.sessions).filter(c => c.parent === s.value!.id) : [])

const attachText = computed(() => (s.value?.tmux ? `tmux attach -t ${s.value.tmux.session}` : ''))
async function copyAttach() {
  const text = attachText.value
  if (!text) return
  showToast(await copyText(text) ? 'Copied: ' + text : 'Could not copy. Run: ' + text)
}
</script>

<template>
  <section class="panel" aria-live="polite" :style="{ '--tint': world?.color ?? '#8a92a0' }">
    <p v-if="!s" class="empty">Select a session.</p>
    <div v-else-if="s.ghost" class="detail">
      <div class="d-head"><h3>{{ s.repoName }}</h3><span class="pill">Plain terminal</span></div>
      <p class="path">{{ world?.name }} · {{ s.cwd }}</p>
      <p v-if="s.ghost.lastPrompt" class="now"><span class="lbl">Last thing you asked it</span>{{ s.ghost.lastPrompt }}</p>
      <p v-if="s.ghost.lastActivity" class="now"><span class="lbl">Last active</span>{{ ageText(s.ghost.lastActivity, state.now) }}</p>
      <p class="why">It runs in a terminal outside Agent Worlds (pid {{ s.ghost.pid }}), so there is no live status or terminal here. Move it in to get them.</p>
      <template v-if="s.ghost.sessionId"><ResumeButton :session-id="s.ghost.sessionId" label="Move into Agent Worlds" primary /></template>
      <p v-else class="why">Which conversation this is could not be told, so it cannot be moved automatically. Use Recent sessions (R) to pick it.</p>
    </div>
    <div v-else class="detail">
      <p v-if="s.setup?.state === 'running'" class="why">Worktree setup is running before the agent starts. Watch its output in the terminal.</p>
      <p v-else-if="s.state === 'starting'" class="why">{{ s.agent === 'gemini' ? 'Gemini may be asking for your API key or to trust this folder.' : s.agent === 'agy' ? 'Antigravity may be asking you to sign in with Google or to trust this folder.' : `${agentName(s)} may be asking to trust this folder.` }} Answer below in the terminal.</p>
      <Catchup v-if="phone" :key="s.id" :s="s" />
      <div v-if="!phone" class="d-head"><h3>{{ nameOf(s) }}</h3><span :class="['pill', s.state]">{{ stateLabel(s, state.now) }}</span></div>
      <p class="path">{{ world?.name }}<template v-if="s.branch || s.worktree"> · {{ s.worktree ? 'worktree on' : 'branch' }} {{ s.branch ?? 'unknown' }}</template></p>
      <p v-if="(s.agent && s.agent !== 'claude') || s.via" class="path">Runs on {{ agentName(s) }}<template v-if="s.via"> · {{ s.via }}</template></p>
      <p v-if="teamRoles[s.id]" class="path">{{ teamRoles[s.id] }}<template v-if="s.parent"> · on the {{ teamOf(s, state.sessions) }}</template></p>
      <p v-if="team.length" class="path">Team: {{ team.filter(c => c.state === 'working').length }} working · {{ team.length }} workers</p>
      <ReportsTo :s="s" />
      <p class="path" :title="s.cwd">{{ s.cwd }}</p>
      <RunCard v-if="run" :run="run.run" :here="run.step" />
      <p v-if="s.task" class="now"><span class="lbl">Task (first prompt)</span>{{ s.task }}</p>
      <p v-if="s.lastPrompt && s.lastPrompt !== s.task" class="now"><span class="lbl">Last message you sent</span>{{ s.lastPrompt }}</p>
      <p class="now"><span class="lbl">Now</span>{{ nowText(s.setup?.state === 'warning' ? s.setup.message : s.now) }}</p>
      <div v-if="s.context">
        <span class="lbl">Context {{ s.context.pct }}% full</span>
        <div class="meter"><i :style="{ width: Math.min(100, s.context.pct) + '%', background: ctxColor(s.context.pct) }" /></div>
        <template v-if="level === 2"><p class="why">Nearly full. Every reply now re-reads all of it. Save the plan and clear before the next task.</p>
          <div class="actions"><button class="btn" @click="askClaude(s.id, s.repoName, '/handover-save')">/handover-save</button><button class="btn primary" @click="askClaude(s.id, s.repoName, '/clear')">/clear</button></div></template>
        <template v-else-if="level === 1"><p class="why">Getting heavy. Check whether it is still worth keeping.</p>
          <div class="actions"><button class="btn" @click="askClaude(s.id, s.repoName, '/checkpoint')">/checkpoint</button></div></template>
      </div>
      <p v-if="s.usage" class="now"><span class="lbl">Tokens this conversation</span>{{ tokenText(usageTotal(s.usage)) }} · {{ tokenText(s.usage.input) }} in, {{ tokenText(s.usage.output) }} out, {{ tokenText(s.usage.cacheRead) }} cache read, {{ tokenText(s.usage.cacheWrite) }} cache write</p>
      <p v-if="changes" class="now"><span class="lbl">Changes</span>{{ changes.files }} {{ changes.files === 1 ? 'file' : 'files' }} <b class="add">+{{ changes.added }}</b> <b class="del">−{{ changes.deleted }}</b><template v-if="changes.unseen"> · {{ changes.unseen }} not viewed</template> <button class="linkbtn" @click="ui.changes = s.id">See the changes</button></p>
      <p v-for="c in s.conflicts ?? []" :key="c.withId" class="conflicts">⚠ Overlaps with {{ c.withId }}: {{ c.reason }}</p>
      <div v-if="s.helpers.length">
        <span class="lbl">Helpers ({{ s.helpers.length }})</span>
        <ul><li v-for="h in s.helpers" :key="h.id"><span :class="['dot', h.state === 'done' ? 'done' : 'working']" />{{ h.task }}</li></ul>
      </div>
      <div v-if="s.log.length">
        <span class="lbl">Recent steps</span>
        <ol><li v-for="l in s.log.slice(-6)" :key="l.t + l.text">{{ l.text }}</li></ol>
      </div>
      <div v-if="s.tmux && !touch" class="attach-cmd">
        <code>{{ attachText }}</code><button class="btn" @click="copyAttach">Copy</button>
        <span class="why">Or run <code>agent-worlds attach</code> to pick one, e.g. from Ghostty.</span>
      </div>
      <div class="actions">
        <button v-if="!phone" class="btn" @click="focusTerminal">Open in terminal</button>
        <button v-if="s.changes && !phone" class="btn" @click="ui.changes = s.id">Changes</button>
        <button class="btn" @click="ui.recentRepo = s.repo; ui.recentOpen = true">Past sessions here</button>
        <button v-if="world?.id === UNSORTED.id" class="btn" @click="ui.putSession = s.id">Put {{ s.repoName }} in a world…</button>
        <button v-else-if="state.worlds.length > 1" class="btn" @click="ui.moveSession = s.id">Move to another world…</button>
        <ContinueIn v-if="!s.setup || s.setup.state !== 'running'" :session-id="s.id" :current="s.agent ?? 'claude'" :repo-name="s.repoName" />
      </div>
    </div>
  </section>
</template>
