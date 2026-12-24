<script setup lang="ts">
import type { SessionState } from '../types'
import type { TeamRole } from '../logic'
/** The badge that sets a lead apart from its workers: a crown for the top lead, a star for the others. Its dot is the session's state. */
defineProps<{ role: TeamRole; state: SessionState }>()
</script>

<template>
  <span :class="['lead-mark', { top: role === 'Top lead' }]" aria-hidden="true">
    <svg viewBox="0 0 24 24"><path v-if="role === 'Top lead'" d="M3 7.5l4.6 3.9L12 4.5l4.4 6.9L21 7.5 19.2 17H4.8zM4.8 18.6h14.4v1.9H4.8z" /><path v-else d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z" /></svg>
    <span :class="['dot', state]" />
  </span>
</template>
