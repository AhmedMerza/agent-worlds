<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { splitUploads } from '../logic'
import ImageViewer from './ImageViewer.vue'

/** A message of yours: its text, and the photos and videos you attached to it. */
const props = defineProps<{ text: string }>()
const parts = computed(() => splitUploads(props.text))
const open = ref<{ url: string; name: string } | null>(null)
/** Pictures this browser cannot draw (a HEIC in Chrome, a deleted file): a link instead of a broken image. */
const bad = reactive(new Set<string>())
</script>

<template>
  <div :class="['bubble', 'you', { media: parts.files.length }]">
    <template v-for="f in parts.files" :key="f.name">
      <a v-if="bad.has(f.name)" :href="f.url" target="_blank" rel="noopener">{{ f.kind === 'image' ? 'Photo' : 'Video' }} that can't be shown here. Open the file</a>
      <button v-else-if="f.kind === 'image'" type="button" class="shot" aria-label="Attached photo, open it large" @click="open = f"><img :src="f.url" alt="" loading="lazy" @error="bad.add(f.name)"><span>Tap to see it full size</span></button>
      <video v-else :src="f.url" controls playsinline preload="metadata" aria-label="Attached video" @error="bad.add(f.name)" />
    </template>
    <span v-if="parts.text" dir="auto">{{ parts.text }}</span>
    <Teleport to="body"><ImageViewer v-if="open" :src="open.url" :name="open.name" alt="Attached photo" @close="open = null" /></Teleport>
  </div>
</template>
