<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { agentLabel, chatBadge, chatRows, chatTime, inboxOrder, isLead, nameOf, queue, stateLabel, teamRows, workerName, type ChatRow, type TeamRow } from '../logic'
import { state, groups, needsYou, phone, runsNeedingYou, openChat, openTeams, teamRoles, worldOf } from '../store'
import { enterRow, leaveRow } from '../motion'
import Inbox from './Inbox.vue'
import RunCard from './RunCard.vue'
import LeadMark from './LeadMark.vue'
import TeamFold from './TeamFold.vue'

// The world filter in the header applies here too; ghosts (Claudes outside Agent Worlds) have no chat.
const shown = computed(() => groups.value.filter((g) => state.filter === 'all' || g.world.id === state.filter))
const all = computed(() => shown.value.flatMap((g) => g.sessions).filter((s) => !s.ghost))
// Phone: find a chat by its name, repo, branch or task; and Needs you shows the requests themselves, to answer without opening each chat.
const query = ref<string | null>(null)
const searchIn = ref<HTMLInputElement | null>(null)
function toggleSearch() { query.value = query.value === null ? '' : null; if (query.value !== null) { needsOnly.value = false; void nextTick(() => searchIn.value?.focus()) } }
const found = computed(() => {
  const q = query.value?.trim().toLowerCase()
  return q ? all.value.filter((s) => [nameOf(s), s.repoName, s.branch, s.task].some((t) => t?.toLowerCase().includes(q))) : null
})
const needsOnly = ref(false)
const needsCount = computed(() => (state.filter === 'all' ? needsYou.value : needsYou.value.filter((s) => worldOf(s)?.id === state.filter)).length + runsNeedingYou.value.length)
// Finished turns are not in Needs you: this is where you find them.
const doneOnly = ref(false)
const doneCount = computed(() => all.value.filter((s) => s.state === 'done').length)
// Teams first, in fixed places: each lead with its workers folded under it, except those that need you or that you have open.
const peek = ref(new Set<string>())
const teams = computed(() => (found.value ? { team: [], rest: found.value.filter((s) => !doneOnly.value || s.state === 'done') } : doneOnly.value ? { team: [], rest: all.value.filter((s) => s.state === 'done') } : teamRows(all.value, teamRoles.value, openTeams, peek.value)))
const fresh = computed(() => chatRows(teams.value.rest))
// While you are pointing at or touching the list, rows hold their places (new ones go last), so a tap never lands on a row that just moved.
const hold = ref(false)
let release: ReturnType<typeof setTimeout> | undefined
function holdOn() { hold.value = true; clearTimeout(release) }
function holdFor(ms: number) { hold.value = true; clearTimeout(release); release = setTimeout(() => { hold.value = false }, ms) }
const order = ref<string[]>([])
watch([() => [...queue(all.value).map((s) => s.id), state.selectedId ?? ''].join('|'), hold], ([ids]) => { if (!hold.value || !peek.value.size) peek.value = new Set(ids.split('|')) }, { immediate: true })
// Also right after the list appears (back from a chat): you aim at a row before you touch the screen.
onMounted(() => holdFor(2500))
watch([() => fresh.value.map((r) => r.s.id).join('|'), hold], () => { order.value = inboxOrder(order.value, fresh.value.map((r) => r.s.id), hold.value) }, { immediate: true })
const rows = computed(() => {
  const by = new Map(fresh.value.map((r) => [r.s.id, r]))
  return order.value.flatMap((id) => by.get(id) ?? [])
})
/** Hundreds of rows would redraw on every update: the list shows its top rows, more on request. */
const limit = ref(50)
/** One list: the teams, then everyone else. */
const visible = computed<(ChatRow & { t?: TeamRow })[]>(() => {
  const by = new Map(chatRows(teams.value.team.map((t) => t.s)).map((r) => [r.s.id, r]))
  return [...teams.value.team.map((t) => ({ ...by.get(t.s.id)!, t })), ...rows.value.slice(0, limit.value)]
})
/** Phone: every chat again, whatever was filtered. */
function showAll() { state.filter = 'all'; needsOnly.value = false; doneOnly.value = false; query.value = null }
defineExpose({ showAll })
const emit = defineEmits<{ 'new-task': [] }>()
</script>

