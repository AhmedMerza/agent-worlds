import type { AgentId, Session, SessionState, World, RoomGroup, Card, Unmanaged, HistorySession, Review, PermissionMode, StepKind, Run, RunStep, Turn, ChangedFile, Command } from './types'

/** States that put a session in Needs you. A finished turn ('done') is not one: it goes to the lounge, its card stays in the chat. */
export const NEEDS_YOU: SessionState[] = ['waiting', 'error']
export const UNSORTED: World = { id: '__unsorted', name: 'Unsorted', color: '#8a92a0', repos: [] }
const CARD_RANK: Record<string, number> = { permission: 0, question: 1, asking: 1, error: 2, done: 3 }

export const LABEL: Record<SessionState, string> = {
  starting: 'Starting', working: 'Working', waiting: 'Needs you', done: 'Done', error: 'Error', idle: 'Idle',
}

/** A first Restart click waits through active work and questions; a second click acts now. */
export const queueRestart = (state: SessionState, queued: boolean): boolean => !queued && (state === 'working' || state === 'waiting')
export const maxSpawnedOf = (raw: string): number | null => {
  const n = raw.trim() ? Number(raw) : NaN
  return Number.isInteger(n) && n >= 0 ? n : null
}

/** What each kind of run step does, in the order a run usually has them. */
export const STEP_LABEL: Record<StepKind, string> = { plan: 'Plan', 'review-plan': 'Review plan', build: 'Build', 'review-code': 'Review code' }
/** Whether a session is (or was) a step's: by id, or by its terminal before its first hook names it (Claude asks to trust a new worktree first). */
export const isStepOf = (st: Pick<RunStep, 'pane' | 'direct' | 'sessionId'>, s: Pick<Session, 'id' | 'tmux' | 'direct'>) =>
  st.sessionId === s.id || (!!st.pane && s.tmux?.pane === st.pane) || (!!st.direct && s.direct === st.direct)
/** "step 2/4 · Review plan" for each session that is a step of a live run, by session id. */
export function stepTags(runs: Run[], sessions: Session[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const r of runs) {
    if (r.status !== 'running' && r.status !== 'waiting') continue
    for (const s of sessions) {
      const i = r.steps.findIndex((st) => isStepOf(st, s))
      if (i >= 0) out[s.id] = `step ${i + 1}/${r.steps.length} · ${STEP_LABEL[r.steps[i].kind]}`
    }
  }
  return out
}
/** A useful name before the user gives a session its own name. The first task stays stable as work progresses. */
export const nameOf = (s: { label?: string | null; repoName: string; task?: string | null }): string =>
  s.label || (s.task ? (s.task.length > 48 ? `${s.task.slice(0, 47).trimEnd()}…` : s.task) : s.repoName)
/** "team of <lead>" for a session a lead started with aw_spawn, else null. */
export const teamOf = (s: { parent?: string | null }, sessions: Record<string, { label?: string | null; repoName: string; task?: string | null }>): string | null =>
  s.parent ? `team of ${sessions[s.parent] ? nameOf(sessions[s.parent]) : 'a lead that ended'}` : null
/** A worker's question to its lead, for the line that says it is not yours; null when it has none. */
export const leadAsk = (s: Session, sessions: Record<string, Session>, now: number): { lead: string | null; question: string; min: number } | null =>
  s.busy?.kind === 'lead' ? { lead: s.parent && sessions[s.parent] ? nameOf(sessions[s.parent]) : null, question: s.card?.kind === 'asking' ? s.card.summary : '', min: Math.max(0, Math.floor((now - s.busy.since) / 60000)) } : null
export type TeamRole = 'Top lead' | 'Sub-lead' | 'Lead' | 'Worker' | null
type Member = { id: string; parent?: string | null; led?: boolean; reportsTo?: string | null }
export const isLead = (r: TeamRole | undefined): boolean => !!r && r !== 'Worker'
/** Session id -> its place in its team. A lead stays one when its workers are done; a top lead has other leads under it. */
export function teamRolesOf(all: Member[]): Record<string, TeamRole> {
  const starters = new Set(all.map((s) => s.parent))
  // A worker that started its own workers is a lead too, under the one that started it
  const tops = new Set(all.map((s) => s.reportsTo ?? (s.led || starters.has(s.id) ? s.parent : null)))
  return Object.fromEntries(all.map((s): [string, TeamRole] => {
    const leads = !!s.led || starters.has(s.id) || tops.has(s.id)
    return [s.id, s.reportsTo || (leads && s.parent) ? 'Sub-lead' : s.parent ? 'Worker' : tops.has(s.id) ? 'Top lead' : leads ? 'Lead' : null]
  }))
}
const RANK: Record<string, number> = { 'Top lead': 0, 'Sub-lead': 1, Lead: 2 }
/** Leads before everyone else, each group in the order it came. */
export const leadsFirst = (roles: Record<string, string | null>) => (a: Session, b: Session): number => (RANK[roles[a.id] ?? ''] ?? 3) - (RANK[roles[b.id] ?? ''] ?? 3)
/** Oldest first, with leads before everyone else: where people sit in the illustrated office, so leads are on its first page. */
export const seatOrder = (sessions: Session[], roles: Record<string, string | null> = {}): Session[] => {
  const lead = leadsFirst(roles)
  return [...sessions].sort((a, b) => lead(a, b) || a.startedAt - b.startedAt || a.id.localeCompare(b.id))
}
/** A worker's name under its lead's row: without the "↳ lead · " its automatic name starts with. */
export const workerName = (s: Session): string => nameOf(s).replace(/^↳ [^·]+ · (?=.)/, '')
/** One line of a team list: a lead with its workers, or one of those workers. depth 1 sits under the row above it. */
export interface TeamRow { s: Session; depth: number; role: TeamRole; workers: Session[] }
/**
 * Sessions as teams: each lead, its workers when `open` has it (else only the ones in `peek`), then the leads under it.
 * Places stay put as work goes on. `rest` is everyone without a lead in this list.
 */
