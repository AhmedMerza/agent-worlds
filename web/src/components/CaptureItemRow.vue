<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { CaptureItem, Session, Todo } from '../types'
import { editCaptureItem, editTodo, fileCaptureItem, state } from '../store'
import { canFile, type RepoOption } from '../captures'
import { todoSession } from '../updates'
import { pop } from '../motion'

const props = defineProps<{ captureId: string; item: CaptureItem; repos: RepoOption[]; open?: boolean }>()
const emit = defineEmits<{ start: [todo: Todo]; session: [s: Session] }>()
/** Once on the to-do list, that one is the text: what is typed here is saved there. */
const listed = computed(() => props.item.status === 'listed')
const todo = computed(() => (listed.value && props.item.todoId ? state.todos[props.item.todoId] : undefined))
const now = computed(() => (todo.value ? { title: todo.value.title, body: todo.value.note, repo: todo.value.repo } : props.item))
const session = computed(() => (todo.value ? todoSession(todo.value, state.sessions) : null))
const title = ref(now.value.title)
const body = ref(now.value.body)
const expanded = ref(!!props.open)
const busy = ref(false)
const error = ref('')
/** Said for a moment after an edit: typing here has no Save button. */
const saved = ref(false)
let savedTimer: ReturnType<typeof setTimeout> | undefined
const fileBtn = ref<HTMLButtonElement | null>(null)
// The server's copy wins when it changes (another device, or the reply to our own edit).
watch(() => now.value.title, (t) => { title.value = t })
watch(() => now.value.body, (b) => { body.value = b })
const paths = computed(() => props.repos.map((r) => r.path))
const fileable = computed(() => canFile({ status: listed.value ? 'pending' : props.item.status, repo: now.value.repo }, paths.value))
const locked = computed(() => props.item.status === 'filing' || props.item.status === 'filed' || (listed.value && (!todo.value || !!todo.value.doneAt)))
const shown = computed(() => error.value || props.item.error || '')

async function save(patch: Parameters<typeof editCaptureItem>[2]): Promise<boolean> {
  error.value = ''
  const { title: t, body: note, repo } = patch
  const r = todo.value && !patch.status ? await editTodo(todo.value.id, { title: t, note, repo }) : await editCaptureItem(props.captureId, props.item.id, patch)
  if (!r.ok) error.value = r.error
  else if (!patch.status) { saved.value = true; clearTimeout(savedTimer); savedTimer = setTimeout(() => { saved.value = false }, 2500) }
  return r.ok
}
function saveTitle() {
  const t = title.value.trim()
  if (!t) { title.value = now.value.title; return }
  if (t !== now.value.title) void save({ title: t })
}
function saveBody() { if (body.value !== now.value.body) void save({ body: body.value }) }
const saveText = async (): Promise<boolean> => (!title.value.trim() || title.value.trim() === now.value.title || await save({ title: title.value.trim() }))
  && (body.value === now.value.body || await save({ body: body.value }))