<template>
  <section class="panel chats" aria-label="Chats" @mouseenter="holdOn" @mouseleave="hold = false" @touchstart.passive="holdFor(4000)" @scroll.capture.passive="holdFor(4000)">
    <div v-if="phone" class="ph-title">
      <h1 v-if="query === null">Chats</h1>
      <input v-else ref="searchIn" v-model="query" type="search" class="reply-in" aria-label="Search chats" placeholder="Name, repo, branch or task" @keydown.esc.stop.prevent="toggleSearch">
      <button :aria-label="query === null ? 'Search chats' : 'Close search'" @click="toggleSearch"><svg viewBox="0 0 24 24" aria-hidden="true"><path v-if="query !== null" d="M6 6l12 12M18 6L6 18" /><template v-else><circle cx="11" cy="11" r="6" /><path d="M16 16l4 4" /></template></svg></button>
    </div>
    <h3 v-else>Chats <span v-if="needsYou.length" class="count">{{ needsYou.length }}</span><span class="hint">{{ teams.team.length ? 'leads first, then needing you, then latest' : 'needing you first, then latest' }}</span><button class="btn primary chat-new" @click="emit('new-task')">+ New chat</button></h3>
    <nav v-if="groups.length > 1 || doneCount || doneOnly || (phone && (needsCount || needsOnly))" class="chat-worlds" aria-label="Show">
      <button v-if="phone" class="chat-needs" :aria-pressed="needsOnly" @click="needsOnly = !needsOnly; doneOnly = false; query = null">Needs you <b>{{ needsCount }}</b></button>
      <button class="chat-done" :aria-pressed="doneOnly" title="Only sessions whose turn finished" @click="doneOnly = !doneOnly; needsOnly = false">Done <b>{{ doneCount }}</b></button>
      <template v-if="groups.length > 1">
        <button :aria-pressed="state.filter === 'all' && !(phone && (needsOnly || doneOnly))" @click="phone ? showAll() : (state.filter = 'all')">All</button>
        <button v-for="g in groups" :key="g.world.id" :aria-pressed="state.filter === g.world.id" :style="{ '--tint': g.world.color }" @click="state.filter = g.world.id">{{ g.world.name }}</button>
      </template>
    </nav>
    <Inbox v-if="phone && needsOnly" phone />
    <template v-else>
    <div v-if="runsNeedingYou.length" class="cards"><RunCard v-for="r in runsNeedingYou" :key="r.id" :run="r" /></div>
    <p v-if="!visible.length && found" class="empty">No chat matches “{{ query }}”{{ state.filter === 'all' ? '' : ' in this world' }}.</p>
    <p v-else-if="!visible.length && doneOnly" class="empty">Nothing finished{{ state.filter === 'all' ? '' : ' in this world' }} right now.</p>
    <p v-else-if="!visible.length" class="empty">{{ state.filter === 'all' ? 'No sessions yet.' : 'No sessions in this world.' }} Start one with <b>{{ phone ? '+' : '+ New chat' }}</b>.</p>
    <TransitionGroup tag="ul" class="chat-rows" move-class="team-move" :css="false" @enter="enterRow" @leave="leaveRow">
      <li v-for="r in visible" :key="r.s.id" :class="{ 'lead-row': r.t && isLead(r.t.role), 'worker-row': r.t?.role === 'Worker' }" :style="r.t ? { '--depth': r.t.depth } : undefined">
        <button :class="['chat-row', { current: state.selectedId === r.s.id, needs: r.needs }]" :style="{ '--tint': worldOf(r.s)?.color ?? 'var(--idle)' }" @click="openChat(r.s.id)">
          <LeadMark v-if="r.t && isLead(r.t.role)" :role="r.t.role" :state="r.s.state" />
          <span v-else :class="['dot', r.s.state]" />
          <span class="chat-main">
            <span class="chat-top"><b dir="auto" :title="nameOf(r.s)">{{ r.t?.role === 'Worker' ? workerName(r.s) : nameOf(r.s) }}</b><span v-if="agentLabel(r.s) && r.t?.role !== 'Worker'" class="tag">{{ agentLabel(r.s) }}</span><span v-if="state.filter === 'all' && !r.t && worldOf(r.s)" class="chat-wname">{{ worldOf(r.s)!.name }}</span><span v-if="r.s.branch && !r.t" class="tag">{{ r.s.branch }}</span><span v-if="!r.t || !isLead(r.t.role)" class="chat-time">{{ chatTime(r.at, state.now) }}</span></span>
            <span class="chat-sub"><span v-if="r.t && isLead(r.t.role)" class="lead-role">{{ r.t.role }}</span><span v-if="r.t?.role === 'Worker' && agentLabel(r.s)">{{ agentLabel(r.s) }}</span><span v-if="r.s.card && r.needs" :class="['count', 'tone-' + chatBadge(r.s.card).tone]">{{ chatBadge(r.s.card).label }}</span><span v-else :class="['chat-state', { solo: r.preview === stateLabel(r.s, state.now) }]">{{ stateLabel(r.s, state.now) }}</span><span v-if="r.preview !== stateLabel(r.s, state.now)" class="chat-prev">{{ r.preview }}</span></span>
          </span>
        </button>
        <TeamFold v-if="r.t?.workers.length" :lead="r.s" :workers="r.t.workers" />
      </li>
      <li v-if="rows.length > limit" key="more"><button class="chat-row chat-more" @click="limit += 100">Show {{ Math.min(100, rows.length - limit) }} more of {{ rows.length - limit }}</button></li>
    </TransitionGroup>
    </template>
  </section>
</template>