export function teamRows(sessions: Session[], roles: Record<string, TeamRole>, open: Set<string>, peek: Set<string>): { team: TeamRow[]; rest: Session[] } {
  const under = new Map<string, Session[]>(), here = new Set(sessions.map((s) => s.id)), roots: Session[] = []
  for (const s of seatOrder(sessions, roles)) {
    const boss = s.parent ?? s.reportsTo
    if (boss && here.has(boss) && boss !== s.id) under.set(boss, [...(under.get(boss) ?? []), s])
    else if (isLead(roles[s.id])) roots.push(s)
  }
  const team: TeamRow[] = [], placed = new Set<string>()
  const add = (s: Session, depth: number) => {
    if (placed.has(s.id)) return
    const mine = under.get(s.id) ?? [], workers = mine.filter((c) => !isLead(roles[c.id]))
    placed.add(s.id)
    team.push({ s, depth, role: roles[s.id], workers })
    for (const w of workers) {
      placed.add(w.id)
      if (open.has(s.id) || peek.has(w.id)) team.push({ s: w, depth: depth + 1, role: 'Worker', workers: [] })
    }
    for (const l of mine) if (isLead(roles[l.id])) add(l, depth + 1)
  }
  for (const s of roots) add(s, 0)
  return { team, rest: sessions.filter((s) => !placed.has(s.id)) }
}
/** Who a session can be put under: anyone who is not a worker, itself, or already below it. Leads first. */
export function leadChoices(s: Session, all: Session[], roles: Record<string, TeamRole>): Session[] {
  const by = new Map(all.map((x) => [x.id, x]))
  const below = (x: Session | undefined): boolean => {
    for (const seen = new Set<string>(); x && !seen.has(x.id); x = by.get(x.reportsTo ?? '')) { if (x.id === s.id) return true; seen.add(x.id) }
    return false
  }
  return seatOrder(all.filter((x) => !x.parent && !x.ghost && x.state !== 'starting' && !below(x)), roles)
}
/** "5 workers, 2 working, 1 needs you" */
export function teamCount(workers: Session[]): string {
  const n = (f: (s: Session) => boolean) => workers.filter(f).length, w = n((s) => s.state === 'working'), y = queue(workers).length
  return [`${workers.length} ${workers.length === 1 ? 'worker' : 'workers'}`, w && `${w} working`, y && `${y} ${y === 1 ? 'needs' : 'need'} you`].filter(Boolean).join(', ')
}
/** The short name of the CLI a session runs, for labels ("Typing into Kimi"). */
export const agentName = (s: Pick<Session, 'agent'>): string => ({ codex: 'Codex', qwen: 'Qwen', kimi: 'Kimi', gemini: 'Gemini', agy: 'Antigravity' } as Record<string, string>)[s.agent ?? ''] ?? 'Claude'
/** The chooser badge for non-default sessions; Claude stays visually quiet. */
export const agentLabel = (s: Pick<Session, 'agent'>): string | null => s.agent && s.agent !== 'claude' ? agentName(s) : null

/** The state label, with the busy-but-not-you variants of 'working'. */
export function stateLabel(s: Session, now: number): string {
  const b = s.busy
  if (s.state !== 'working' || !b) return LABEL[s.state]
  if (b.kind === 'compact') return 'Compacting'
  if (b.kind === 'lead') return 'Waiting for its lead'
  if (b.tasks) return `${b.tasks} in background`
  return b.nextAt ? `Back in ${Math.max(1, Math.ceil((b.nextAt - now) / 60000))} min` : 'Coming back'
}

/** When did this session start needing the user? Falls back to updatedAt for cards without a waiting time. */
export const since = (s: Session): number => s.waitingSince ?? s.updatedAt

export const waitMinutes = (s: Session, now: number): number =>
  Math.max(0, Math.floor((now - since(s)) / 60000))

/** Done and error cards are finished work, not a wait; only the others say "waiting". */
export function fmtWait(min: number, state: SessionState = 'waiting'): string {
  const done = state === 'done' || state === 'error'
  if (done) return min < 1 ? 'finished just now' : `finished ${min} min ago`
  return min < 1 ? 'waiting <1 min' : `waiting ${min} min`
}

/** 0 = fresh, 1 = slumped at 10 min, 2 = sitting on the floor at 20 min. */
export const tiredLevel = (minutes: number): 0 | 1 | 2 => (minutes >= 20 ? 2 : minutes >= 10 ? 1 : 0)

/** Sessions needing the user: permission, question, error, done; then oldest first. */
export function queue(sessions: Session[]): Session[] {
  return sessions
    .filter((s) => s.card && NEEDS_YOU.includes(s.state))
    .sort((a, b) => (CARD_RANK[a.card!.kind] - CARD_RANK[b.card!.kind]) || (since(a) - since(b)))
}

/** Rooms in world order, then Unsorted (only if used). Sessions with an unknown worldId land in Unsorted. */
export function groupSessions(worlds: World[], sessions: Session[]): RoomGroup[] {
  const known = new Set(worlds.map((w) => w.id))
  const groups: RoomGroup[] = worlds.map((world) => ({ world, sessions: sessions.filter((s) => s.worldId === world.id) }))
  const loose = sessions.filter((s) => !s.worldId || !known.has(s.worldId))
  if (loose.length) groups.push({ world: UNSORTED, sessions: loose })
  return groups
}

/** On-screen order used for the 1-9 keys. Ghosts (other Claude sessions) and folded workers never get a number, so numbers stay put when a folded one shows up because it needs you. */
export const screenOrder = (groups: RoomGroup[], roles: Record<string, TeamRole> = {}, open: Set<string> = new Set()): Session[] => groups.flatMap((g) => {
  const t = teamRows(g.sessions.filter((s) => !s.ghost), roles, open, new Set())
  return [...t.team.map((r) => r.s), ...t.rest]
})

