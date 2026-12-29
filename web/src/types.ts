// Server contract (see team ledger "Contracts"). Fields marked v2/v3 may be null/empty until later rounds.
export type SessionState = 'starting' | 'working' | 'waiting' | 'done' | 'error' | 'idle'
export type AgentId = 'claude' | 'codex' | 'qwen' | 'kimi' | 'gemini' | 'agy'

export interface World {
  id: string; name: string; color: string; repos: string[]
  /** Its sessions may start and end their own workers (aw_spawn / aw_stop), at most maxSpawned at once (server default 6). */
  leadSpawn?: boolean; maxSpawned?: number
  worktreeSetup?: Record<string, { enabled?: boolean; command?: string; timeoutSeconds?: number }>
}
export interface LogLine { t: number; text: string }
export interface Helper { id: string; task: string; state: 'working' | 'done'; startedAt: number }

export interface QuestionOption { label: string; description?: string }
export interface Question { question: string; header?: string; multiSelect: boolean; options: QuestionOption[] }

export interface ReviewFile { path: string; added: number; deleted: number }
export interface ReviewCommit { sha: string; subject: string }
/** files = changed since the session started (vs baseSha); commits = made since then; uncommitted = still in the working tree. */
export interface Review { dir?: string; branch?: string | null; elsewhere?: boolean; baseSha: string | null; files: ReviewFile[]; commits: ReviewCommit[]; uncommitted: ReviewFile[]; diff: string; tests: { command: string; ok: boolean; line: string } | null }

/** One file a session changed since it started (GET /api/sessions/:id/changes). `sig` moves when its content does. */
export interface ChangedFile { path: string; from?: string; status: 'A' | 'M' | 'D' | 'R'; added: number; deleted: number; uncommitted: boolean; untracked?: true; sig: string }
export interface Changes { dir: string; base: string; files: ChangedFile[]; more: number }

export interface PermissionTarget { type: 'command' | 'file' | 'url' | 'other'; value: string }

/** One entry of the chat's "/" menu. `terminal`: its answer or picker shows only in the terminal. */
export interface Command { name: string; description: string; from: 'project' | 'built-in' | 'yours' | 'plugin'; terminal?: boolean }

export type Card =
  | { kind: 'permission'; requestId: string; tool: string; command: string | null; target?: PermissionTarget; input: unknown; risky: string | null; everywhere?: string | null; seenCount: number; live?: boolean; ambiguous?: boolean }
  | { kind: 'question'; requestId: string; questions: Question[]; live?: boolean }
  | { kind: 'done'; summary: string | null; review?: Review | null }
  | { kind: 'asking'; summary: string }
  | { kind: 'error'; summary: string }

export interface Session {
  id: string
  worldId: string | null
  repo: string
  repoName: string
  /** The CLI the session runs; absent from servers older than agent support. */
  agent?: string
  /** Qwen's model provider and model, when one was picked in New session */
  via?: string | null
  cwd: string
  branch: string | null
  worktree: boolean
  tmux: { session: string; pane: string } | null
  /** The server runs this session itself (no tmux): the name of its terminal. */
  direct?: string | null
  /** Your name for it, shown instead of the repo name. */
  label?: string | null
  /** The session that started this one with aw_spawn (its lead). */
  parent?: string | null
  /** It has started a worker, now or before. */
  led?: boolean
  /** The lead you put this one under (display only; a worker has `parent` instead). */
  reportsTo?: string | null
  setup?: { state: 'running' | 'ready' | 'warning' | 'error'; message: string }
  state: SessionState
  /** Busy, but not needing you (state stays 'working'): compacting, or background work runs on after the turn. */
  busy?: { kind: 'compact' } | { kind: 'lead'; since: number } | { kind: 'background'; tasks: number; nextAt: number | null } | null
  waitingSince: number | null
  task: string | null
  now: string
  log: LogLine[]
  helpers: Helper[]
  card: Card | null
  catchup?: { asked: string; did: string | null; needs: string | null } | null
  catchupRunning?: boolean
  catchupAt?: number | null
  /** The session needed you again after the catch-up was written. */
  catchupStale?: boolean
  /** The latest thing you said to it (task is the first). */
  lastPrompt?: string | null
  context?: { used: number; limit: number; pct: number } | null
  /** Tokens over the whole conversation (Claude transcripts only). */
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number } | null
  conflicts?: { withId: string; reason: string }[]
  /** Files changed since it started; null outside git or before the first read. */
  changes?: Changes | null
  /** Files you ticked as viewed: path -> the file's sig then (stale once the file changes again). */
  viewed?: Record<string, string>
  startedAt: number
  updatedAt: number
  /** Since when it is in this state; absent from older servers. */
  stateAt?: number
  /** Set only on the drawn stand-in for a Claude running in a plain terminal (never sent by the server). */
  ghost?: Unmanaged
}

