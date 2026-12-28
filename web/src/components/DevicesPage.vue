<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Browser, DevicesInfo, Phone } from '../types'
import { devicesInfo, signOutDevice, signOutOthers } from '../store'
import { ageText, deviceText } from '../logic'
import PhoneScreen from './PhoneScreen.vue'
import { enterRow, leaveRow, openOverlay, pop } from '../motion'

const emit = defineEmits<{ close: []; connect: [] }>()
const info = ref<DevicesInfo | null>(null)
const error = ref('')
const now = ref(Date.now())
const selected = ref<string | null>(null)
/** The browser whose sign-out is being confirmed, and one being signed out ('*others': all but this one). */
const confirming = ref<string | null>(null)
const busy = ref<string | null>(null)
/** Said after a sign-out, so it is clear it worked. */
const notice = ref('')
/** After signing the others out with a password set: the confirm's link to change it is gone, so the notice keeps it. */
const noticePw = ref(false)
/** This browser first, then the rest in the server's fixed order (newest sign-in first). */
const browsers = computed(() => { const all = info.value?.browsers ?? []; const me = all.filter((b) => b.device === info.value?.you); return [...me, ...all.filter((b) => b.device !== info.value?.you)] })

const phone = computed(() => info.value?.phones.find((p) => p.serial === selected.value && p.state === 'device') ?? null)
const ready = computed(() => info.value?.phones.filter((p) => p.state === 'device') ?? [])

async function load() {
  const r = await devicesInfo()
  now.value = Date.now()
  if (!r.ok) { error.value = r.error; return }
  error.value = ''
  info.value = r.data
  // On a wide screen, open the only ready phone without a click.
  if (!selected.value && ready.value.length === 1 && matchMedia('(min-width: 900px)').matches) selected.value = ready.value[0].serial
}
let timer: ReturnType<typeof setInterval>
const root = ref<HTMLElement | null>(null)
const closeBtn = ref<HTMLButtonElement | null>(null)
const opener = document.activeElement
let motion: ReturnType<typeof openOverlay> = null
onMounted(() => {
  motion = openOverlay(root.value!, root.value!, opener?.tagName === 'BUTTON' ? opener : null, matchMedia('(max-width: 899px)').matches, true)
  closeBtn.value?.focus({ preventScroll: true }) // a modal page: keyboard and screen-reader focus start inside it
  void load(); timer = setInterval(() => { if (!document.hidden) void load() }, 3000)
})
onUnmounted(() => { clearInterval(timer); motion?.revert(); (opener as HTMLElement | null)?.focus?.({ preventScroll: true }) })
// A count that changes after the page opened (a phone plugged in, a browser signed out) lands with a pop.
const phonesCount = ref<HTMLElement | null>(null), browsersCount = ref<HTMLElement | null>(null)
watch(() => info.value?.phones.length, (n, was) => { if (was !== undefined && n !== was) void nextTick(() => pop(phonesCount.value)) })
watch(() => info.value?.browsers.length, (n, was) => { if (was !== undefined && n !== was) void nextTick(() => pop(browsersCount.value)) })

const ROUTE: Record<string, string> = { 'this computer': 'This computer', network: 'Same network', 'fixed link': 'Fixed link', 'public link': 'Public link' }
const VIA: Record<string, string> = { password: 'password', 'QR code': 'QR code', 'link with token': 'token link' }
const kind = (b: Browser) => (/iPad|Tablet/.test(b.agent) ? 'tablet' : /iPhone|Android.*Mobile/.test(b.agent) ? 'phone' : /Android/.test(b.agent) ? 'tablet' : 'computer')
const online = (b: Browser) => now.value - b.last < 2 * 60_000
const seen = (b: Browser) => (online(b) ? 'active now' : ageText(b.last, now.value))
const transport = (p: Phone) => ({ usb: 'USB', wifi: 'Wi-Fi', emulator: 'Emulator' })[p.transport]
const phoneState = (p: Phone) => (p.state === 'device' ? null : p.state === 'unauthorized' ? 'Waiting for you to allow this computer on the phone' : p.state === 'offline' ? 'Connected but not answering' : p.state)