/** Next session in the queue after `currentId`, wrapping; null when the queue is empty.
 *  When the app picked the current selection by itself, the first Space takes the head of the queue instead of skipping it. */
export function nextNeedingYou(q: Session[], currentId: string | null, autoSelected = false): Session | null {
  if (!q.length) return null
  if (autoSelected) return q[0]
  const i = q.findIndex((s) => s.id === currentId)
  return q[(i + 1) % q.length]
}

export interface KeyInfo {
  key: string
  ctrl: boolean
  meta: boolean
  alt: boolean
  /** The event target is an input, textarea, select, contenteditable, a dialog, or inside the terminal. */
  typing: boolean
  /** Focus is on a button/link/summary: Space activates it, so Space is not ours there. */
  onControl?: boolean
  overlayOpen: boolean
}
export type KeyAction =
  | { kind: 'next' } | { kind: 'jump'; index: number } | { kind: 'help' } | { kind: 'escape' }
  | { kind: 'new-task' } | { kind: 'recent' } | { kind: 'leave-terminal' } | { kind: 'mute' } | { kind: 'catchup' } | { kind: 'worlds' } | { kind: 'terminal' } | { kind: 'changes' } | null

/** Decides what a keypress means. Never claims a key while the user is typing (or in the terminal). */
export function routeKey(k: KeyInfo): KeyAction {
  if (k.ctrl && !k.meta && !k.alt && k.key === ']') return { kind: 'leave-terminal' }
  if (k.ctrl || k.meta || k.alt) return null
  if (k.key === 'Escape') return k.overlayOpen ? { kind: 'escape' } : null
  if (k.typing) return null
  if (k.key === ' ') return k.onControl ? null : { kind: 'next' }
  if (k.key === '?') return { kind: 'help' }
  if (k.key === 'n' || k.key === 'N') return { kind: 'new-task' }
  if (k.key === 'r' || k.key === 'R') return { kind: 'recent' }
  if (k.key === 'm' || k.key === 'M') return { kind: 'mute' }
  if (k.key === 'c' || k.key === 'C') return { kind: 'catchup' }
  if (k.key === 'w' || k.key === 'W') return { kind: 'worlds' }
  if (k.key === 'd' || k.key === 'D') return { kind: 'changes' }
  if (k.key === 't' || k.key === 'T' || (k.key === 'Enter' && !k.onControl)) return { kind: 'terminal' }
  if (/^[1-9]$/.test(k.key)) return { kind: 'jump', index: Number(k.key) - 1 }
  return null
}

/** DOM helper for routeKey's `typing` flag. */
/** In the Changes view: [ and ] step to the previous / next file, unless a text field or the terminal has the keys. */
export function fileStepKey(k: { key: string; ctrl: boolean; meta: boolean; alt: boolean }, t: EventTarget | null): -1 | 1 | 0 {
  if (k.ctrl || k.meta || k.alt || (k.key !== '[' && k.key !== ']')) return 0
  const el = t as HTMLElement | null
  if (el?.closest?.('textarea,select,[contenteditable="true"],.xterm,input:not([type="checkbox"])')) return 0
  return k.key === '[' ? -1 : 1
}
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el || !el.closest) return false
  return !!el.closest('input,textarea,select,[contenteditable="true"],.xterm,[role="dialog"]')
}
export function isControlTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  return !!el && !!el.closest && !!el.closest('button,summary,a')
}

