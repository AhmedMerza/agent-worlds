<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { continueIn, fetchAgents, showToast, type AgentInfo } from '../store'
import { otherAgents } from '../logic'

/**
 * "Continue in ▾": hands the session's folder to another installed agent (the handoff is written
 * server-side; this session stays open). A real menu: arrows move, Escape closes and refocuses the
 * trigger, a click anywhere outside closes it.
 */
const props = defineProps<{ sessionId: string; current: string; repoName: string; primary?: boolean }>()
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLElement | null>(null)
const menu = ref<HTMLElement | null>(null)
const open = ref(false)
const busy = ref(false)
/** Raw list from the server (null = still loading); the filter re-derives when `current` changes (Detail reuses this component across sessions). */
const all = ref<AgentInfo[] | null>(null)
const failed = ref(false)
const agents = computed(() => otherAgents(all.value, props.current))
onMounted(async () => {
  const r = await fetchAgents()
  if (r.ok) all.value = r.data.agents
  else failed.value = true
})

/** In the top layer (popover), so no scrolling box cuts it off: above the button, or below when there is more room. */
async function place() {
  await nextTick()
  const m = menu.value, t = trigger.value?.getBoundingClientRect()
  if (!m || !t) return
  m.showPopover()
  openedAt = t.top
  const above = t.top >= window.innerHeight - t.bottom
  m.style.maxHeight = `${(above ? t.top : window.innerHeight - t.bottom) - 12}px`
  m.style[above ? 'bottom' : 'top'] = `${above ? window.innerHeight - t.top + 4 : t.bottom + 4}px`
  m.style.left = `${Math.max(8, Math.min(t.left, window.innerWidth - m.offsetWidth - 8))}px`
}
/** It stays where it opened, so it closes when its button moves away. A chat that scrolls for a new message does not move it. */
let openedAt = 0
const onMove = () => { if (Math.abs((trigger.value?.getBoundingClientRect().top ?? 0) - openedAt) > 8) close() }

function onDocClick(e: MouseEvent) {
  if (!root.value?.contains(e.target as Node)) close()
}
function listen(on: boolean) {
  const f = on ? 'addEventListener' : 'removeEventListener'
  document[f]('click', onDocClick as EventListener, true)
  document[f]('scroll', onMove, true)
  window[f]('resize', onMove)
}
async function openMenu() {
  open.value = true
  listen(true)
  await place()
  items()[0]?.focus()
}
function close(refocus = false) {
  if (!open.value) return
  open.value = false
  listen(false)
  if (refocus) trigger.value?.focus()
}
const toggle = () => (open.value ? close(true) : openMenu())
const items = () => [...(menu.value?.querySelectorAll<HTMLButtonElement>('button.menu-item') ?? [])]
function onMenuKeydown(e: KeyboardEvent) {
  if (!open.value) return
  if (e.key === 'Escape') { e.stopPropagation(); close(true); return }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  const list = items().filter((b) => !b.disabled)
  const at = list.indexOf(document.activeElement as HTMLButtonElement)
  const next = e.key === 'ArrowDown' ? (at + 1) % list.length : (at - 1 + list.length) % list.length
  list[next]?.focus()
}
onUnmounted(() => listen(false))

async function pick(a: AgentInfo) {
  if (busy.value) return
  busy.value = true
  const err = await continueIn(props.sessionId, a.id)
  busy.value = false
  if (err) { showToast(err); close(true) }
  else { showToast(`Started ${a.name} in ${props.repoName} — original session left open`); close(true) }
}
</script>

<template>
  <span ref="root" class="continue-in" @keydown="onMenuKeydown">
    <button ref="trigger" :class="['btn', { primary }]" :disabled="busy || (all !== null && !agents.length && !failed)"
      :title="all !== null && !agents.length && !failed ? 'No other agent is installed' : undefined"
      aria-haspopup="menu" :aria-expanded="open" @click.stop="toggle">{{ busy ? 'Starting…' : 'Continue in ▾' }}</button>
    <div v-if="open" ref="menu" class="menu" popover="manual" role="menu" aria-label="Continue in another agent">
      <p class="why note">Starts it in the same folder with a handoff of this session; this session stays open.</p>
      <p v-if="failed" class="why note">Couldn't load the agent list.</p>
      <p v-else-if="all === null" class="why note">Loading…</p>
      <button v-for="a in agents" :key="a.id" class="btn menu-item" role="menuitem" :disabled="busy" @click="pick(a)">{{ a.name }}</button>
    </div>
  </span>
</template>

<style scoped>
.continue-in { position: relative; display: inline-block }
.menu { position: fixed; inset: auto; margin: 0; overflow: auto; color: inherit; display: flex; flex-direction: column; gap: 4px; min-width: 200px; max-width: 260px; padding: 6px; background: var(--panel-2); border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 6px 24px #0008 }
.menu .btn { text-align: start }
.note { margin: 2px 6px 4px }
</style>
