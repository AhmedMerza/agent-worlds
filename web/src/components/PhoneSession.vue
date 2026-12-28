<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { UNSORTED, changeSummary, isLead, nameOf, stateLabel } from '../logic'
import { requestCatchup, selected, state, teamRoles, ui, worldOf, type PhoneView } from '../store'
import { useSessionActions } from '../sessionActions'
import ContinueIn from './ContinueIn.vue'
import PhoneSheet from './PhoneSheet.vue'
import ReportsTo from './ReportsTo.vue'

/** The top of an open session on a phone: who it is, its four views, and what you can do with it. */
const emit = defineEmits<{ back: [] }>()
/** Kept for the moment its terminal is between two conversations (/clear): Back must not vanish with it. */
const s = shallowRef(selected.value)
watch(selected, (v) => { if (v) s.value = v }, { flush: 'sync' })
const world = computed(() => (s.value ? worldOf(s.value) : undefined))
const changes = computed(() => (s.value && !s.value.ghost ? changeSummary(s.value) : null))
const views = computed<[PhoneView, string][]>(() => s.value?.ghost ? [['details', 'Details']] : [['chat', 'Chat'], ['term', 'Terminal'], ['changes', 'Changes'], ['details', 'Details']])
const at = computed(() => Math.max(0, views.value.findIndex(([v]) => v === ui.phoneView)))
const menu = ref(false)
// Asked in a menu, End waits for its second tap until the menu closes: a silent time-out there looked like a tap that did nothing.
const { restartArmed, restart, workers, endArmed, end, endLabel, renaming, renameIn, startRename, saveRename } = useSessionActions(s, true)
function closeMenu() { menu.value = false; endArmed.value = false; renaming.value = null }
async function onEnd() { if (await end()) emit('back') }
function catchUp(close: () => void) { requestCatchup(s.value!.id); ui.phoneView = 'details'; close() }
</script>

<template>
  <header v-if="s" class="ph-session" :style="{ '--tint': world?.color ?? 'var(--idle)' }">
    <div class="ph-head">
      <button aria-label="Back to the list" @click="emit('back')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></button>
      <div>
        <b dir="auto">{{ nameOf(s) }}</b>
        <small v-if="!state.connected" class="off" role="status">Disconnected. Reconnecting…</small>
        <small v-else><span :class="['dot', s.state]" />{{ stateLabel(s, state.now) }}<template v-if="world"> · {{ world.name }}</template><template v-if="s.branch"> · {{ s.branch }}</template></small>
      </div>
      <button v-if="!s.ghost" aria-label="Session menu" aria-haspopup="dialog" :aria-expanded="menu" @click="menu = true"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5h.01M12 12h.01M12 19h.01" /></svg></button>
    </div>
    <nav class="ph-seg" aria-label="Session view" :style="{ '--n': views.length, '--at': at }">
      <i class="ph-ind" aria-hidden="true" />
      <button v-for="[v, label] in views" :key="v" :aria-pressed="ui.phoneView === v" @click="ui.phoneView = v">{{ label }}<span v-if="v === 'changes' && changes?.files" :class="{ unseen: changes.unseen }" :aria-label="`${changes.files} files, ${changes.unseen} not viewed`">{{ changes.files > 99 ? '99+' : changes.files }}</span></button>
    </nav>
  </header>
  <PhoneSheet v-if="menu && s" v-slot="{ close }" :title="nameOf(s)" @close="closeMenu">
    <h3>This session</h3>
    <div class="ph-list">
      <button v-if="s.state !== 'starting'" @click="catchUp(close)">Catch me up<small>a short summary</small></button>
      <button v-if="renaming === null" @click="startRename">Rename</button>
      <form v-else @submit.prevent="saveRename(); close()"><input ref="renameIn" v-model="renaming" class="reply-in" maxlength="40" :placeholder="nameOf(s)" aria-label="Name this session (empty: its first task or repo name)" @keydown.esc.stop.prevent="renaming = null"><button class="btn primary">Save</button></form>
      <ReportsTo v-if="isLead(teamRoles[s.id])" :key="s.id" :s="s" compact />
      <button v-if="world?.id === UNSORTED.id" @click="close(); ui.putSession = s.id">Put {{ s.repoName }} in a world</button>
      <button v-else-if="state.worlds.length > 1" @click="close(); ui.moveSession = s.id">Move to another world<small>{{ world?.name }}</small></button>
      <button @click="close(); ui.recentRepo = s.repo; ui.recentOpen = true">Past sessions here</button>
      <div v-if="!s.setup || s.setup.state !== 'running'" class="ph-row">Another agent<ContinueIn :session-id="s.id" :current="s.agent ?? 'claude'" :repo-name="s.repoName" /></div>
    </div>
    <template v-if="s.tmux || s.direct">
      <h3>Control</h3>
      <div class="ph-list">
        <button v-if="(s.agent ?? 'claude') === 'claude'" @click="restart">{{ !restartArmed ? 'Restart Claude' : s.state === 'working' ? 'Restart now (stops the turn)' : 'Restart now' }}<small v-if="!restartArmed">same conversation</small></button>
        <button :class="['bad', { armed: endArmed }]" @click="onEnd">{{ endLabel }}<small v-if="workers">{{ workers }} worker{{ workers === 1 ? ' keeps' : 's keep' }} running</small></button>
      </div>
    </template>
  </PhoneSheet>
</template>