/** Ctrl+] is how a keyboard user leaves the terminal (Esc must keep going to Claude). */
export const isLeaveTerminalKey = (e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean =>
  e.ctrlKey && !e.metaKey && !e.altKey && e.key === ']'

export const ctxColor = (pct: number): string => (pct >= 80 ? '#ee705f' : pct >= 50 ? '#f2b84b' : '#72cf98')

/** Question answers: one label per question; multi-select labels are joined with ", ". */
export function buildAnswers(
  questions: { question: string; multiSelect: boolean }[],
  picked: Record<string, string[]>,
): Record<string, string> | null {
  const out: Record<string, string> = {}
  for (const q of questions) {
    const p = picked[q.question] ?? []
    if (!p.length) return null
    out[q.question] = p.join(', ')
  }
  return out
}

/** Which "Always allow" scopes are usable for a permission card. The server says when `Everywhere` is refused. */
export function scopeAvailability(c: Extract<Card, { kind: 'permission' }>): { repo: boolean; world: boolean; all: boolean; allReason: string | null } {
  const why = c.everywhere !== undefined ? c.everywhere : c.risky ? `Not offered: this command ${c.risky}.` : null
  return { repo: true, world: true, all: !why, allReason: why }
}
export const showLearnNudge = (c: Extract<Card, { kind: 'permission' }>): boolean => c.seenCount >= 3

/** Conflicts of one room: dashed links between sessions in the room, and badges for ones whose partner is elsewhere. */
export function roomConflicts(sessions: Session[]): { links: { a: string; b: string; reason: string }[]; badges: string[] } {
  const ids = new Set(sessions.map((s) => s.id))
  const seen = new Set<string>()
  const links: { a: string; b: string; reason: string }[] = []
  const badges = new Set<string>()
  for (const s of sessions) {
    for (const c of s.conflicts ?? []) {
      if (ids.has(c.withId) && c.withId !== s.id) {
        const key = [s.id, c.withId].sort().join('|')
        if (!seen.has(key)) { seen.add(key); links.push({ a: s.id, b: c.withId, reason: c.reason }) }
      } else badges.add(s.id)
    }
  }
  return { links, badges: [...badges] }
}

/** Should a change from `prev` to `next` alert the user? Only the moment a session starts needing them. */
export function startsNeedingYou(prev: Session | undefined, next: Session): boolean {
  if (!NEEDS_YOU.includes(next.state) || !next.card) return false
  if (!prev) return true
  return prev.state !== next.state || !prev.card || cardId(prev.card) !== cardId(next.card)
}
const cardId = (c: Card): string => (c.kind === 'permission' || c.kind === 'question' ? c.requestId : c.kind)

/** Header split: waiting = it cannot go on without an answer; review = it failed (a finished turn is not in the queue). */
export function needSplit(q: Session[]): { waiting: number; review: number } {
  let waiting = 0, review = 0
  for (const s of q) { if (s.card?.kind === 'done' || s.card?.kind === 'error') review++; else waiting++ }
  return { waiting, review }
}

/** Order of the inbox. Unfrozen: the queue order. Frozen (pointer over it): cards keep their place, gone ones drop out, new ones go last. */
export function inboxOrder(prev: string[], next: string[], frozen: boolean): string[] {
  if (!frozen) return next
  const now = new Set(next), had = new Set(prev)
  return [...prev.filter((k) => now.has(k)), ...next.filter((k) => !had.has(k))]
}

// ---- review block ----
export interface ReviewView { changed: Review['files']; commits: Review['commits']; uncommitted: Review['files']; canCommit: boolean; canMr: boolean }
/** What the review offers. Commit only when something is uncommitted; Open MR only when commits exist. */
export function reviewView(r: Review): ReviewView {
  const commits = r.commits ?? [], uncommitted = r.uncommitted ?? []
  return { changed: r.files ?? [], commits, uncommitted, canCommit: uncommitted.length > 0, canMr: commits.length > 0 }
}

// ---- ghosts (other Claude sessions on this computer) ----
export const MAX_GHOSTS_DRAWN = 6
export function splitGhosts(sessions: Session[]): { real: Session[]; ghosts: Session[] } {
  return { real: sessions.filter((s) => !s.ghost), ghosts: sessions.filter((s) => s.ghost) }
}
/** The sessions the room scene draws: all real ones, at most `cap` ghosts; `hidden` is how many ghosts were left out. */
export function drawnSessions(sessions: Session[], cap = MAX_GHOSTS_DRAWN): { sessions: Session[]; hidden: number } {
  const { real, ghosts } = splitGhosts(sessions)
  return { sessions: [...real, ...ghosts.slice(0, cap)], hidden: Math.max(0, ghosts.length - cap) }
}
export const ghostChipText = (n: number): string => `${n} other Claude ${n === 1 ? 'session' : 'sessions'} on this computer`

// ---- "Now" without tool names ----
const TOOL_VERBS: [string, string][] = [
  ['AskUserQuestion', 'Asking you a question'], ['Bash', 'Running a command'],
  ['Edit|Write|MultiEdit|NotebookEdit', 'Editing files'], ['Read|Grep|Glob', 'Reading files'], ['Agent|Task', 'Working with helpers'],
]
/** A "Now" line that is just a tool name (optionally "Using Bash…") becomes what the tool does. Other text is left alone. */
export function nowText(text: string): string {
  for (const [tools, verb] of TOOL_VERBS) if (new RegExp(`^(?:(?:Using|Running|Calling)\\s+)?(?:${tools})(?:\\.\\.\\.|…)?$`).test(text.trim())) return verb
  return text
}

// ---- permission mode ----
export type ModeChoice = 'claude' | PermissionMode
export const MODE_NAMES: Record<string, string> = {
  default: 'ask before every action', acceptEdits: 'auto-accept edits', plan: 'plan only', auto: 'auto', bypassPermissions: 'no permission checks',
}
export const MODE_HELP: Record<ModeChoice, string> = {
  claude: 'Uses whatever your own Claude Code is set to.',
  default: 'Claude asks you in the inbox before each edit or command.',
  acceptEdits: 'File edits go through without asking; commands still ask.',
  plan: 'Claude only plans and shows you the plan; it changes nothing.',
  auto: 'Claude decides what is safe and asks only when it is unsure.',
  bypassPermissions: 'Nothing is checked. Only for throwaway folders.',
}
export function modeOptions(claudeDefault: string | null): { value: ModeChoice; label: string }[] {
  return [
    { value: 'claude', label: `Your Claude default (${claudeDefault ? MODE_NAMES[claudeDefault] ?? claudeDefault : 'not set'})` },
    { value: 'default', label: 'Ask before every action' },
    { value: 'acceptEdits', label: 'Auto-accept edits' },
    { value: 'plan', label: 'Plan only' },
    { value: 'auto', label: 'Auto' },
  ]
}
/** The request field: nothing at all for "Your Claude default". */
export const modeField = (c: ModeChoice): { permissionMode?: PermissionMode } => (c === 'claude' ? {} : { permissionMode: c })
/** Permission modes belong to Claude, including recovery rows that explicitly name it. */
export const resumePermissionMode = (agent: AgentId | undefined, c: ModeChoice): PermissionMode | undefined =>
  agent && agent !== 'claude' ? undefined : modeField(c).permissionMode

// ---- touch ----
export const isTouch = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

/** Caps rendered diff lines; `hidden` is how many were left out. */
export function capDiff(diff: string, max = 400, all = false): { lines: string[]; hidden: number } {
  const lines = diff.split('\n')
  if (all || lines.length <= max) return { lines, hidden: 0 }
  return { lines: lines.slice(0, max), hidden: lines.length - max }
}
// ---- Changes view ----
export const isViewed = (s: Session, f: ChangedFile): boolean => s.viewed?.[f.path] === f.sig

/** "7 files +212 −40, 3 not viewed" in numbers; null when the session changed nothing (or is not in git). */
export function changeSummary(s: Session): { files: number; added: number; deleted: number; unseen: number } | null {
  const fs = s.changes?.files
  if (!fs?.length) return null
  return {
    files: fs.length + (s.changes!.more ?? 0),
    added: fs.reduce((n, f) => n + f.added, 0), deleted: fs.reduce((n, f) => n + f.deleted, 0),
    unseen: fs.filter((f) => !isViewed(s, f)).length,
  }
}

/** Files this session changed that another session in the same repo, in another folder, also changed: path -> their names. */
export function sharedFiles(s: Session, all: Record<string, Session>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const mine = new Set(s.changes?.files.map((f) => f.path))
  if (!mine.size) return out
  for (const o of Object.values(all)) {
    if (o.id === s.id || o.repo !== s.repo || o.cwd === s.cwd) continue
    for (const f of o.changes?.files ?? []) if (mine.has(f.path)) out.set(f.path, [...(out.get(f.path) ?? []), nameOf(o)])
  }
  return out
}

/** One line of a unified diff with its old and new line numbers; hunk = an "@@" header, note = "Binary files differ" and the like. */
export type DiffLine = { kind: 'ctx' | 'add' | 'del' | 'hunk' | 'note'; text: string; old: number | null; new: number | null }

/** Parse one file's `git diff` into numbered lines, dropping the "diff --git / index / --- / +++" header. */
export function diffLines(diff: string): DiffLine[] {
  const out: DiffLine[] = []
  let o = 0, n = 0, inHunk = false
  for (const l of diff.split('\n')) {
    const h = l.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/)
    if (h) { o = +h[1]; n = +h[2]; inHunk = true; out.push({ kind: 'hunk', text: h[3].trim(), old: null, new: null }); continue }
    if (!inHunk) { if (/^Binary files|^… diff truncated/.test(l)) out.push({ kind: 'note', text: l, old: null, new: null }); continue }
    if (l.startsWith('+')) out.push({ kind: 'add', text: l.slice(1), old: null, new: n++ })
    else if (l.startsWith('-')) out.push({ kind: 'del', text: l.slice(1), old: o++, new: null })
    else if (l.startsWith(' ')) out.push({ kind: 'ctx', text: l.slice(1), old: o++, new: n++ })
    else if (l.startsWith('\\')) continue // "\ No newline at end of file"
    else if (l) out.push({ kind: 'note', text: l, old: null, new: null })
  }
  return out
}

