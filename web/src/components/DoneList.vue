<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { gsap } from 'gsap'
import type { Change, Todo, Updates, Work } from '../types'
import { editTodo, pictureSrc, showToast } from '../store'
import { baseName } from '../logic'
import { byProject, lastWorked, plainTitle, whenText, type Period } from '../updates'
import { DUR, EASE, reduced, staggerOf } from '../motion'
import ImageViewer from './ImageViewer.vue'

/** Merged pull requests by project, to-dos you ticked, and work that was not merged. */
const props = defineProps<{ period: Period; data: Updates | null; loading: boolean; askedAt: number; error: string; todos: Todo[]; others: Work[] }>()
const emit = defineEmits<{ retry: [] }>()
const groups = computed(() => byProject(props.data?.changes ?? []))
const most = computed(() => Math.max(1, ...groups.value.map((g) => g.changes.length)))
/** A short list is open; a long one starts as counts, and you open what you want. */
const SHORT = 12
const toggled = ref(new Set<string>())
const isOpen = (p: string) => (props.data!.changes.length <= SHORT) !== toggled.value.has(p)
const toggle = (p: string) => { if (!toggled.value.delete(p)) toggled.value.add(p) }

const pictures = ref(new Set<string>())
const togglePictures = (c: Change) => { if (!pictures.value.delete(c.url)) pictures.value.add(c.url) }
const failed = ref(new Set<string>())
/** The server knows a picture only from a list it read: the period is asked first, then the pictures again. */
let again = false
function retryPictures() { again = true; emit('retry') }
watch(() => props.data, () => { if (again) { again = false; failed.value.clear() } })
/** Taller than its box: it shows its top, and says there is more. */
const tall = ref(new Set<string>())
function onPicture(e: Event, url: string) { const i = e.target as HTMLImageElement; if (i.offsetHeight > i.parentElement!.clientHeight + 2) tall.value.add(url) }
const viewing = ref<{ src: string; alt: string } | null>(null)

async function undo(t: Todo) { const r = await editTodo(t.id, { done: false }); showToast(r.ok ? 'Back on your to-do list' : r.error) }

/** Measured on a busy account. */
const usual = computed(() => { const days = (Math.min(props.period.to, Date.now()) - props.period.from) / 86_400_000; return days <= 2 ? 'usually about 2 s' : days <= 8 ? 'a week usually takes about 5 s' : days <= 32 ? 'a month can take 15 s' : 'a period this long can take a minute or more' })
/** A site you are signed out of, in words you can act on. */
const why = (e: { host: string; error: string }) => (/\b401\b|auth login|not logged in/i.test(e.error) ? `you are signed out there. Run “${e.host === 'github.com' ? 'gh' : 'glab'} auth login” in a terminal, then try again.` : e.error)
const secs = ref(0)
let clock: ReturnType<typeof setInterval> | undefined
watch(() => props.loading && !props.data, (on) => { clearInterval(clock); secs.value = 0; if (on) clock = setInterval(() => { secs.value++ }, 1000) }, { immediate: true })
onUnmounted(() => clearInterval(clock))

// The answer arrives after the page: its rows come in and the bars grow, once for each period.
const list = ref<HTMLElement | null>(null)
watch(() => !!props.data, async (has) => {
  if (!has || reduced()) return
  await nextTick()
  const rows = list.value?.querySelectorAll('.up-project'), bars = list.value?.querySelectorAll('.up-bar i')
  if (!rows?.length) return
  const rtl = getComputedStyle(list.value!).direction === 'rtl'
  gsap.from(rows, { y: 10, opacity: 0, duration: DUR.content, ease: EASE.content, stagger: staggerOf(rows.length), clearProps: 'transform,opacity' })
  gsap.from(bars!, { scaleX: 0, transformOrigin: rtl ? '100% 50%' : '0% 50%', duration: 0.8, ease: EASE.surface, stagger: 0.04, delay: 0.12, clearProps: 'transform,transformOrigin' })
}, { immediate: true })
</script>

