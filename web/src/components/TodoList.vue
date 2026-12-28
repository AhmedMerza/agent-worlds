<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { Session, Todo } from '../types'
import { addTodo, deleteTodo, editTodo, state } from '../store'
import { baseName, stateLabel } from '../logic'
import { repoOptions } from '../captures'
import { openTodos } from '../updates'
import { enterRow, leaveRow, pop } from '../motion'

/** Things to do or check: add, tick, edit, or start a session on one. */
defineEmits<{ start: [todo: Todo]; open: [s: Session] }>()
const repos = computed(() => repoOptions(state.worlds))
const all = computed(() => openTodos(Object.values(state.todos)))
const project = ref('')
/** Projects that have an open to-do, for the filter. */
const used = computed(() => repos.value.filter((r) => all.value.some((t) => t.repo === r.path)))
const shown = computed(() => (project.value && used.value.some((r) => r.path === project.value) ? all.value.filter((t) => t.repo === project.value) : all.value))

const title = ref(''), repo = ref('')
const adding = ref(false)
const error = ref('')
const titleIn = ref<HTMLInputElement | null>(null)
async function add() {
  if (adding.value) return
  if (!title.value.trim()) { titleIn.value?.focus(); return }
  adding.value = true; error.value = ''
  const r = await addTodo({ title: title.value.trim(), repo: repo.value || null })
  adding.value = false
  if (!r.ok) { error.value = r.error; return }
  title.value = ''
  if (project.value && project.value !== repo.value) project.value = '' // never add one into a list that hides it
  void nextTick(() => titleIn.value?.focus())
}

/** The one whose save or tick is on its way, and the one that failed with why. */
const busy = ref<string | null>(null)
const failed = ref<{ id: string; error: string } | null>(null)
async function save(id: string, run: () => ReturnType<typeof editTodo> | ReturnType<typeof deleteTodo>): Promise<boolean> {
  busy.value = id; failed.value = null
  const r = await run()
  busy.value = null
  if (!r.ok) failed.value = { id, error: r.error }
  return r.ok
}
/** Ticked by mistake: Undo stays until the next one, or until it is put back elsewhere. */
const ticked = ref<Todo | null>(null)
const bar = ref<HTMLElement | null>(null)
async function tick(t: Todo) {
  if (await save(t.id, () => editTodo(t.id, { done: true }))) { ticked.value = t; void nextTick(() => pop(bar.value?.querySelector('b'))) }
}
async function undo() { const t = ticked.value!; const r = await editTodo(t.id, { done: false }); if (r.ok) ticked.value = null; else error.value = r.error }

/** The whole list, to bring an opened form into view with its buttons. */
const list = ref<HTMLElement | null>(null)
const editing = ref<{ id: string; title: string; note: string; repo: string } | null>(null)
const deleting = ref(false)
function edit(t: Todo) { editing.value = { id: t.id, title: t.title, note: t.note, repo: t.repo ?? '' }; deleting.value = false; failed.value = null; void nextTick(() => list.value?.querySelector('.todo-edit')?.scrollIntoView({ block: 'nearest' })) }
async function saveEdit() {
  const e = editing.value!
  // Only a changed project is sent: the old one may be in no world any more.
  const same = (state.todos[e.id]?.repo ?? '') === e.repo
  if (await save(e.id, () => editTodo(e.id, { title: e.title, note: e.note, ...(same ? {} : { repo: e.repo || null }) }))) editing.value = null
}
async function remove() {
  const { id } = editing.value!
  if (await save(id, () => deleteTodo(id))) editing.value = null
}
/** Until its first message arrives a session is known by its terminal only. */
const sessionOf = (t: Todo): Session | null => (!t.start ? null : t.start.sessionId ? state.sessions[t.start.sessionId]
  : Object.values(state.sessions).find((s) => (s.tmux?.session ?? s.direct) === t.start!.terminal)) ?? null
</script>