/** Side by side: a run of removed lines sits beside the run of added lines that follows it. */
export type SplitRow = { hunk: string } | { note: string } | { left: DiffLine | null; right: DiffLine | null }
export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  for (let i = 0; i < lines.length;) {
    const l = lines[i]
    if (l.kind === 'hunk') { rows.push({ hunk: l.text }); i++; continue }
    if (l.kind === 'note') { rows.push({ note: l.text }); i++; continue }
    if (l.kind === 'ctx') { rows.push({ left: l, right: l }); i++; continue }
    const dels: DiffLine[] = [], adds: DiffLine[] = []
    while (lines[i]?.kind === 'del') dels.push(lines[i++])
    while (lines[i]?.kind === 'add') adds.push(lines[i++])
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push({ left: dels[k] ?? null, right: adds[k] ?? null })
  }
  return rows
}

export const diffClass = (l: string): string => (l.startsWith('@@') ? 'h' : l[0] === '+' ? 'a' : l[0] === '-' ? 'd' : '')

/** 0 none, 1 getting heavy (>=50), 2 nearly full (>=80). */
export const ctxLevel = (pct: number): 0 | 1 | 2 => (pct >= 80 ? 2 : pct >= 50 ? 1 : 0)

/** "Chrome on Android" from a user-agent string; good enough to tell your own devices apart. */
export function deviceText(agent: string): string {
  const os = /iPhone|iPad/.test(agent) ? (agent.includes('iPad') ? 'iPad' : 'iPhone') : /Android/.test(agent) ? 'Android' : /Mac OS X/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : null
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : null
  if (!os && !browser) return agent ? agent.slice(0, 40) : 'Unknown device'
  return [browser, os].filter(Boolean).join(' on ')
}
export const baseName = (p: string): string => p.replace(/\/+$/, '').split('/').pop() || p

/** Permission/question cards the GUI can answer. `live:false` means only the terminal can (no GUI was connected, or the hold timed out). */
export const cardLive = (c: Card): boolean => !((c.kind === 'permission' || c.kind === 'question') && c.live === false)

/** Server errors are `{error}`; some routes use `{message}`. */
export function errorText(status: number, body: unknown): string {
  const b = (body ?? {}) as { error?: unknown; message?: unknown }
  const t = typeof b.error === 'string' ? b.error : typeof b.message === 'string' ? b.message : ''
  return t || `Request failed (${status}).`
}

/** What a session needs when catch-up has no answer, by state. */
export function needsFallback(state: SessionState): string {
  switch (state) {
    case 'done': return 'Your review'
    case 'idle': return 'A new task'
    case 'working': return 'Nothing right now. It is working.'
    case 'waiting': return 'Your answer (see the inbox)'
    case 'error': return 'A look at the error'
    default: return 'Nothing yet. It is starting.'
  }
}

export interface CatchupView {
  mode: 'running' | 'filled' | 'empty'
  asked: string | null
  did: string | null
  needs: string | null
  /** Shown when `needs` is empty. */
  needsFallback: string
  /** The session needed you again after this was written. */
  stale: boolean
  /** "Written 3 min ago" when filled. */
  written: string | null
}
/** What the catch-up area shows. Catch-up is manual: without it only the task ("You asked") is known. */
const NOTHING = /^\W*(?:none|nothing|n\/a|nil|no)?\W*$/i
/** "", "none", "Nothing." and the like mean catch-up has no answer. */
export const meaningful = (t: string | null | undefined): string | null => (t && !NOTHING.test(t.trim()) ? t.trim() : null)
export function catchupView(s: Session, now: number): CatchupView {
  const c = s.catchup ?? null
  const asked = c?.asked ?? s.task ?? null
  const toLead = s.busy?.kind === 'lead'
  const fb = toLead ? 'Nothing from you. It asked its lead.' : needsFallback(s.state)
  if (s.catchupRunning) return { mode: 'running', asked, did: null, needs: null, needsFallback: fb, stale: false, written: null }
  if (!c) return { mode: 'empty', asked, did: null, needs: null, needsFallback: fb, stale: false, written: null }
  const min = s.catchupAt ? Math.max(0, Math.floor((now - s.catchupAt) / 60000)) : null
  const written = min === null ? null : min < 1 ? 'Written just now' : `Written ${min} min ago`
  const stale = !!s.catchupStale
  return { mode: 'filled', asked, did: c.did, needs: stale || toLead ? null : meaningful(c.needs), needsFallback: fb, stale, written }
}

