<script setup lang="ts">
import { computed, ref } from 'vue'
import { catchupView } from '../logic'
import { phone, requestCatchup, state } from '../store'
import type { Session } from '../types'

/** What a session was asked, did and needs, in a few lines (over the terminal; on a phone in Details). */
const props = defineProps<{ s: Session }>()
const cu = computed(() => catchupView(props.s, state.now))
const showCatchup = computed(() => !props.s.ghost && props.s.state !== 'starting')
/** On short screens a filled catch-up folds to its "It needs" line so the terminal keeps its rows. */
const catchOpen = ref(false)
</script>

<template>
  <dl v-if="showCatchup" :class="['catch', { filled: cu.mode === 'filled', folded: !catchOpen }]">
    <template v-if="cu.asked"><dt>You asked</dt><dd>{{ cu.asked }}</dd></template>
    <template v-if="cu.mode === 'filled'">
      <template v-if="cu.did"><dt>It did</dt><dd>{{ cu.did }}</dd></template>
      <dt class="need"><button class="catch-more" :aria-expanded="catchOpen" :aria-label="catchOpen ? 'Show less of the catch-up' : 'Show the whole catch-up'" @click="catchOpen = !catchOpen">{{ catchOpen ? '▾' : '▸' }}</button>It needs</dt><dd :class="['needs', 'need', { none: !cu.needs }]">{{ cu.needs || cu.needsFallback }}</dd>
      <span class="tag">Catch-up written by Haiku</span>
      <span v-if="cu.stale" class="stale" role="status">May be out of date</span>
    </template>
    <p v-if="cu.mode === 'running'" class="catch-run" role="status">Haiku is reading the transcript…</p>
    <p v-else class="catch-act">
      <span v-if="cu.written" class="why">{{ cu.written }} ·</span>
      <button class="btn" @click="requestCatchup(s.id)">{{ cu.mode === 'filled' ? 'Refresh' : 'Catch me up' }}</button>
      <span v-if="!phone" class="why">(C)</span>
    </p>
  </dl>
</template>
