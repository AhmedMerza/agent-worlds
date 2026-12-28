<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import { gsap } from 'gsap'
import { DUR, EASE, reduced } from '../motion'

/** A picture to read: opens fitted, a click zooms to full size at that point, drag pans, a second click fits again. */
const props = defineProps<{ src: string; alt: string; name?: string }>()
const emit = defineEmits<{ close: [] }>()
const box = ref<HTMLElement | null>(null)
const img = ref<HTMLImageElement | null>(null)
const zoomed = ref(false)
const tapWord = matchMedia('(pointer: coarse)').matches ? 'tap' : 'click'
let drag: { x: number; y: number; left: number; top: number; moved: boolean } | null = null

async function toggle(e: MouseEvent) {
  if (drag?.moved) return
  const el = img.value!, b = box.value!
  if (zoomed.value) { zoomed.value = false; return }
  const r = el.getBoundingClientRect()
  const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height
  const fitted = r.width
  zoomed.value = true
  await nextTick()
  b.scrollLeft = fx * el.naturalWidth - b.clientWidth / 2
  b.scrollTop = fy * el.naturalHeight - b.clientHeight / 2
  // The picture grows out of the point that was clicked, instead of jumping to full size.
  if (!reduced()) gsap.from(el, { scale: fitted / el.naturalWidth, transformOrigin: `${fx * 100}% ${fy * 100}%`, duration: DUR.pop, ease: EASE.content, overwrite: 'auto', clearProps: 'transform,transformOrigin' })
}
function down(e: PointerEvent) {
  if (!zoomed.value || e.button !== 0) return
  drag = { x: e.clientX, y: e.clientY, left: box.value!.scrollLeft, top: box.value!.scrollTop, moved: false }
}
function move(e: PointerEvent) {
  if (!drag) return
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y
  if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true
  box.value!.scrollLeft = drag.left - dx
  box.value!.scrollTop = drag.top - dy
}
function up() { setTimeout(() => { drag = null }) }
// Back closes the picture, not the page or chat under it: it gets a history entry of its own.
const onPop = () => emit('close')
let closing = false
const entry = `${Date.now()}.${Math.random()}` // its own: other entries can carry an older one, as after a reload
const close = () => { if (!closing) { closing = true; history.back() } } // a double tap must not go back twice
const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
const closeBtn = ref<HTMLButtonElement | null>(null)
const back = document.activeElement as HTMLElement | null
onMounted(() => { history.pushState({ ...history.state, awViewer: entry }, ''); window.addEventListener('popstate', onPop); window.addEventListener('keydown', key, true); closeBtn.value?.focus() })
onUnmounted(() => {
  window.removeEventListener('popstate', onPop)
  if (history.state?.awViewer === entry) history.back() // closed from outside: its entry goes too
  window.removeEventListener('keydown', key, true); back?.focus?.({ preventScroll: true })
})
</script>

<template>
  <div class="viewer" role="dialog" aria-modal="true" :aria-label="alt">
    <div class="viewer-bar">
      <span class="viewer-hint">{{ zoomed ? `Drag to move around · ${tapWord} to fit` : `${tapWord[0].toUpperCase() + tapWord.slice(1)} where you want to zoom in` }}</span>
      <a class="btn" :href="src" target="_blank" rel="noopener">Open original</a>
      <a class="btn" :href="src" :download="name ?? 'screenshot.png'">Download</a>
      <button ref="closeBtn" class="btn" @click="close">Close</button>
    </div>
    <div ref="box" :class="['viewer-box', { zoomed }]" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up">
      <img ref="img" :src="src" :alt="alt" draggable="false" @click="toggle">
    </div>
  </div>
</template>