/** Swatches offered when colouring a world. */
export const PALETTE = ['#47b4a7', '#e07aa8', '#9c88df', '#f2b84b', '#6aaef0', '#72cf98', '#ee705f', '#f08a5d']

/** First palette colour no world uses yet (cycling when all are taken). */
export function nextColor(worlds: World[]): string {
  const used = new Set(worlds.map((w) => w.color.toLowerCase()))
  return PALETTE.find((c) => !used.has(c)) ?? PALETTE[worlds.length % PALETTE.length]
}

/** New id order after moving `id` one step up (-1) or down (+1); unchanged at the ends. */
export function moveId(ids: string[], id: string, dir: -1 | 1): string[] {
  const i = ids.indexOf(id), j = i + dir
  if (i < 0 || j < 0 || j >= ids.length) return ids
  const out = [...ids]; [out[i], out[j]] = [out[j], out[i]]
  return out
}

/** Repos list with `repo` added once. */
export const withRepo = (repos: string[], repo: string): string[] => (repos.includes(repo) ? repos : [...repos, repo])

// ---- permission wording ----
export function permissionAsk(c: Extract<Card, { kind: 'permission' }>): string {
  if (c.ambiguous) return 'Review pending permissions in Codex’s terminal.'
  switch (c.target?.type) {
    case 'command': return 'Run this command?'
    case 'file': return 'Edit this file?'
    case 'url': return 'Open this address?'
    case 'other': return `Allow ${c.tool}?`
    default: return c.command ? 'Run this command?' : `Allow ${c.tool}?`
  }
}
export function permissionWho(c: Extract<Card, { kind: 'permission' }>): string {
  if (c.ambiguous) return 'needs permission in its terminal'
  switch (c.target?.type) {
    case 'file': return 'wants to edit a file'
    case 'url': return 'wants to open an address'
    case 'other': return `wants to use ${c.tool}`
    default: return 'wants to run a command'
  }
}
/** The line shown under the question: the target's value, else the command, else the raw input. */
export function permissionDetail(c: Extract<Card, { kind: 'permission' }>): string {
  if (c.ambiguous) return 'More than one request may be pending.'
  if (c.target?.value) return c.target.value
  if (c.command) return c.command
  try { return JSON.stringify(c.input, null, 2) ?? '' } catch { return String(c.input) }
}

// ---- New session: which world to start in ----
export type WorldChoice = { kind: 'world'; id: string } | { kind: 'pick' } | { kind: 'none' }
/** Explicit world, else the filtered world (what the user is looking at), else the selected session's, else the only world, else ask. */
export function defaultWorld(worlds: World[], opts: { explicit?: string; selectedWorldId?: string | null; filter: string }): WorldChoice {
  const has = (id?: string | null) => (id && worlds.some((w) => w.id === id) ? id : null)
  const id = has(opts.explicit) ?? has(opts.filter) ?? has(opts.selectedWorldId)
  if (id) return { kind: 'world', id }
  if (worlds.length === 1) return { kind: 'world', id: worlds[0].id }
  return worlds.length ? { kind: 'pick' } : { kind: 'none' }
}

// ---- worlds panel ----
export function deleteWorldText(name: string, n: number): string {
  if (!n) return `Delete ${name}? It has no sessions. Nothing is stopped.`
  return `Delete ${name}? Its ${n} ${n === 1 ? 'session moves' : 'sessions move'} to Unsorted and ${n === 1 ? 'keeps' : 'keep'} running. Nothing is stopped.`
}

// ---- unmanaged sessions (drawn as ghosts) ----
export const ghostId = (pid: number): string => `ghost:${pid}`
export function ghostSession(u: Unmanaged): Session {
  const repo = u.repo ?? u.cwd
  return {
    id: ghostId(u.pid), worldId: u.worldId, repo, repoName: baseName(repo), cwd: u.cwd, branch: null, worktree: false,
    tmux: null, state: 'idle', waitingSince: null, task: u.lastPrompt ?? null, now: 'Running in a plain terminal', log: [], helpers: [], card: null,
    startedAt: u.since, updatedAt: u.since, ghost: u,
  }
}

