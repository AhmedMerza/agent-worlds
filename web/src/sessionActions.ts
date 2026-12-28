import { computed, nextTick, ref, watch, type Ref } from 'vue'
import { nameOf, queueRestart } from './logic'
import { endSession, renameSession, restartQueued, restartSession, showToast, state } from './store'
import type { Session } from './types'

/** Restart, end and rename one session: the terminal's header and the phone's session menu share it. */
export function useSessionActions(s: Ref<Session | null>, endStaysArmed = false) {
  /**
   * A fresh claude resumes this conversation and draws it from scratch: the fix for a wrecked screen.
   * Mid-turn the first click queues it for when the turn ends; a second click restarts now and stops the turn.
   */
  const restartArmed = computed(() => !!s.value && restartQueued.has(s.value.id))
  async function restart() {
    const cur = s.value
    if (!cur) return
    if (queueRestart(cur.state, restartQueued.has(cur.id))) {
      restartQueued.add(cur.id)
      showToast(`${cur.repoName} restarts when this turn ends. Click Restart again to restart now and stop the turn.`)
      return
    }
    restartQueued.delete(cur.id)
    const r = await restartSession(cur.id, cur.state === 'working')
    showToast(r.ok ? `Restarting ${cur.repoName}: Claude comes back with the same conversation.` : `Could not restart: ${r.error}`)
  }
  /** Quits its agent and closes its terminal. There is no undo, so it always asks once; mid-turn it says what it cuts short. */
  const endArmed = ref(false)
  let endTimer: ReturnType<typeof setTimeout> | undefined
  /** True once it has ended. */
  async function end(): Promise<boolean> {
    const cur = s.value
    if (!cur) return false
    if (!endArmed.value) { endArmed.value = true; clearTimeout(endTimer); if (!endStaysArmed) endTimer = setTimeout(() => { endArmed.value = false }, 6000); return false }
    endArmed.value = false
    const r = await endSession(cur.id, true)
    const left = workers.value
    showToast(r.ok ? `Ended ${nameOf(cur)}.${left ? ` Its ${left} worker${left === 1 ? ' keeps' : 's keep'} running.` : ''}` : `Could not end it: ${r.error}`)
    return r.ok
  }
  const workers = computed(() => Object.values(state.sessions).filter((x) => x.parent === s.value?.id).length)
  const endLabel = computed(() => !endArmed.value ? 'End session' : s.value?.busy?.kind === 'lead' ? 'It is waiting for its lead. End?' : s.value?.state === 'working' ? 'Stop the turn and end?' : s.value?.state === 'waiting' ? 'It is waiting on you. End?' : 'End it? Click again')
  /** Your name for the session, edited in place of its name in the header. */
  const renaming = ref<string | null>(null)
  const renameIn = ref<HTMLInputElement | null>(null)
  function startRename() { renaming.value = s.value?.label ?? ''; void nextTick(() => renameIn.value?.select()) }
  async function saveRename() {
    const cur = s.value, v = renaming.value
    renaming.value = null
    if (!cur || v === null || v.trim() === (cur.label ?? '')) return
    const r = await renameSession(cur.id, v)
    if (!r.ok) showToast(`Could not rename: ${r.error}`)
  }
  watch(() => s.value?.id, () => { endArmed.value = false; renaming.value = null })
  return { restartArmed, restart, workers, endArmed, end, endLabel, renaming, renameIn, startRename, saveRename }
}
