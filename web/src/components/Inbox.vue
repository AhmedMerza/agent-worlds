<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Card } from '../types'
import { agentLabel, fmtWait, permissionWho, waitMinutes, cardLive, inboxOrder, nameOf, cardKey, teamOf } from '../logic'
import { state, needsYou, runsNeedingYou, openChat, select, worldOf as world, focusTerminal as focusTerm } from '../store'
import CardActions from './CardActions.vue'
import RunCard from './RunCard.vue'

/** `phone`: the Chats tab's Needs you filter, for the world picked there. */
const props = defineProps<{ phone?: boolean }>()
const mine = computed(() => (props.phone && state.filter !== 'all' ? needsYou.value.filter((s) => world(s)?.id === state.filter) : needsYou.value))
const keyOf = cardKey
// While the pointer is over the inbox the cards hold their places (so a click never lands on a different card); new ones go last, highlighted.
const hover = ref(!!props.phone)
const order = ref<string[]>([])
const fresh = ref<string[]>([])
let freshTimer: ReturnType<typeof setTimeout> | undefined
watch([() => mine.value.map(keyOf).join('|'), hover], (_, was) => {
  const next = mine.value.map(keyOf)
  if (hover.value && was.length) fresh.value = [...new Set([...fresh.value, ...next.filter((k) => !order.value.includes(k))])]
  if (!hover.value || props.phone) { clearTimeout(freshTimer); freshTimer = setTimeout(() => { fresh.value = [] }, 2500) }
  order.value = inboxOrder(order.value, next, hover.value)
}, { immediate: true })
const items = computed(() => {
  const by = new Map(mine.value.map((s) => [keyOf(s), s]))
  return order.value.flatMap((k) => { const s = by.get(k); return s ? [{ s, c: s.card!, k }] : [] })
})
// Touch has no hover: on a phone the cards keep their places for as long as you look at them (you aim before you touch), and the card that slides under the thumb after an answer takes no tap at first.
let release: ReturnType<typeof setTimeout> | undefined
function holdFor(ms: number) { if (props.phone) return; hover.value = true; clearTimeout(release); release = setTimeout(() => { hover.value = false }, ms) }
const settling = ref(false)
let settleTimer: ReturnType<typeof setTimeout> | undefined
watch(() => items.value.map((i) => i.k), (now, was) => {
  if (!props.phone || !was.some((k) => !now.includes(k))) return
  settling.value = true; clearTimeout(settleTimer); settleTimer = setTimeout(() => { settling.value = false }, 700)
})
const limit = ref(50)
const WHO = { question: 'is asking you', asking: 'is asking you', done: 'finished', error: 'hit a problem' } as const
const who = (c: Card): string => (c.kind === 'permission' ? permissionWho(c) : WHO[c.kind])
</script>

<template>
  <section :class="phone ? ['ph-needs', { settling }] : 'panel'" aria-label="Needs you" @mouseenter="phone || (hover = true)" @mouseleave="phone || (hover = false)" @touchstart.passive="holdFor(4000)">
    <h3 v-if="!phone">Needs you <span class="count">{{ needsYou.length + runsNeedingYou.length }}</span><span class="hint">permissions first, then oldest</span></h3>
    <div v-if="runsNeedingYou.length" class="cards"><RunCard v-for="r in runsNeedingYou" :key="r.id" :run="r" /></div>
    <p v-if="!mine.length && !runsNeedingYou.length" class="empty">{{ mine.length === needsYou.length ? 'Nothing needs you. Every session is working or idle.' : 'Nothing needs you in this world.' }}</p>
    <TransitionGroup name="card" tag="div" class="cards">
    <article v-for="{ s, c, k } in items.slice(0, limit)" :key="k" :class="['card', { current: state.selectedId === s.id, fresh: fresh.includes(k) }]" :style="{ '--tint': world(s)?.color ?? '#8a92a0' }">
      <div class="who">
        <span :class="['dot', s.state]" /><b>{{ nameOf(s) }}</b><span v-if="agentLabel(s)" class="tag">{{ agentLabel(s) }}</span>
        <span v-if="s.branch" class="tag" :title="s.cwd">{{ s.branch }}</span><span v-if="s.worktree" class="tag">worktree</span><span v-if="s.parent" class="tag">{{ teamOf(s, state.sessions) }}</span>
        {{ who(c) }} ·
        <span :class="['wait', { late: waitMinutes(s, state.now) >= 20 }]">{{ fmtWait(waitMinutes(s, state.now), s.state) }}</span>
      </div>
      <CardActions :s="s" :c="c" :fold-scopes="phone" />

      <button v-if="phone" class="btn ph-open" @click="openChat(s.id)">Open chat</button>
      <button v-else-if="cardLive(c)" class="linkbtn" @click="select(s.id); focusTerm()">Open its terminal</button>
    </article>
    </TransitionGroup>
    <button v-if="items.length > limit" class="linkbtn" @click="limit += 100">Show {{ Math.min(100, items.length - limit) }} more of {{ items.length - limit }}</button>
  </section>
</template>