// ---- recent sessions ----
export function filterHistory(list: HistorySession[], q: string): HistorySession[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return list
  return list.filter((h) => {
    const hay = [h.repo ?? '', h.cwd ?? '', h.lastPrompt ?? '', h.sessionId].join(' ').toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}
/** The world a dragged session lands in, or null when the drop changes nothing (no room, or its own room). */
export function dropTarget(s: Session | undefined, over: string | null, worlds: World[]): World | null {
  const w = over ? worlds.find((x) => x.id === over) : undefined
  return s && w && w.id !== s.worldId ? w : null
}

export interface FolderGroup { cwd: string; label: string; items: HistorySession[] }
/**
 * Sessions by the folder they ran in, newest folder first (the list comes newest first). The label is the path from
 * the repo's parent, so a worktree reads "oreem/worktrees/aw-x" or "oreem-worktrees/feat".
 */
export function groupByFolder(list: HistorySession[]): FolderGroup[] {
  const groups = new Map<string, FolderGroup>()
  for (const h of list) {
    const cwd = h.cwd ?? ''
    let g = groups.get(cwd)
    if (!g) {
      const parent = h.repo ? h.repo.replace(/\/[^/]+$/, '') : ''
      const label = !cwd ? 'Unknown folder' : parent && cwd.startsWith(parent + '/') ? cwd.slice(parent.length + 1) : baseName(cwd)
      groups.set(cwd, (g = { cwd, label, items: [] }))
    }
    g.items.push(h)
  }
  return [...groups.values()]
}
/** How long something has taken: "38 min", "11 h 50 min", "2 d 3 h". */
export function durationText(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60000))
  if (min < 1) return 'under 1 min'
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  return h < 24 ? `${h} h${min % 60 ? ` ${min % 60} min` : ''}` : `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''}`
}
export function ageText(ms: number, now: number): string {
  const min = Math.max(0, Math.floor((now - ms) / 60000))
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.floor(min / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.floor(h / 24)} days ago`
}

export type ResumeResult = { kind: 'ok'; tmuxSession: string | null } | { kind: 'running'; pid: number | null } | { kind: 'error'; message: string }
/** Reads the answer of POST /api/sessions/resume. 409 means the session is still open somewhere else. */
export function resumeOutcome(status: number, body: unknown): ResumeResult {
  const b = (body ?? {}) as { tmuxSession?: unknown; pid?: unknown; stopFailed?: unknown }
  if (status >= 200 && status < 300) return { kind: 'ok', tmuxSession: typeof b.tmuxSession === 'string' ? b.tmuxSession : null }
  if (status === 409 && b.stopFailed !== true) return { kind: 'running', pid: typeof b.pid === 'number' ? b.pid : null }
  return { kind: 'error', message: errorText(status, body) }
}

/** The agents "Continue in" can hand a session to: installed, and not the one the session already runs. */
export const otherAgents = <T extends { id: string; installed: boolean }>(agents: T[] | null, current: string): T[] =>
  (agents ?? []).filter((a) => a.installed && a.id !== current)

/** Whether a server address is plain http to a host outside your own network (where anyone on the way can read it). */
export function openHttp(address: string): boolean {
  let u: URL
  try { u = new URL(address.trim()) } catch { return false }
  if (u.protocol !== 'http:') return false
  const h = u.hostname.replace(/^\[|\]$/g, '')
  return !(h === 'localhost' || h.endsWith('.local') || h === '::1' || /^(127|10)\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h))
}

/** The one line a card asks of you: what it wants to run, its question, or what it said when it stopped. */
export function cardAsk(c: Card): string {
  if (c.kind === 'permission') return permissionAsk(c)
  if (c.kind === 'question') return c.questions.length === 1 ? c.questions[0].question : `${c.questions.length} questions`
  if (c.kind === 'done') return c.summary ?? 'Finished'
  return c.summary
}

/** A row's preview of its card: what a permission would actually run or touch, so `npm test` and `rm -rf` differ at a glance. */
export function chatPreview(c: Card): string {
  if (c.kind !== 'permission') return cardAsk(c)
  const verb = ({ command: 'Run', file: 'Edit', url: 'Open' } as Record<string, string>)[c.target?.type ?? (c.command ? 'command' : '')] ?? `Allow ${c.tool}`
  return `${verb}: ${permissionDetail(c).split('\n')[0]}`
}
/** One card's identity: a new request from the same session is a new card. */
export const cardKey = (s: Session): string => s.id + ':' + (s.card?.kind === 'permission' || s.card?.kind === 'question' ? s.card.requestId : s.card?.kind ?? '')

export interface ChatRow { s: Session; preview: string; at: number; needs: boolean }
/** The chats list: sessions needing you first (inbox order), then the rest, latest activity first. */
export function chatRows(sessions: Session[]): ChatRow[] {
  const needs = queue(sessions), need = new Set(needs)
  const rest = sessions.filter((s) => !need.has(s)).sort((a, b) => b.updatedAt - a.updatedAt)
  return [...needs, ...rest].map((s) => ({
    s, needs: need.has(s), at: s.waitingSince ?? s.updatedAt,
    preview: plainUploads((s.card ? (s.busy?.kind === 'lead' ? 'To its lead: ' : '') + chatPreview(s.card) : '') || s.now || s.lastPrompt || s.task || ''),
  }))
}
/** The agents whose native transcript format the chat view understands. */
export const hasChat = (s: Pick<Session, 'agent' | 'ghost'>): boolean => ['claude', 'codex'].includes(s.agent ?? 'claude') && !s.ghost

export interface Upload { url: string; name: string; kind: 'image' | 'video' }
const IMAGE = /^(png|jpe?g|gif|webp|avif|heic|heif)$/, VIDEO = /^(mp4|m4v|mov|webm|3gp)$/
const UPLOAD = /(^|\s)\/\S*\/uploads\/(\d{13}-[0-9a-f]{8}\.([a-z0-9]{1,8}))(?=\s|$)/g
const uploadKind = (ext: string): Upload['kind'] | null => (IMAGE.test(ext) ? 'image' : VIDEO.test(ext) ? 'video' : null)
/** The message an agent gets: its text, then each attached file's path. A path never comes first, where "/" would make it a command. */
export function withFiles(text: string, paths: string[]): string {
  if (!paths.length) return text
  // A command takes its arguments on its own line. One line for all files: Claude marks text of several lines as a paste.
  return `${text || 'Attached:'}${/^[/$]\S/.test(text) ? ' ' : '\n'}${paths.join(' ')}`
}
/** The reverse, for showing a message: photos and videos you attached, taken out of its text. */
export function splitUploads(message: string): { text: string; files: Upload[] } {
  const files: Upload[] = []
  const text = message.replace(UPLOAD, (all, gap: string, name: string, ext: string) => {
    const kind = uploadKind(ext)
    if (!kind) return all
    files.push({ kind, name, url: `/api/uploads/${name}` })
    return gap
  }).trim()
  return { text: files.length ? text.replace(/^Attached:$/, '') : text, files }
}
const plainUploads = (t: string): string => t.replace(UPLOAD, (all, gap: string, _n: string, ext: string) => { const k = uploadKind(ext); return k ? `${gap}[${k === 'image' ? 'photo' : 'video'}]` : all })

/** What is being typed after "/" at the start of a message, or null once it is not a command name any more. */
export const commandQuery = (text: string): string | null => text.match(/^\/(\S*)$/)?.[1].toLowerCase() ?? null
/** Commands for a query: names starting with it, then names holding it, then descriptions; each in the server's order. */
export function matchCommands(all: Command[], q: string): Command[] {
  if (!q) return all
  const rank = (c: Command) => { const n = c.name.slice(1).toLowerCase(); return n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : c.description.toLowerCase().includes(q) ? 3 : 4 }
  return all.map((c) => ({ c, r: rank(c) })).filter((x) => x.r < 4).sort((a, b) => a.r - b.r).map((x) => x.c)
}

export type ChatItem = { who: 'you' | 'claude'; text: string } | { who: 'steps'; lines: string[] }
/** Folds each run of tool steps into one item, so a chat reads as messages with "6 steps" between them. */
export function chatItems(turns: Turn[]): ChatItem[] {
  const out: ChatItem[] = []
  for (const t of turns) {
    const last = out[out.length - 1]
    if (t.who !== 'step') out.push({ who: t.who, text: t.text })
    else if (last?.who === 'steps') last.lines.push(t.text)
    else out.push({ who: 'steps', lines: [t.text] })
  }
  return out
}
/** "14:05" today, "Mon" this week, else "12 Oct". */
// Made once: toLocale*String with options builds a new formatter per call, the slowest thing in a long chat list.
const HM = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' }), WD = new Intl.DateTimeFormat([], { weekday: 'short' }), DM = new Intl.DateTimeFormat([], { day: 'numeric', month: 'short' })
export function chatTime(at: number, now: number): string {
  const d = new Date(at), n = new Date(now)
  if (d.toDateString() === n.toDateString()) return HM.format(d)
  return (now - at < 6 * 86400000 ? WD : DM).format(d)
}
/** The pill on a chat row: blocked on you, failed, or finished and waiting for a look. */
export function chatBadge(c: Card): { label: string; tone: 'wait' | 'err' | 'ok' } {
  if (c.kind === 'error') return { label: 'Problem', tone: 'err' }
  if (c.kind === 'done') return { label: 'To review', tone: 'ok' }
  return { label: 'Needs you', tone: 'wait' }
}
/** One short line of a text that can be a whole script. */
const brief = (s: string, max = 80): string => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max).trimEnd()}…` : t }
/** What you just did on a card, as a line for the chat ("You allowed: npm test"). */
export function actedLine(c: Card, did: 'allow' | 'deny' | 'ack' | { scope: string } | { answers: Record<string, string> }): string {
  if (did === 'ack') return c.kind === 'error' ? 'You dismissed the problem' : 'You marked it reviewed'
  const what = c.kind === 'permission' ? brief(permissionDetail(c)) : ''
  if (did === 'deny') return `You denied: ${what}`
  if (did === 'allow') return `You allowed once: ${what}`
  if ('answers' in did) return `You answered: ${brief(Object.values(did.answers).join(', '))}`
  return `You always allow (${did.scope}): ${what}`
}
/** While a permission or question is on the agent's screen, text typed to it lands in that dialog (and its Enter picks
 *  the highlighted option), so the message box waits. */
