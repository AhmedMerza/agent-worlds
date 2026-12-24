<script setup lang="ts">
import { computed } from 'vue'
import type { Session } from '../types'
import { isLead, leadChoices, nameOf } from '../logic'
import { sessionList, setReportsTo, showToast, state, teamRoles } from '../store'

/** Puts a lead under another one. Workers have no choice here: they belong to the lead that started them. `compact`: one line, for leads only (chat and terminal headers). */
const props = defineProps<{ s: Session; compact?: boolean }>()
const choices = computed(() => (props.s.parent || props.s.ghost || props.s.state === 'starting' ? [] : leadChoices(props.s, sessionList.value, teamRoles.value)))
const gone = computed(() => !!props.s.reportsTo && !state.sessions[props.s.reportsTo])
const shown = computed(() => (choices.value.length > 0 || !!props.s.reportsTo) && (!props.compact || isLead(teamRoles.value[props.s.id])))
// Never disabled while it saves: it would lose the focus, and the next keys would go to the page's shortcuts or the agent.
async function pick(e: Event) {
  const el = e.target as HTMLSelectElement, to = el.value || null
  const r = await setReportsTo(props.s.id, to)
  if (!r.ok) { el.value = props.s.reportsTo ?? ''; showToast(`Could not save who it reports to: ${r.error}`); return }
  showToast(to && state.sessions[to] ? `${nameOf(props.s)} now sits under ${nameOf(state.sessions[to])}.` : `${nameOf(props.s)} reports to nobody now.`)
}
</script>

<template>
  <label v-if="shown" :class="['reports-to', { compact }]" title="Shows it as a sub-lead under that session. Nothing changes in how either one works.">
    <span :class="{ lbl: !compact }">Reports to</span>
    <select :value="s.reportsTo ?? ''" @change="pick">
      <option value="">Nobody</option>
      <option v-if="gone" :value="s.reportsTo!">A lead that ended</option>
      <option v-for="c in choices" :key="c.id" :value="c.id">{{ nameOf(c) }}{{ teamRoles[c.id] ? ` (${teamRoles[c.id]})` : '' }}</option>
    </select>
    <span v-if="!compact" class="why">Shows it as a sub-lead under that session. Nothing changes in how either one works.</span>
  </label>
</template>
