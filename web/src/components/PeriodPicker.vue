<script setup lang="ts">
import { dateValue, PERIODS, type PeriodId } from '../updates'
import { state } from '../store'

/** Today, yesterday, this or last week, or your own dates. */
defineProps<{ valid: boolean }>()
const picked = defineModel<PeriodId>('picked', { required: true })
const first = defineModel<string>('first', { required: true }), last = defineModel<string>('last', { required: true })
</script>

<template>
  <nav class="up-periods" aria-label="Period">
    <button v-for="p in PERIODS" :key="p.id" :aria-pressed="picked === p.id" @click="picked = p.id">{{ p.label }}</button>
  </nav>
  <div v-if="picked === 'dates'" class="up-dates">
    <label>From <input v-model="first" type="date" :max="last"></label>
    <label>To <input v-model="last" type="date" :min="first" :max="dateValue(state.now)"></label>
    <span v-if="!valid" class="err" role="alert">Pick a first and a last day, at most a year apart.</span>
  </div>
</template>