export const typingWaits = (c: Card | null): boolean => c?.kind === 'permission' || c?.kind === 'question'
/** The chat to go to next: the first one needing you that is not this one and not a card you skipped. */
export function nextChat(queue: Session[], currentId: string | null, skipped: Set<string>): Session | null {
  return queue.find((s) => s.id !== currentId && !skipped.has(cardKey(s))) ?? null
}

/**
 * Lead spawn rules (agent id -> allowed models, [] for any; key order is the preference order) with agent `id` set to
 * `models`, or turned off with null. Unset rules (everything allowed) are spelled out as every agent in `ids` first.
 * An agent turned on goes last.
 */
export function spawnWith(rules: Record<string, string[]> | null, ids: string[], id: string, models: string[] | null): Record<string, string[]> {
  const next = { ...(rules ?? Object.fromEntries(ids.map((a) => [a, []]))) }
  if (models === null) delete next[id]
  else next[id] = models
  return next
}

/**
 * The same rules with agent `id` swapped with its neighbour earlier (-1) or later (1) among the `shown` agents
 * (rules can name an agent that is not installed here, which no list shows).
 */
export function spawnMoved(rules: Record<string, string[]>, id: string, dir: -1 | 1, shown: string[]): Record<string, string[]> {
  const keys = Object.keys(rules), seen = keys.filter((k) => shown.includes(k))
  const other = seen[seen.indexOf(id) + dir]
  if (!seen.includes(id) || !other) return rules
  return Object.fromEntries(keys.map((k) => (k === id ? other : k === other ? id : k)).map((k) => [k, rules[k]]))
}

/** A message you sent that its conversation does not show yet. `after`: how that conversation ended when you sent it;
 *  `ahead`: how many sent before it, with the same words, were still to come. */
export type Waiting = { text: string; after: string[]; ahead: number; at: number }
const ENDING = 4
const turnKey = (t: Turn) => `${t.who}:${t.text}`
export const waitingFor = (text: string, turns: Turn[], waiting: Waiting[], now: number): Waiting =>
  ({ text, after: turns.slice(-ENDING).map(turnKey), ahead: waiting.filter((w) => w.text === text).length, at: now })
/** Drops what the conversation shows since, and what an idle agent never recorded (some terminal commands leave no trace).
 *  When the end it was sent after is no longer there, the conversation has moved on past it, or was cleared. */
export function stillWaiting(waiting: Waiting[], turns: Turn[], working: boolean, now: number): Waiting[] {
  const keys = turns.map(turnKey)
  return waiting.filter((w) => {
    const n = w.after.length
    let from = n < ENDING ? n : keys.length // a shorter ending is the whole conversation: it can only be at the start
    while (from >= n && !w.after.every((k, i) => keys[from - n + i] === k)) from--
    if (from < n) return false
    const said = turns.slice(from).filter((t) => t.who === 'you' && t.text.trim() === w.text).length
    return said <= w.ahead && (working || now - w.at < 120_000)
  })
}