/** A Claude process running outside Agent Worlds. */
export interface Unmanaged { pid: number; cwd: string; repo: string | null; worldId: string | null; sessionId: string | null; inTmux: boolean; since: number; lastPrompt?: string | null; lastActivity?: number | null }

export interface HistorySession { sessionId: string; agent?: AgentId; cwd: string | null; repo: string | null; worldId: string | null; lastPrompt: string | null; lastActivity: number; running: boolean; managed: boolean; interrupted?: boolean }
export interface RecoverableSession { id: string; agent: AgentId; cwd: string; task: string | null; lastPrompt: string | null; updatedAt: number }

/** A voice capture (server/src/captures.ts CaptureView): a recording turned into items. Each goes on the to-do list, except one asked for as an issue. */
export type CaptureItemStatus = 'pending' | 'filing' | 'filed' | 'dropped' | 'check' | 'listed'
export interface CaptureItem { id: string; title: string; body: string; repo: string | null; status: CaptureItemStatus; action?: 'list' | 'start' | 'issue'; todoId?: string; issueUrl?: string; error?: string }
export interface Capture {
  id: string; createdAt: number; fromRepo?: string
  status: 'transcribing' | 'extracting' | 'ready' | 'failed'; attempts: number; error?: string
  language?: string; device?: string; hasTranscript: boolean
  items: CaptureItem[]
}

/** Your to-do list (server/src/updates.ts). `start`: the session started from it; its merge ticks the to-do (`doneBy`). */
export interface Todo {
  id: string; title: string; note: string; repo: string | null; createdAt: number; doneAt: number | null; doneBy?: string
  start?: { at: number; terminal: string; sessionId: string | null; branches: string[] }
}
/** A merged pull request; project is `host/group/name`. */
export interface Change { url: string; project: string; number: number; title: string; branch: string; mergedAt: number; pictures: { alt: string; url: string }[] }
/** A session's work that no merge tells about: the hours (since 1970) it worked in. */
export interface Work { id: string; repo: string; title: string; branches: string[]; hours: number[] }
/** POST /api/visit: the last time without a visit on any device (6 h or more), and whether you have looked at it. */
export interface Away { from: number; to: number; seen: boolean; work: Work[] }
/** GET /api/updates. errors: the sites that could not be asked. */
export interface Updates { changes: Change[]; errors: { host: string; error: string }[]; work: Work[] }

/** POST /api/updates/message: the picked items in plain words, by project. */
export type UpdateMessage = Record<'done' | 'doing' | 'next', { project: string; points: string[] }[]>

export type ServerMessage =
  | { type: 'snapshot'; worlds: World[]; sessions: Session[]; recoverable?: RecoverableSession[]; unmanaged?: Unmanaged[]; update?: boolean; tmux?: boolean; runs?: Run[]; captures?: Capture[]; todos?: Todo[] }
  | { type: 'todo'; todo: Todo }
  | { type: 'todo-removed'; id: string }
  | { type: 'capture'; capture: Capture }
  | { type: 'capture-removed'; id: string }
  | { type: 'run'; run: Run }
  | { type: 'update' }
  | { type: 'unmanaged'; unmanaged: Unmanaged[] }
  | { type: 'recoverable'; sessions: RecoverableSession[] }
  | { type: 'session'; session: Session }
  | { type: 'session-removed'; id: string }
  | { type: 'worlds'; worlds: World[] }
  | { type: 'toast'; text: string }

