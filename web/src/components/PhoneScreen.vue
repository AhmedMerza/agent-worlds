<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Phone } from '../types'
import { setPhoneControl } from '../store'
import { avcCodec, keyMessage, toVideo, CONFIG, KEY, type ControlMsg } from '../screen'
import ImageViewer from './ImageViewer.vue'
import { pop } from '../motion'

/**
 * One phone's live screen. The server relays scrcpy's H.264 and this decodes it with WebCodecs onto a canvas.
 * Taps and keys are sent only when control is on for this phone; the server enforces that too.
 */
const props = defineProps<{ phone: Phone }>()
const emit = defineEmits<{ changed: [] }>()

type Status = 'connecting' | 'waiting' | 'live' | 'taken' | 'error' | 'unsupported'
const status = ref<Status>('VideoDecoder' in window ? 'connecting' : 'unsupported')
/** Browsers offer the video decoder only on https or this computer: a plain http address on the network has none. */
const insecure = !window.isSecureContext
/** A finger, not a mouse: the hints say tap, not click. */
const touch = matchMedia('(pointer: coarse)').matches
const frame = ref<HTMLElement | null>(null)
const canFull = !!document.fullscreenEnabled
function fullScreen() { void frame.value?.requestFullscreen().catch(() => {}) }
const message = ref('')
const size = ref({ width: 0, height: 0 })
const control = ref(false)
const remote = ref(false)
const startedAt = ref(Date.now())
const now = ref(Date.now())
const canvas = ref<HTMLCanvasElement | null>(null)
const liveDot = ref<HTMLElement | null>(null)
const shot = ref<{ url: string; name: string } | null>(null)
const shooting = ref(false)
const toggling = ref(false)
let ws: WebSocket | null = null
let decoder: VideoDecoder | null = null
let config: Uint8Array | null = null
let needKey = true
let ts = 0
/** The phone's server answered on this connection (sent its name and codec). */
let answered = false
const tick = setInterval(() => { now.value = Date.now() }, 500)

const elapsed = computed(() => Math.floor((now.value - startedAt.value) / 1000))
const ratio = computed(() => (size.value.width ? `${size.value.width} / ${size.value.height}` : '9 / 19.5'))

function draw(frame: VideoFrame) {
  const c = canvas.value
  if (c) {
    if (c.width !== frame.displayWidth || c.height !== frame.displayHeight) { c.width = frame.displayWidth; c.height = frame.displayHeight }
    c.getContext('2d')!.drawImage(frame, 0, 0)
    if (status.value === 'waiting') { status.value = 'live'; requestAnimationFrame(() => pop(liveDot.value, 0.4)) }
  }
  frame.close()
}
function onPacket(buf: ArrayBuffer) {
  const flags = new Uint8Array(buf, 0, 1)[0]
  const data = new Uint8Array(buf, 1)
  if (flags & CONFIG) {
    config = data.slice()
    const codec = avcCodec(config)
    if (!codec) return fail('The phone sent a video format this page cannot read.')
    closeDecoder()
    decoder = new VideoDecoder({ output: draw, error: (e) => fail(`The picture could not be decoded: ${e.message}`) })
    decoder.configure({ codec, optimizeForLatency: true })
    needKey = true
    return
  }
  if (!decoder || decoder.state !== 'configured') return
  const key = !!(flags & KEY)
  // Behind (slow device or link): skip to the next key frame instead of queueing.
  if (!key && (needKey || decoder.decodeQueueSize > 3)) { needKey = true; return }
  needKey = false
  const chunk = key && config ? concat(config, data) : data
  decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ts++ * 33_333, data: chunk }))
}
const concat = (a: Uint8Array, b: Uint8Array) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o }

function fail(text: string) { status.value = 'error'; message.value = text; close() }
/** A decoder that failed is already closed, and closing it again throws. */
function closeDecoder() { if (decoder && decoder.state !== 'closed') decoder.close(); decoder = null }
function close() { ws?.close(); ws = null; closeDecoder(); config = null }

