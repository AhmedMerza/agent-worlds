<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { gsap } from 'gsap'
import { DUR, EASE, openOverlay, reduced } from '../motion'

/** A menu that slides up from the bottom of a phone. Back, Escape, a tap outside or a pull down closes it. */
defineProps<{ title: string }>()
const emit = defineEmits<{ close: [] }>()
const root = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
let ctx: gsap.Context | null = null
let closing = false
/** Its own history entry, so Back closes the menu and not the chat under it. */
const close = () => { if (!closing) { closing = true; history.back() } }
defineExpose({ close })
const onPop = () => { closing = true; emit('close') }
const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
const back = document.activeElement as HTMLElement | null
onMounted(() => {
  history.pushState({ ...history.state, awSheet: true }, '')
  window.addEventListener('popstate', onPop); window.addEventListener('keydown', key, true)
  panel.value?.focus({ preventScroll: true })
  ctx = openOverlay(root.value!, panel.value!, null, true)
})
onUnmounted(() => {
  window.removeEventListener('popstate', onPop); window.removeEventListener('keydown', key, true)
  if (!closing && history.state?.awSheet) history.back() // closed from outside: its entry goes too, unless it already has
  ctx?.revert()
  back?.focus?.({ preventScroll: true })
})
/** Tab stays inside the menu. */
function trap(e: KeyboardEvent) {
  const all = [...panel.value!.querySelectorAll<HTMLElement>('button:not(:disabled),select,input')]
  const at = document.activeElement
  if (e.shiftKey ? at === all[0] || at === panel.value : at === all.at(-1)) { e.preventDefault(); (e.shiftKey ? all.at(-1) : all[0])?.focus() }
}
let from: number | null = null, moved = 0
function down(e: PointerEvent) { from = e.clientY; moved = 0; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) }
function move(e: PointerEvent) { if (from === null) return; moved = Math.max(0, e.clientY - from); gsap.set(panel.value, { y: moved, overwrite: true }) }
function up() {
  if (from === null) return
  from = null
  if (moved > 80) return close()
  gsap.to(panel.value, { y: 0, duration: reduced() ? 0 : DUR.exit, ease: EASE.content, clearProps: 'transform' })
}
</script>

<template>
  <Teleport to="body">
    <div ref="root" class="ph-dim" @click.self="close">
      <section ref="panel" class="ph-sheet" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1" @keydown.tab="trap">
        <header @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up"><i aria-hidden="true" /><h2>{{ title }}</h2></header>
        <div class="ph-sheet-body"><slot :close="close" /></div>
      </section>
    </div>
  </Teleport>
</template>
