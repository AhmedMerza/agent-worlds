<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { Away, Updates } from '../types'
import { awayListed, awayShown, fetchUpdates, openChat, runsNeedingYou, sessionList, state } from '../store'
import { ageText, durationText } from '../logic'
import { AWAY_HEADS, awayParts, awayRows, awayRuns, leftText, type AwayGroup, type AwayRow } from '../away'
import { doneTodos } from '../updates'
import { enterRow, leaveRow, openOverlay, reduced } from '../motion'
import DoneList from './DoneList.vue'
import RunCard from './RunCard.vue'

/** What each session did while nobody was here, what needs your answer first. It opens by itself when you come back. */
const props = defineProps<{ away: Away }>()
const emit = defineEmits<{ close: []; leave: []; chats: []; updates: [] }>()
const list = computed(() => awayRows(sessionList.value, props.away, awayListed))
/** What needs you, and what is only good to know. */
const parts = computed(() => [groups.value.filter((g) => g.id === 'ask' || g.id === 'failed'), groups.value.filter((g) => g.id !== 'ask' && g.id !== 'failed')])
const groups = computed(() => (Object.keys(AWAY_HEADS) as AwayGroup[]).map((id) => ({ id, name: AWAY_HEADS[id], rows: list.value.rows.filter((r) => r.group === id) })).filter((g) => g.rows.length))
/** Answers, errors and finished work show whole; the rest is less urgent. */
const FEW = 5
const all = ref(new Set<AwayGroup>())
const shown = (g: { id: AwayGroup; rows: AwayRow[] }) => (g.id === 'working' || g.id === 'other') && !all.value.has(g.id) ? g.rows.slice(0, FEW) : g.rows
const toggle = (g: AwayGroup) => { if (!all.value.delete(g)) all.value.add(g) }
const held = computed(() => awayRuns(runsNeedingYou.value, props.away)), runs = computed(() => held.value.rows)
const before = computed(() => list.value.before + held.value.before)
const calm = computed(() => !parts.value[0].length && !runs.value.length)

const when = computed(() => `${durationText(props.away.to - props.away.from)}, since ${leftText(props.away.from, state.now)}`)

const jump = (id: string) => root.value?.querySelector(`#away-${id}`)?.scrollIntoView({ block: 'start', behavior: reduced() ? 'auto' : 'smooth' })
/** Not closed for good: the rest of the list is one press away, in the line at the top. The chat has the buttons to answer with. */
function open(id: string) { emit('leave'); openChat(id) }

/** Asked from GitHub and GitLab, so it comes later than the rest. */
const data = ref<Updates | null>(null)
const failed = ref(''), asking = ref(false), askedAt = ref(0)
let left = false
async function ask() {
  asking.value = true; failed.value = ''
  const r = await fetchUpdates(props.away.from, props.away.to)
  if (left) return
  asking.value = false; askedAt.value = Date.now()
  if (r.ok) data.value = r.data; else failed.value = r.error
}
const ticked = computed(() => doneTodos(Object.values(state.todos), props.away, data.value?.changes ?? []))
/** Not before every site has answered: a part of the count would be wrong. */
const merged = computed(() => (data.value && !data.value.errors.length ? data.value.changes.length + ticked.value.length : 0))

const root = ref<HTMLElement | null>(null)
const closeBtn = ref<HTMLButtonElement | null>(null)
const opener = document.activeElement as HTMLElement | null
let motion: ReturnType<typeof openOverlay> = null
onMounted(() => {
  awayShown()
  motion = openOverlay(root.value!, root.value!, opener?.tagName === 'BUTTON' ? opener : null, matchMedia('(max-width: 899px)').matches, true)
  closeBtn.value?.focus({ preventScroll: true })
  void ask()
})
onUnmounted(() => { left = true; motion?.revert(); opener?.focus?.({ preventScroll: true }) })
</script>

<template>
  <div ref="root" class="updates" role="dialog" aria-modal="true" aria-labelledby="away-title">
    <header class="up-top" data-enter>
      <h2 id="away-title">While you were away</h2>
      <span class="away-when">{{ when }}</span>
      <button ref="closeBtn" class="btn close" @click="emit('close')">Close</button>
    </header>
    <div class="up-body away-body" :class="{ calm }">
      <div class="away-sum" data-enter>
        <p><template v-if="calm">Nothing new waits for you.{{ list.rows.length ? ' ' : '' }}</template><template v-for="(p, i) in awayParts(list.rows, runs.length)" :key="p.id">{{ i ? ', ' : '' }}<button class="linkbtn" @click="jump(p.id)">{{ p.text }}</button></template><template v-if="merged">{{ list.rows.length || runs.length ? ', ' : ' ' }}<button class="linkbtn" @click="jump('merged')">{{ merged }} {{ ticked.length ? 'merged or ticked off' : 'merged' }}</button></template></p>
        <p v-if="before" class="up-none">{{ before }} {{ before === 1 ? 'was' : 'were' }} already waiting for you before you left. <button class="linkbtn" @click="emit('chats')">See {{ before === 1 ? 'it' : 'them' }} in Chats</button></p>
      </div>
      <div v-for="(part, n) in parts" v-show="n || !calm" :key="n" class="away-col">
        <section v-if="!n && runs.length" data-enter>
          <h3 id="away-runs">Runs held for you <b>{{ runs.length }}</b></h3>
          <div class="cards"><RunCard v-for="r in runs" :key="r.id" :run="r" @open="open" /></div>
        </section>
        <section v-for="g in part" :key="g.id" :aria-labelledby="`away-${g.id}`" data-enter>
          <h3 :id="`away-${g.id}`">{{ g.name }} <b>{{ g.rows.length }}</b></h3>
          <TransitionGroup tag="ul" class="up-rows" move-class="team-move" :css="false" @enter="enterRow" @leave="leaveRow">
            <li v-for="r in shown(g)" :key="r.key">
              <component :is="r.id ? 'button' : 'div'" :class="r.id ? 'up-row' : 'away-row'" @click="r.id && open(r.id)">
                <span :class="['dot', r.state]" />
                <span class="up-main"><b dir="auto">{{ r.title }}</b><span v-if="r.text" class="up-ask" dir="auto">{{ r.text }}</span>
                  <span class="up-sub"><span>{{ r.repo }}</span><span>{{ r.at ? ageText(r.at, state.now) : 'ended' }}</span><span v-if="r.files">{{ r.files }} {{ r.files === 1 ? 'file' : 'files' }} changed <span class="away-plus" dir="ltr">+{{ r.added }}</span> <span class="away-minus" dir="ltr">−{{ r.deleted }}</span></span></span></span>
              </component>
            </li>
          </TransitionGroup>
          <button v-if="g.rows.length > shown(g).length || all.has(g.id)" class="linkbtn up-all" :aria-expanded="all.has(g.id)" @click="toggle(g.id)">{{ all.has(g.id) ? 'Show fewer' : `Show all ${g.rows.length}` }}</button>
        </section>
      </div>
      <div class="away-col">
        <section aria-labelledby="away-merged" data-enter>
          <h3 id="away-merged">{{ ticked.length ? 'Merged and ticked off' : 'Merged' }} <b v-if="data && !data.errors.length">{{ merged }}</b></h3>
          <DoneList :period="away" :data="data" :loading="asking" :asked-at="askedAt" :error="failed" :todos="ticked" :others="[]" @retry="ask" />
        </section>
        <div class="away-foot"><button class="btn" @click="emit('updates')">Open Updates</button></div>
      </div>
    </div>
  </div>
</template>
