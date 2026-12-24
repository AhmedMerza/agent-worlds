<script setup lang="ts">
import { computed } from 'vue'
import type { Session } from '../types'
import { leadAsk } from '../logic'
import { state } from '../store'

/** Says that a worker's open question is for its lead, so it does not read as yours. */
const props = defineProps<{ s: Session }>()
const a = computed(() => leadAsk(props.s, state.sessions, state.now))
</script>

<template>
  <div v-if="a" class="asked-lead" role="status">
    <p><b>Asked its lead, not you</b><template v-if="a.lead"> · {{ a.lead }}</template> · {{ a.min < 1 ? 'just now' : `${a.min} min ago` }}</p>
    <p v-if="a.question" class="asked-q" dir="auto">{{ a.question }}</p>
    <p class="why">Nothing for you to do. If its lead doesn't answer within 10 minutes, it moves to Needs you.</p>
  </div>
</template>