<template>
  <div ref="list" class="up-list">
    <p v-if="error" class="err" role="alert">{{ error }} <button class="linkbtn" @click="$emit('retry')">Try again</button></p>
    <div v-for="e in data?.errors" :key="e.host" class="up-missing" role="alert">
      <span><b>{{ e.host }}</b> could not be asked, so its work is missing here: {{ why(e) }} <span class="up-asked">(asked at {{ new Date(askedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }})</span></span>
      <button class="btn" :disabled="loading" @click="$emit('retry')">{{ loading ? 'Asking…' : 'Try again' }}</button>
    </div>
    <template v-if="!data && loading">
      <p class="up-none" role="status">Asking GitHub and GitLab what was merged… {{ secs ? `${secs} s, ` : '' }}{{ usual }}</p>
      <div v-for="n in 3" :key="n" class="up-skeleton" aria-hidden="true" />
    </template>
    <template v-if="data">
      <p v-if="!data.changes.length && !todos.length && !data.errors.length" class="up-none">Nothing was merged or ticked in this period{{ others.length ? ', but there was other work' : '' }}.</p>

      <div v-if="todos.length" class="up-project">
        <h4>From your to-do list <b>{{ todos.length }}</b></h4>
        <ul class="up-changes">
          <li v-for="t in todos" :key="t.id"><span class="up-tick" aria-hidden="true">✓</span>
            <span class="up-main"><b dir="auto">{{ t.title }}</b><span class="up-sub">{{ whenText(t.doneAt!, period) }}<template v-if="t.repo"> · {{ baseName(t.repo) }}</template></span></span>
            <button class="linkbtn" @click="undo(t)">Put back</button></li>
        </ul>
      </div>

      <div v-for="g in groups" :key="g.project" class="up-project">
        <button class="up-fold" :aria-expanded="isOpen(g.project)" @click="toggle(g.project)">
          <span class="up-name"><b>{{ g.name }}</b><span>{{ g.changes.length }}</span></span>
          <span v-if="groups.length > 1" class="up-bar" aria-hidden="true"><i :style="{ width: `${(g.changes.length / most) * 100}%` }" /></span>
        </button>
        <ul v-if="isOpen(g.project)" class="up-changes">
          <li v-for="c in g.changes" :key="c.url">
            <span class="up-main">
              <b dir="auto">{{ plainTitle(c.title).text }}</b>
              <span class="up-sub"><span v-if="plainTitle(c.title).kind" :class="['tag', plainTitle(c.title).kind === 'Fix' ? 'fix' : 'new']">{{ plainTitle(c.title).kind }}</span>{{ whenText(c.mergedAt, period) }}
                <a :href="c.url" target="_blank" rel="noopener" :aria-label="`Open pull request ${c.number}`">#{{ c.number }}</a>
                <button v-if="c.pictures.length" class="linkbtn" :aria-expanded="pictures.has(c.url)" @click="togglePictures(c)">{{ pictures.has(c.url) ? 'Hide' : 'Show' }} {{ c.pictures.length }} {{ c.pictures.length === 1 ? 'picture' : 'pictures' }}</button></span>
              <span v-if="pictures.has(c.url)" class="up-pictures">
                <figure v-for="p in c.pictures" :key="p.url">
                  <p v-if="failed.has(p.url)" class="up-none">This picture could not be loaded. It is in <a :href="c.url" target="_blank" rel="noopener">the pull request</a>. <button class="linkbtn" :disabled="loading" @click="retryPictures">{{ loading ? 'Asking…' : 'Try again' }}</button></p>
                  <button v-else :aria-label="`Open ${p.alt || 'the picture'} full size`" @click="viewing = { src: pictureSrc(p.url), alt: p.alt || plainTitle(c.title).text }">
                    <img :src="pictureSrc(p.url)" :alt="p.alt" loading="lazy" @load="onPicture($event, p.url)" @error="failed.add(p.url)">
                    <span v-if="tall.has(p.url)" class="up-more">Open to see all of it</span>
                  </button>
                  <figcaption v-if="p.alt" dir="auto">{{ p.alt }}</figcaption>
                </figure>
              </span>
            </span>
          </li>
        </ul>
      </div>

      <details v-if="others.length" class="up-others">
        <summary>Also worked on, nothing merged ({{ others.length }})</summary>
        <ul class="up-changes">
          <li v-for="w in others" :key="w.id"><span class="up-main"><b dir="auto">{{ w.title }}</b><span class="up-sub">{{ baseName(w.repo) }} · last at {{ whenText(lastWorked(w, period), period) }}</span></span></li>
        </ul>
      </details>
    </template>
    <ImageViewer v-if="viewing" :src="viewing.src" :alt="viewing.alt" @close="viewing = null" />
  </div>
</template>