function connect() {
  if (!('VideoDecoder' in window)) return
  close()
  status.value = 'connecting'; message.value = ''; startedAt.value = Date.now(); size.value = { width: 0, height: 0 }; answered = false
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const sock = new WebSocket(`${proto}://${location.host}/screen?serial=${encodeURIComponent(props.phone.serial)}`)
  ws = sock
  sock.binaryType = 'arraybuffer'
  sock.onmessage = (e) => {
    if (typeof e.data !== 'string') return onPacket(e.data)
    const m = JSON.parse(e.data)
    if (m.type === 'meta') { answered = true; control.value = m.control; remote.value = m.remote; status.value = 'waiting' }
    else if (m.type === 'size') size.value = { width: m.width, height: m.height }
    else if (m.type === 'error') { status.value = 'error'; message.value = m.message }
  }
  sock.onclose = (e) => {
    if (ws !== sock) return
    ws = null
    if (e.code === 4003) return connect() // control turned on or off: reopen with the new setting
    if (e.code === 4002) { status.value = 'taken'; return }
    if (e.code === 4001) { location.reload(); return } // this browser was signed out
    if (status.value === 'error') return
    status.value = 'error'
    // Closed before the phone said anything: it was unplugged, or adb lost it.
    message.value ||= !answered
      ? 'Could not reach the phone. Check that it is still plugged in (or on Wi-Fi) and unlocked.'
      : 'The connection to the phone closed.'
  }
}
watch(() => props.phone.serial, connect, { immediate: true })
onBeforeUnmount(() => { close(); clearInterval(tick); if (shot.value) URL.revokeObjectURL(shot.value.url) })

function send(m: ControlMsg) { if (control.value && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)) }
let pending: { x: number; y: number } | null = null
function pointer(e: PointerEvent, a: 0 | 1 | 2) {
  if (!control.value || !size.value.width) return
  const p = toVideo(e.clientX, e.clientY, canvas.value!.getBoundingClientRect(), size.value.width, size.value.height)
  if (a !== 2) pending = null // a queued move must not arrive after the lift
  if (a === 0) { canvas.value!.setPointerCapture(e.pointerId); canvas.value!.focus() }
  if (a === 2) {
    if (!(e.buttons & 1)) return
    if (!pending) requestAnimationFrame(() => { if (pending) send({ t: 'touch', a: 2, ...pending }); pending = null })
    pending = p
    return
  }
  send({ t: 'touch', a, ...p })
}
function key(e: KeyboardEvent) {
  const m = control.value ? keyMessage(e) : null
  if (!m) return
  e.preventDefault(); e.stopPropagation()
  send(m)
}
function paste(e: ClipboardEvent) {
  const text = e.clipboardData?.getData('text')
  if (control.value && text) { e.preventDefault(); send({ t: 'text', s: text.slice(0, 300) }) }
}