async function signOut(b: Browser) {
  busy.value = b.device
  const r = await signOutDevice(b.device)
  busy.value = null; confirming.value = null
  if (!r.ok) { error.value = r.error; return }
  if (b.device === info.value?.you) { location.href = '/'; return }
  noticePw.value = false; notice.value = `${deviceText(b.agent)} is signed out. To get back in it needs the password, or a new QR code or link from this computer.`
  await load()
}
const OTHERS = '*others' // not a browser id: those are letters, digits, - and _
const others = computed(() => browsers.value.filter((b) => b.device !== info.value?.you).length)
const othersBox = ref<HTMLElement | null>(null)
/** The question opens under a long list: bring its buttons into view, and keep keyboard focus on it (Cancel, the safe one). */
function askOthers() {
  confirming.value = OTHERS
  void nextTick(() => { othersBox.value?.scrollIntoView({ block: 'nearest' }); othersBox.value?.querySelector<HTMLButtonElement>('.confirm .btn:not(.danger)')?.focus() })
}
function cancelOthers() { confirming.value = null; void nextTick(() => othersBox.value?.querySelector<HTMLButtonElement>('.btn')?.focus()) }
async function signOutAllOthers() {
  busy.value = OTHERS
  const r = await signOutOthers()
  busy.value = null; confirming.value = null
  if (!r.ok) { error.value = r.error; return }
  const n = r.data.signedOut
  notice.value = `${n === 1 ? '1 browser is' : `${n} browsers are`} signed out, and the shared key is new: older token links and QR codes no longer work. Running agents switch to the new key by themselves.`
  noticePw.value = !!info.value?.password
  await load()
}
</script>

