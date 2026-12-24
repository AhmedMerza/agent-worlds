<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Session } from '../types'
import { nameOf, queue, teamCount } from '../logic'
import { openTeams, toggleTeam } from '../store'
import { pop } from '../motion'

/** Folds a lead's workers away. Folded, the ones that need you still show, and the count says how many do. */
const props = defineProps<{ lead: Session; workers: Session[] }>()
const open = computed(() => openTeams.has(props.lead.id))
const needs = computed(() => queue(props.workers).length)
const label = computed(() => teamCount(props.workers))
const badge = ref<HTMLElement | null>(null)
watch(needs, (n, was) => { if (n > was) void nextTick(() => pop(badge.value)) })
</script>

<template>
  <button :class="['team-fold', { open }]" :aria-expanded="open" :aria-label="`${open ? 'Hide' : 'Show'} the team of ${nameOf(lead)}: ${label}`" :title="label" @click="toggleTeam(lead.id)">
    <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2l4 4-4 4" /></svg>
    <b>{{ workers.length }}</b> {{ workers.length === 1 ? 'worker' : 'workers' }}
    <span v-if="needs" ref="badge" class="count">{{ needs }}</span>
  </button>
</template>