async function toggleControl() {
  toggling.value = true
  const r = await setPhoneControl(props.phone.serial, !props.phone.control)
  toggling.value = false
  if (!r.ok) { message.value = r.error; return }
  emit('changed')
}
async function screenshot() {
  shooting.value = true
  try {
    const r = await fetch(`/api/devices/screenshot?serial=${encodeURIComponent(props.phone.serial)}`)
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`)
    if (shot.value) URL.revokeObjectURL(shot.value.url)
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
    shot.value = { url: URL.createObjectURL(await r.blob()), name: `${props.phone.name}-${stamp}.png` }
  } catch (e) { message.value = `Screenshot failed: ${(e as Error).message}` }
  shooting.value = false
}
const buttons: { label: string; msg: ControlMsg }[] = [
  { label: 'Back', msg: { t: 'back' } }, { label: 'Home', msg: { t: 'key', k: 'home' } }, { label: 'Recents', msg: { t: 'key', k: 'appSwitch' } },
  { label: 'Rotate', msg: { t: 'rotate' } }, { label: 'Wake', msg: { t: 'key', k: 'wakeup' } },
]
</script>

<template>
  <section class="pscreen" :aria-label="`${phone.name} screen`">
    <div ref="frame" class="pscreen-frame" :style="{ aspectRatio: ratio }">
      <canvas
        ref="canvas" :class="{ hidden: status !== 'live', ctl: control }" :tabindex="control ? 0 : -1"
        :aria-label="control ? `${phone.name} screen: click to tap, drag to swipe, type when focused` : `${phone.name} screen, view only`"
        @pointerdown="pointer($event, 0)" @pointermove="pointer($event, 2)" @pointerup="pointer($event, 1)" @pointercancel="pointer($event, 1)"
        @keydown="key" @paste="paste" @contextmenu.prevent
      />
      <div v-if="status !== 'live'" class="pscreen-state" role="status">
        <template v-if="status === 'connecting' || status === 'waiting'">
          <span class="spin" aria-hidden="true" />
          <b>{{ status === 'connecting' ? 'Starting the phone\'s screen' : 'Waiting for the first picture' }}</b>
          <span class="soon">{{ elapsed }} s · usually 2–6 s</span>
        </template>
        <template v-else-if="status === 'taken'">
          <b>This screen is open in another window.</b>
          <span class="soon">One window at a time can show a phone.</span>
          <button class="btn primary" @click="connect">Show it here</button>
        </template>
        <template v-else-if="status === 'unsupported'">
          <b>This browser can't play the live screen{{ insecure ? ' on this address' : '' }}.</b>
          <span class="soon">{{ insecure ? 'Browsers only play it over https or on this computer. Open Agent Worlds through the fixed link instead. Screenshots work here.' : 'Use Chrome, Edge, or Safari 16.4 or newer. Screenshots still work.' }}</span>
        </template>
        <template v-else>
          <b>The screen stopped.</b>
          <span class="soon">{{ message }}</span>
          <button class="btn primary" @click="connect">Try again</button>
        </template>
      </div>
    </div>

    <div class="pscreen-side">
      <div>
        <h3>{{ phone.name }}</h3>
        <p class="soon">
          <span v-if="status === 'live'" ref="liveDot" class="live-dot" aria-hidden="true" />{{ status === 'live' ? 'Live' : 'Not live' }}
          <template v-if="remote"> · smaller picture over the link, to keep it close to real time</template>
        </p>
      </div>

      <div class="pscreen-control">
        <label class="switch">
          <input type="checkbox" :checked="phone.control" :disabled="toggling" @change="toggleControl">
          <span><b>Allow tap and type</b><br><span class="soon">{{ phone.control ? 'Clicks, drags and your keyboard reach this phone.' : 'Off: you can only watch. Turn on to tap and type from here.' }}</span></span>
        </label>
      </div>

      <div class="pscreen-tools">
        <button class="btn" :disabled="shooting" @click="screenshot">{{ shooting ? 'Taking…' : 'Screenshot' }}</button>
        <button v-if="canFull" class="btn" :disabled="status !== 'live'" @click="fullScreen">Full screen</button>
      </div>
      <div class="pscreen-btns" role="group" aria-label="Phone buttons">
        <button v-for="b in buttons" :key="b.label" class="btn" :disabled="!control || status !== 'live'" @click="send(b.msg)">{{ b.label }}</button>
      </div>
      <p v-if="!control" class="soon">The phone buttons need "Allow tap and type".</p>
      <p v-else-if="touch" class="soon">Tap the screen to tap the phone, drag to swipe. Recents shows the apps that are open.</p>
      <p v-else class="soon">Click the screen to tap, drag to swipe. With the screen focused, your keyboard types into the phone and Esc is Back.</p>
      <p v-if="message && status !== 'error'" class="err" role="alert">{{ message }}</p>
    </div>
    <ImageViewer v-if="shot" :src="shot.url" :name="shot.name" :alt="`Screenshot of ${phone.name}`" @close="shot = null" />
  </section>
</template>
