<script setup lang="ts">
import { ref } from 'vue'
import { needsYou, runsNeedingYou, state, ui } from '../store'
import { notifySupported, prefs } from '../notify'
import PhoneSheet from './PhoneSheet.vue'
import { openTodos } from '../updates'

/** The phone's bottom bar: the two places, the two things you start, and everything else under More. */
defineProps<{ tab: 'chats' | 'rooms'; captures: number }>()
defineEmits<{ go: [tab: 'chats' | 'rooms']; new: []; 'new-run': []; mute: []; notify: [] }>()
const more = ref(false)
</script>

<template>
  <nav class="ph-bar" aria-label="Main">
    <i class="ph-ind" aria-hidden="true" :style="{ '--at': more ? 4 : tab === 'rooms' ? 1 : 0 }" />
    <button :aria-current="tab === 'chats' ? 'page' : undefined" @click="$emit('go', 'chats')">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>Chats<span v-if="needsYou.length + runsNeedingYou.length" class="ph-badge" :aria-label="`${needsYou.length + runsNeedingYou.length} need you`">{{ needsYou.length + runsNeedingYou.length > 99 ? '99+' : needsYou.length + runsNeedingYou.length }}</span>
    </button>
    <button :aria-current="tab === 'rooms' ? 'page' : undefined" @click="$emit('go', 'rooms')">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11l9-7 9 7v9H3zM10 20v-6h4v6" /></svg>Rooms
    </button>
    <button class="ph-new" aria-label="New chat" @click="$emit('new')"><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></span></button>
    <button class="cap-btn" @click="ui.captureOpen = true">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3" /></svg>Capture<span v-if="captures" class="ph-badge count" :aria-label="`${captures} waiting`">{{ captures > 99 ? '99+' : captures }}</span>
    </button>
    <button aria-haspopup="dialog" :aria-expanded="more" @click="more = true">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>More
    </button>
  </nav>
  <PhoneSheet v-if="more" v-slot="{ close }" title="More" @close="more = false">
    <h3>Work</h3>
    <div class="ph-list">
      <button @click="close(); ui.updatesOpen = true">Updates and to-do<small>{{ openTodos(Object.values(state.todos)).length || '' }}</small></button>
      <button @click="close(); $emit('new-run')">New run<small>plan, build and review</small></button>
      <button @click="close(); ui.recentRepo = null; ui.recentOpen = true">Recent sessions</button>
      <button @click="close(); ui.jobsOpen = true">Jobs<small>running and waiting here</small></button>
      <button @click="close(); ui.worldsOpen = true">Manage worlds<small>{{ state.worlds.length }}</small></button>
    </div>
    <h3>Devices</h3>
    <div class="ph-list">
      <button @click="close(); ui.devicesOpen = true">Devices</button>
      <button @click="close(); ui.phoneOpen = true">Connect a device</button>
    </div>
    <h3>Settings</h3>
    <div class="ph-list">
      <button role="switch" :aria-checked="!prefs.muted" @click="$emit('mute')">Sound<small>{{ prefs.muted ? 'Off' : 'On' }}</small></button>
      <button v-if="notifySupported" role="switch" :aria-checked="prefs.notify" @click="$emit('notify')">Notifications<small>{{ prefs.notify ? 'On' : 'Off' }}</small></button>
      <label>World design<select v-model="ui.worldDesign"><option value="classic">Classic</option><option value="illustrated">Illustrated</option></select></label>
    </div>
  </PhoneSheet>
</template>