<template>
  <div ref="root" class="devices" role="dialog" aria-modal="true" aria-labelledby="devices-title">
    <header class="devices-top" data-enter>
      <button v-if="phone" class="btn back-to-list" @click="selected = null">← All devices</button>
      <h2 id="devices-title">Devices</h2>
      <p class="soon">Everything connected to Agent Worlds, behind the same sign-in.</p>
      <button ref="closeBtn" class="btn close" @click="emit('close')">Close</button>
    </header>
    <p v-if="error" class="err devices-err" role="alert">{{ error }} <button class="linkbtn" @click="load">Try again</button></p>

    <div :class="['devices-body', { picked: !!phone }]">
      <div class="devices-list">
        <section aria-labelledby="phones-h" :class="{ later: info && !info.phones.length }" data-enter>
          <h3 id="phones-h" class="sec">Phones on this PC <span v-if="info?.phones.length" ref="phonesCount" class="dev-count">{{ info.phones.length }}</span></h3>
          <p v-if="!info" class="soon">Looking for phones…</p>
          <p v-else-if="!info.adb" class="hint">Android's adb tool isn't installed on this PC, so phones can't be listed. Install Android platform-tools, then plug a phone in.</p>
          <template v-else>
            <TransitionGroup tag="ul" class="dev-rows" :css="false" @enter="enterRow" @leave="leaveRow">
              <li v-for="(p, i) in info.phones" :key="p.serial" :data-index="i">
                <button :class="['dev-row', 'pick', { on: p.serial === selected }]" :disabled="p.state !== 'device'" :aria-pressed="p.serial === selected" @click="selected = p.serial">
                  <svg class="dev-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18.5h2" /></svg>
                  <span class="dev-main">
                    <b>{{ p.name }}</b>
                    <span v-if="p.model && p.model !== p.name" class="soon">{{ p.model }}</span>
                    <span class="soon">{{ [transport(p), p.android && `Android ${p.android}`].filter(Boolean).join(' · ') }}<template v-if="p.control"> · tap and type on</template></span>
                    <span v-if="phoneState(p)" class="warn-line">{{ phoneState(p) }}</span>
                  </span>
                  <span v-if="p.state === 'device'" class="view-cue" aria-hidden="true">View screen ›</span>
                  <span v-if="p.battery !== null" class="battery" :title="`Battery ${p.battery}%`">
                    <span class="battery-cell" aria-hidden="true"><i :style="{ width: `${p.battery}%` }" :class="{ low: p.battery <= 15 }" /></span>{{ p.battery }}%
                  </span>
                </button>
              </li>
            </TransitionGroup>
            <p class="hint">{{ info.phones.length ? 'Another phone?' : 'No phone yet.' }} Plug it in over USB with USB debugging on, or connect it with adb over Wi-Fi. It shows up here within a few seconds.</p>
          </template>
        </section>

        <section aria-labelledby="browsers-h" data-enter>
          <h3 id="browsers-h" class="sec">Signed-in browsers <span v-if="info?.browsers.length" ref="browsersCount" class="dev-count">{{ info.browsers.length }}</span></h3>
          <p v-if="notice" class="notice" role="status">{{ notice }}<template v-if="noticePw"> If someone may know the password, <button class="linkbtn" @click="emit('connect')">change it in Connect a device</button>.</template></p>
          <p v-if="info && !info.browsers.length" class="hint">No browser has signed in with its own sign-in yet. This one gets one the next time the page loads.</p>
          <TransitionGroup tag="ul" class="dev-rows" :css="false" @enter="enterRow" @leave="leaveRow">
            <li v-for="(b, i) in browsers" :key="b.device" class="dev-row" :data-index="i">
              <svg class="dev-icon" viewBox="0 0 24 24" aria-hidden="true">
                <rect v-if="kind(b) === 'phone'" x="7" y="2.5" width="10" height="19" rx="2" />
                <rect v-else-if="kind(b) === 'tablet'" x="4.5" y="3" width="15" height="18" rx="2" />
                <template v-else><rect x="3" y="4.5" width="18" height="12" rx="1.5" /><path d="M1.5 19.5h21" /></template>
              </svg>
              <span class="dev-main">
                <b>{{ deviceText(b.agent) }}<span v-if="b.device === info?.you" class="badge mgd">this browser</span></b>
                <span v-if="b.legacy" class="warn-line">Signed in before each browser had its own sign-in: it still holds the shared key.</span>
                <span class="soon"><span :class="['dev-seen', { online: online(b) }]">{{ seen(b) }}</span> · {{ ROUTE[b.route] ?? b.route }} · <bdi class="ip">{{ b.ip }}</bdi></span>
                <span class="soon">Signed in {{ ageText(b.first, now) }} by {{ VIA[b.via] ?? b.via }}</span>
                <span v-if="confirming === b.device" class="confirm" role="group" :aria-label="`Sign out ${deviceText(b.agent)}?`">
                  <span>{{ b.device === info?.you ? 'Sign out this browser? You go to the sign-in page.' : b.legacy ? 'Sign it out? Its open pages close. It still holds the shared key, so someone who edits its cookies could get back in: if it was lost or stolen, use Sign out all other browsers below, which also changes the shared key.' : 'Sign it out? It needs the password again, and its open pages close.' }}</span>
                  <button class="btn danger" :disabled="busy === b.device" @click="signOut(b)">{{ busy === b.device ? 'Signing out…' : 'Sign out' }}</button>
                  <button class="btn" @click="confirming = null">Cancel</button>
                </span>
              </span>
              <button v-if="confirming !== b.device" class="btn subtle" :aria-label="`Sign out ${deviceText(b.agent)}`" @click="confirming = b.device">Sign out</button>
            </li>
          </TransitionGroup>
          <div v-if="others || browsers.some((b) => b.legacy)" ref="othersBox" class="dev-others">
            <button v-if="confirming !== OTHERS" class="btn subtle" @click="askOthers">Sign out all other browsers</button>
            <span v-else class="confirm" role="group" aria-label="Sign out all other browsers?">
              <span>Sign out every browser except this one, and change the shared key? Their open pages close, and older token links and QR codes stop working. Running agents keep working.<template v-if="info?.password"> A password is set: if someone may know it, <button class="linkbtn" @click="emit('connect')">change it in Connect a device</button>.</template></span>
              <button class="btn danger" :disabled="busy === OTHERS" @click="signOutAllOthers">{{ busy === OTHERS ? 'Signing out…' : 'Sign out all others' }}</button>
              <button class="btn" @click="cancelOthers">Cancel</button>
            </span>
          </div>
          <details v-if="info?.entries.length" class="dev-history">
            <summary>Every sign-in and failed try ({{ info.entries.length }})</summary>
            <ul class="access">
              <li v-for="(e, i) in info.entries" :key="i" :class="{ bad: !e.ok }">
                <span><b>{{ e.out ? 'Signed out' : e.ok ? 'Signed in' : 'Failed' }}</b> {{ deviceText(e.agent) }} · {{ ageText(e.at, now) }}</span>
                <span class="soon">{{ e.out ? 'from the Devices page, by a browser at' : `by ${VIA[e.via] ?? e.via} from` }} <bdi class="ip">{{ e.ip }}</bdi> ({{ ROUTE[e.route] ?? e.route }})</span>
              </li>
            </ul>
          </details>
        </section>
      </div>

      <div class="devices-view" data-enter>
        <PhoneScreen v-if="phone" :key="phone.serial" :phone="phone" @changed="load" />
        <div v-else class="devices-empty">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18.5h2" /></svg>
          <p>{{ ready.length ? 'Pick a phone to see its screen live.' : 'A phone you plug in can be watched here, live.' }}</p>
          <p class="soon">Watching changes nothing on the phone. Tapping and typing stay off until you turn them on for that phone.</p>
        </div>
      </div>
    </div>
  </div>
</template>