/** With the text on screen: an edit just typed may not be back from the server yet. */
async function start() {
  if (busy.value) return
  busy.value = true
  const t = todo.value && { ...todo.value, title: title.value.trim() || todo.value.title, note: body.value }
  const ok = await saveText()
  busy.value = false
  if (ok && t) emit('start', t)
}
async function file() {
  if (busy.value) return
  if (!fileable.value) { error.value = 'Pick a project first, then create the issue.'; return }
  busy.value = true; error.value = ''
  // A title still being typed is saved first, so the issue gets what is on screen.
  // If saving fails, nothing is filed: the issue would carry the old text, and a filed issue can't be taken back.
  if (!await saveText()) { busy.value = false; return }
  const r = await fileCaptureItem(props.captureId, props.item.id)
  busy.value = false
  if (!r.ok) error.value = r.error
}
/** The title wraps instead of scrolling sideways: a title you can't read can't be reviewed. */
const titleEl = ref<HTMLTextAreaElement | null>(null)
function fit() { const el = titleEl.value; if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px` } }
// Locking (filed, dropped) drops the field padding, so measure the height again.
watch([title, () => props.item.status], () => void nextTick(fit))
onMounted(() => { fit(); if (props.open) void nextTick(() => fileBtn.value?.focus()) })
// Filed: the badge lands where the buttons were (the secondary reaction to Create issue).
const done = ref<HTMLElement | null>(null)
watch(() => props.item.status, (s, was) => { if ((s === 'filed' || s === 'listed') && was !== s) void nextTick(() => pop(done.value?.querySelector('.badge'))) })
</script>

<template>
  <li :class="['cap-item', item.status]" data-enter-row>
    <div class="cap-row">
      <textarea ref="titleEl" v-model="title" class="cap-title" rows="1" dir="auto" maxlength="250" :disabled="locked || item.status === 'dropped'"
                aria-label="Title" @input="fit" @blur="saveTitle" @keydown.enter.prevent="($event.target as HTMLTextAreaElement).blur()" />
      <button class="linkbtn cap-more" :aria-expanded="expanded" @click="expanded = !expanded">{{ expanded ? 'Hide details' : 'Details' }}</button>
    </div>
    <textarea v-if="expanded" v-model="body" class="cap-body" dir="auto" rows="3" maxlength="20000" :disabled="locked || item.status === 'dropped'"
              aria-label="Details" placeholder="What is wanted, and why" @blur="saveBody" />

    <div v-if="item.status === 'filed'" ref="done" class="cap-done">
      <span class="badge mgd">Filed</span>
      <a v-if="item.issueUrl" :href="item.issueUrl" :title="item.issueUrl" target="_blank" rel="noopener" class="cap-link" dir="ltr">{{ item.issueUrl.replace(/^https?:\/\//, '') }}</a>
    </div>
    <div v-else-if="item.status === 'dropped'" class="cap-done">
      <span class="badge">Removed</span>
      <button class="linkbtn" @click="save({ status: item.action === 'issue' ? 'pending' : 'listed' })">Undo</button>
    </div>
    <div v-else-if="listed && locked" class="cap-done"><span class="badge">{{ todo ? 'Done' : 'No longer on your list' }}</span></div>
    <template v-else-if="item.status === 'check'">
      <p class="err">Agent Worlds restarted while filing this. Check the project's issues before filing again.</p>
      <div class="actions">
        <button class="btn" @click="save({ status: 'pending' })">It wasn't filed</button>
        <button class="btn" @click="save({ status: 'dropped' })">It was filed</button>
      </div>
    </template>
    <div v-if="todo && !locked" ref="done" class="cap-done"><span class="badge mgd">On your to-do list</span><span v-if="item.action === 'start' && !todo.start" class="cap-said">Not started yet: press Start session</span><span v-if="saved" class="cap-said" role="status">Saved</span></div>
    <div v-else-if="item.status === 'pending' && item.action === 'issue'" class="cap-done"><span class="badge">Issue not created yet</span><span v-if="saved" class="cap-said" role="status">Saved</span></div>
    <div v-if="item.status === 'pending' || item.status === 'filing' || (todo && !locked)" class="cap-acts">
      <select class="cap-repo" :value="now.repo && paths.includes(now.repo) ? now.repo : ''" :disabled="locked" :aria-invalid="!fileable && (!listed || item.action === 'start')" aria-label="Project"
              @change="error = ''; save({ repo: ($event.target as HTMLSelectElement).value || null })">
        <option value="" :disabled="!listed">{{ listed && item.action !== 'start' ? 'No project' : 'Pick a project…' }}</option>
        <option v-for="r in repos" :key="r.path" :value="r.path">{{ r.label }}</option>
      </select>
      <template v-if="todo">
        <button v-if="session" class="btn" @click="$emit('session', session)"><span :class="['dot', session.state]" />Open session</button>
        <button v-else :class="['btn', { primary: item.action === 'start' }]" :disabled="busy" @click="start">{{ todo.start ? 'Start again' : 'Start session' }}</button>
        <template v-if="!todo.start">
          <button class="btn" :disabled="busy" title="Moves it from your list to the project's issues" @click="file">{{ busy ? 'Creating…' : 'Create issue' }}</button>
          <button class="btn" @click="save({ status: 'dropped' })">Remove</button>
        </template>
      </template>
      <template v-else>
      <button ref="fileBtn" class="btn primary" :disabled="!fileable || busy || item.status === 'filing'" :title="fileable ? '' : 'Pick a project first'" @click="file">
        {{ item.status === 'filing' || busy ? 'Creating…' : 'Create issue' }}
      </button>
      <button class="btn" :disabled="item.status === 'filing'" @click="save({ status: 'listed' })">Add to list</button>
      <button class="btn" :disabled="item.status === 'filing'" @click="save({ status: 'dropped' })">Remove</button>
      </template>
    </div>
    <p v-if="shown" class="err" role="alert">{{ shown }}</p>
  </li>
</template>