<template>
  <div ref="list" class="todo">
    <form class="todo-add" @submit.prevent="add">
      <input ref="titleIn" v-model="title" class="todo-in" dir="auto" maxlength="250" placeholder="Something to do or check" aria-label="New to-do" enterkeyhint="done">
      <select v-model="repo" class="todo-in" aria-label="Project of the new to-do"><option value="">No project</option><option v-for="r in repos" :key="r.path" :value="r.path">{{ r.label }}</option></select>
      <button class="btn primary" :disabled="adding">{{ adding ? 'Adding…' : 'Add' }}</button>
    </form>
    <p v-if="error" class="err" role="alert">{{ error }}</p>
    <p v-if="ticked && state.todos[ticked.id]?.doneAt" ref="bar" class="todo-undo" role="status"><b aria-hidden="true">✓</b><span dir="auto">Done: {{ ticked.title }}</span><button class="btn" @click="undo">Undo</button></p>
    <select v-if="used.length > 1" v-model="project" class="todo-in todo-filter" aria-label="Show to-dos of"><option value="">Show all projects ({{ all.length }})</option><option v-for="r in used" :key="r.path" :value="r.path">{{ r.label }}</option></select>
    <p v-if="!all.length" class="up-none">Nothing on the list. Add what you want to do or check, so it is not lost.</p>
    <TransitionGroup tag="ul" class="up-rows" move-class="team-move" :css="false" @enter="enterRow" @leave="leaveRow">
      <li v-for="t in shown" :key="t.id" class="todo-item">
        <form v-if="editing?.id === t.id" class="todo-edit" @submit.prevent="saveEdit" @keydown.esc.stop.prevent="editing = null">
          <label>To do<textarea v-model="editing.title" class="todo-in" dir="auto" rows="2" maxlength="250" @keydown.enter.prevent="saveEdit" /></label>
          <label>Details<textarea v-model="editing.note" class="todo-in" dir="auto" rows="4" maxlength="10000" placeholder="What to look at, links, anything the session should know" /></label>
          <label>Project<select v-model="editing.repo" class="todo-in"><option value="">No project</option><option v-if="editing.repo && !repos.some((r) => r.path === editing!.repo)" :value="editing.repo">{{ baseName(editing.repo) }} (in no world now)</option><option v-for="r in repos" :key="r.path" :value="r.path">{{ r.label }}</option></select></label>
          <div v-if="!deleting" class="actions">
            <button class="btn primary" :disabled="busy === t.id || !editing.title.trim()">Save</button>
            <button type="button" class="btn" @click="editing = null">Cancel</button>
            <button type="button" class="btn danger todo-del" @click="deleting = true">Delete</button>
          </div>
          <div v-else class="actions" role="group" aria-label="Delete this to-do?">
            <span>Delete this to-do? It can't be brought back.</span>
            <button type="button" class="btn danger" :disabled="busy === t.id" @click="remove">Delete it</button>
            <button type="button" class="btn" @click="deleting = false">Keep it</button>
          </div>
        </form>
        <template v-else>
          <button class="todo-tick" :disabled="busy === t.id" :aria-label="`Done: ${t.title}`" title="Done" @click="tick(t)"><i aria-hidden="true">✓</i></button>
          <button class="todo-text" :title="'Edit'" @click="edit(t)">
            <b dir="auto">{{ t.title }}</b>
            <span v-if="t.note" class="todo-note" dir="auto">{{ t.note }}</span>
            <span class="up-sub"><span v-if="t.repo">{{ baseName(t.repo) }}</span><span class="todo-hint">Edit</span></span>
          </button>
          <button v-if="sessionOf(t)" class="btn todo-go" @click="$emit('open', sessionOf(t)!)"><span :class="['dot', sessionOf(t)!.state]" />{{ sessionOf(t)!.state === 'done' ? 'Check result' : stateLabel(sessionOf(t)!, state.now) }}</button>
          <button v-else class="btn todo-go" :title="t.start ? 'Its session is closed. Start another one' : 'Start a session on it'" @click="$emit('start', t)">{{ t.start ? 'Start again' : 'Start session' }}</button>
        </template>
        <p v-if="failed?.id === t.id" class="err" role="alert">{{ failed.error }}</p>
      </li>
    </TransitionGroup>
  </div>
</template>