export type StepKind = 'plan' | 'review-plan' | 'build' | 'review-code'
export interface RunStep { kind: StepKind; agent: string; checkpoint: boolean; status: 'pending' | 'running' | 'handed'; pane?: string | null; direct?: string | null; sessionId: string | null; summary: string | null }
/** One task carried through steps, each a session on its own agent (POST /api/runs). waiting = a checkpoint, or a step that stopped without handing off. */
export interface Run { id: string; task: string; worldId: string; repo: string; dir: string | null; codexUnrestricted?: boolean; steps: RunStep[]; current: number; rounds?: number; earlier?: Pick<RunStep, 'pane' | 'direct' | 'sessionId'>[]; status: 'running' | 'waiting' | 'done' | 'stopped' | 'failed'; note: string | null; startedAt: number; /** Since when it waits for you or has failed. */ heldAt?: number }

export interface RoomGroup { world: World; sessions: Session[] }

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions'

export interface FsEntry { name: string; path: string; isRepo: boolean }
export interface FsListing { path: string; parent: string | null; entries: FsEntry[] }

/** GET /api/phone: addresses a phone could use, and whether phones are allowed on each. */
export type PhoneInfo = { port: number; addresses: { address: string; kind: 'tailscale' | 'lan'; iface: string; allowed: boolean }[]; passwordSet: boolean; cloudflared: boolean; canInstall?: boolean; firewall?: 'firewalld' | 'ufw' | null; lanReached?: boolean; tunnel: string | null
  /** The fixed link (Tailscale Funnel). name: this machine's Tailscale name; enableUrl: the page that allows Funnel on the tailnet. */
  funnel: { installed: boolean; name: string | null; url: string | null; enableUrl: string | null } }
/** GET /api/sessions/:id/history: the conversation from the transcript, oldest first. */
export type Turn = { who: 'you' | 'claude' | 'step'; text: string }
export type Route = 'this computer' | 'network' | 'fixed link' | 'public link'
/** A browser signed in now: where it last came from and how it signed in. */
export type Browser = { device: string; first: number; last: number; ip: string; route: Route; via: string; agent: string; legacy?: true }
/** An Android phone adb sees. state 'device' = ready; model = maker and model; control = tap and type allowed from the browser. */
export type Phone = { serial: string; state: string; transport: 'usb' | 'wifi' | 'emulator'; name: string; model: string | null; android: string | null; battery: number | null; control: boolean }
/** A job in this computer's shared queue. quietSince: it has done next to no work since then, long enough to look stuck. */
export type LocalJob = { id: string; lane: 'test' | 'batch' | 'owner'; state: 'running' | 'waiting'; command: string; folder: string | null; pane: string | null; since: number; quietSince: number | null }
/** A GitLab CI job running in a container here. limitMs: GitLab stops it after this long. */
export type CiJob = { id: string; project: string; ref: string; url: string | null; since: number; limitMs: number | null }
/** GET /api/jobs. queue null = no shared queue here; ci null = no container tool answered. */
export type JobsInfo = {
  at: number; load: number; cpus: number
  queue: { pausedSince: number | null; lanes: { lane: LocalJob['lane']; used: number; cap: number; waiting: number }[]; jobs: LocalJob[] } | null
  ci: CiJob[] | null
}
/** GET /api/devices: signed-in browsers (`you` = this one), every sign-in or failed try newest first, and phones. */
export type DevicesInfo = {
  browsers: Browser[]
  entries: { at: number; device: string | null; ip: string; route: Route; via: string; ok: boolean; agent: string; out?: true }[]
  you: string | null
  adb: boolean
  phones: Phone[]
  /** Whether a password is set: someone who knows it can sign in again after a sign-out. */
  password: boolean
}
