import { WorktreeCleanup } from './worktree-cleanup.ts';
import { Jobs } from './jobs.ts';
import type { ForgeLookup } from './forge.ts';
import { type SetupJob, type SetupStatus } from './worktree-setup.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual, createHash, randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { WebSocketServer, type WebSocket } from 'ws';
import { listCommands } from './commands.ts';
import { homeDir, MAX_SPAWNED, newToken, type Config } from './config.ts';
import { Store, workerLabel, type Session } from './store.ts';
import { AGENTS, MODEL_FLAG, defaultAgent, installed as onPath, isAgent, isModelId, parseSpawnAgents, type AgentId, type Provider, type SpawnAgents } from './agents.ts';
import { fromGemini, toGemini } from './gemini.ts';
import { agyHooksDir, asHelper, fromAgy, mentions, toAgy } from './agy.ts';
import { allProviders, readKeys, saveKey, saveServer, removeServer, serverUrl, KEY_RE, MODEL_RE } from './providers.ts';
import { Stats } from './rules.ts';
import { Placements } from './placements.ts';
import { Insights, type Summarise } from './insights.ts';
import { fileDiff as reviewFileDiff } from './review.ts';
import * as sys from './sys.ts';
import { Worlds, saveConfigKey } from './worlds.ts';
import { phoneAddresses, Pairing, detectFirewall, type Address } from './phone.ts';
import { Phones, Screen, findAdb, scrcpyServer, control, ACTION, KEY, type VideoEvent } from './android.ts';
import { Password, LoginLimiter, Tunnel, Funnel, type AccessEntry, AccessLog, findCloudflared, findTailscale, installCloudflared, cloudflaredAsset } from './remote.ts';
import { history, kimiHistory, kimiSessionDir, kimiState, kimiLastPrompt, codexHistory, codexSession, codexModels, findTranscript, inRepo, scanClaude, scanAgents, transcriptSummary, codexTurn, codexFullAccess, geminiLastPrompt, SESSION_ID_RE, type AgentProc, type AgentHomes } from './history.ts';
import { writeHandoff } from './handoff.ts';
import { readHead, readTail, conversation, codexConversation, restoreUploads, midTurn, lastReply } from './transcript.ts';
import { chmodSync, createReadStream, existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { watchCode, prepareRestart } from './update.ts';
import { containPtyErrors, Direct, type PtyLike } from './direct.ts';
import { Mailbox } from './mailbox.ts';
import { handleMcp, type Peer, type SpawnArgs } from './mcp.ts';
import { newRun, stepPrompt, excludeRunFiles, isStepKind, loadRuns, saveRuns, reviewVerdict, STEP_KINDS, RUN_FILES, MAX_ROUNDS, type Run, type StepKind } from './runs.ts';
import { Recovery, type RecoverableSession } from './recovery.ts';
import { Captures, transcribeWith, extractWith, audioExt, saveStream, MAX_AUDIO, type Transcribe, type Extract, type FileIssue } from './captures.ts';
import { fileIssue as ghGlabFileIssue } from './issues.ts';
import { composeWith, readItems, type Compose } from './update-message.ts';
import { Merges, Todos, Visits, WorkLog, type Run as UpdatesRun, type Seen } from './updates.ts';

/** How long a PermissionRequest is held for the GUI. Must stay below the hook `timeout` (3600 s) printed by `hooks --print`. */
export const HOLD_MS = 3540_000;
const MAX_BODY = 10 * 1024 * 1024;
/** A file attached to a chat: phone videos run to hundreds of MB. */
const MAX_UPLOAD = 500 * 1024 * 1024;
/** Attachments the chat shows. No SVG: it can carry scripts. */
const MEDIA: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.heic': 'image/heic', '.heif': 'image/heif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.3gp': 'video/3gpp',
};
const WEB_DIST = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../web/dist');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
};
/** Files a phone fetches without cookies when installing the app. Nothing sensitive. */
const PUBLIC_RE = /^\/(manifest\.webmanifest|icon-[\w-]+\.png|apple-touch-icon\.png)$/;

type Opts = {
  /** What runs on this machine (the Jobs page); tests stub it. */
  jobs?: Jobs;
  cleanupForge?: ForgeLookup;
  /** Wait before the first worktree cleanup; tests shorten it. */
  cleanupFirstMs?: number;
  holdMs?: number; deps?: Partial<ConstructorParameters<typeof Store>[1]>; webDist?: string; spawnPty?: typeof spawnTmuxPty;
  home?: string; summarise?: Summarise; procRoot?: string; homes?: AgentHomes; tmuxPrefix?: string; resolveRepo?: ConstructorParameters<typeof Worlds>[2]; createSession?: typeof sys.createSession;
  installed?: (bin: string) => boolean;
  phoneAddresses?: () => Address[]; stopProcess?: (pid: number) => Promise<boolean>;
  restartClaude?: typeof sys.restartClaude;
  /** How long aw_spawn waits for a started agent to come up and report its real id (default 30 s); tests shorten it. */
  spawnIdMs?: number;
  /** Closes a tmux pane (End session); tests stub it. */
  endPane?: typeof sys.endPane;
  /** Waits before each try at an ended session's worktree, while its agent quits; tests shorten them. */
  endedWaits?: number[];
  /** Lists live tmux panes (the sweep); tests stub it. */
  tmuxPanes?: typeof sys.tmuxPanes;
  /** Types into a tmux pane (the mail notice); tests stub it. */
  typeInto?: typeof sys.typeInto;
  /** Set by `agent-worlds start`: exits so the launcher starts the new code. Enables watching for code changes. */
  onRestart?: () => void; prepareRestart?: typeof prepareRestart;
  /** Path to cloudflared; null = not installed. Default: looked up on PATH and in ~/.local/bin. */
  cloudflared?: string | null;
  /** Path to tailscale, for the fixed link (Funnel); null = not installed. Default: looked up on PATH. */
  tailscale?: string | null;
  /** Path to adb, for the Devices page's phones; null = not installed. Default: PATH, $ANDROID_HOME, ~/Android/Sdk. */
  adb?: string | null;
  /** scrcpy's server file (tests give a fake); default: downloaded once into <home>/bin. */
  scrcpyServer?: string;
  /** Where to download cloudflared from (tests serve a fake one). */
  installCloudflared?: () => Promise<string>;
  detectFirewall?: () => Promise<'firewalld' | 'ufw' | null>;
  /** Voice capture: speech to text, text to items, an item to an issue; tests stub all three. */
  transcribe?: Transcribe; extract?: Extract; fileIssue?: FileIssue;
  /** Runs git, gh and glab for the Updates page; tests stub it. */
  updatesRun?: UpdatesRun;
  /** Writes the update message; tests stub it. */
  compose?: Compose;
};

/** This browser's id (aw_dev), only in the shape this server makes, so it is safe as a key. */
const DEVICE_ID = /^[\w-]{6,40}$/;
const deviceId = (req: IncomingMessage) => { const d = cookie(req, 'aw_dev'); return d && DEVICE_ID.test(d) ? d : null; };

function cookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) { try { return decodeURIComponent(v.join('=')); } catch { return null; } } // a bad %-escape is no cookie, not a crash
  }
  return null;
}

const same = (a: string | null | undefined, b: string) =>
  typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function send(res: ServerResponse, status: number, body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', 'cache-control': 'no-store' });
  res.end(text);
}

/** Streams a file, honouring one byte range: phones only play a video whose server does. */
async function sendMedia(req: IncomingMessage, res: ServerResponse, file: string, type: string) {
  const size = await stat(file).then((f) => f.size, () => null);
  if (size === null) return send(res, 404, { error: 'that file is no longer here' });
  const m = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  let start = 0, end = size - 1;
  if (m && (m[1] || m[2])) {
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
    if (start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
    res.setHeader('content-range', `bytes ${start}-${end}/${size}`);
  }
  res.writeHead(res.hasHeader('content-range') ? 206 : 200, { 'content-type': type, 'content-length': end - start + 1, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
  const body = createReadStream(file, { start, end }).on('error', () => res.destroy());
  res.on('close', () => body.destroy()); // skipped ahead or left: stop reading
  body.pipe(res);
}

const BAD_TOKEN_PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agent Worlds: link not valid</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:34em;margin:4em auto;padding:0 1em">
<h1>This link no longer works</h1>
<p>The link comes from an older install, or the access token has changed.</p>
<p>On the machine running the server, run <code>agent-worlds open</code> (or <code>agent-worlds url</code>) to get a fresh link.</p>
</body>`;

const BAD_PAIR_PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agent Worlds: code expired</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:34em;margin:4em auto;padding:0 1em">
<h1>This code has expired</h1>
<p>Each phone code works once and only for 5 minutes.</p>
<p>On your computer, open Agent Worlds, press <b>Connect a phone</b> and scan the new code.</p>
</body>`;

const page = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:26em;margin:4em auto;padding:0 1em;background:#14161b;color:#e6e8ec">${body}</body>`;
const loginPage = (msg = '') => page('Agent Worlds: log in', `<h1 style="font-size:24px">Agent Worlds</h1>
${msg ? `<p style="color:#f2b84b">${msg}</p>` : '<p>Enter the password you set in <b>Connect a phone</b> on your computer.</p>'}
<form method="post" action="/login"><input type="password" name="password" autocomplete="current-password" autofocus required aria-label="Password"
 style="font:inherit;width:100%;box-sizing:border-box;padding:10px;border-radius:6px;border:1px solid #444;background:#0d0f13;color:inherit">
<button style="font:inherit;margin-top:10px;width:100%;padding:10px;border:0;border-radius:6px;background:#f2b84b;color:#111;font-weight:600">Log in</button></form>`);

/** SIGTERM a Claude process and wait up to 5 s for it to exit. */
async function stopProcess(pid: number): Promise<boolean> {
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try { process.kill(pid, 'SIGTERM'); } catch { return !alive(); }
  for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
  return !alive();
}

function sendHtml(res: ServerResponse, status: number, html: string) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
}

/** Starts the line typed into a session that has mail; a prompt starting so is not one you typed. */
const MAIL_NOTICE = '[Agent Worlds]';
/** A lead gets this long to answer its worker's question before the question comes to you. */
const LEAD_ANSWERS = 10 * 60_000;
/** A turn that ended on a question still gets its mail, but only after this: until then you may be typing the answer. */
const ASK_GRACE = 2 * 60_000;
/** How long mail waits for a recipient that has not come back since a restart. */
const MAIL_WAITS = 24 * 3600_000;
/** How long session updates are gathered before going out, so a busy session sends one view, not one per tool call. */
const VIEW_COALESCE_MS = 100;

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { fail(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        // The login page posts a plain HTML form; everything else sends JSON.
        if (req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return ok(Object.fromEntries(new URLSearchParams(text)));
        const v = JSON.parse(text || '{}');
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('body must be a JSON object');
        ok(v);
      } catch (e) { fail(Object.assign(new Error((e as Error).message), { status: 400 })); }
    });
    req.on('error', fail);
  });
}

export function spawnTmuxPty(session: string, cols: number, rows: number) {
  // Loaded lazily so the rest of the server (and its tests) work without the native module.
  return import('node-pty').then((pty) => {
    ensureMacPtyHelper();
    const env = { ...process.env, TERM: 'xterm-256color' } as Record<string, string>;
    delete env.TMUX; delete env.TMUX_PANE;
    return containPtyErrors(pty.spawn('tmux', ['attach-session', '-t', '=' + session], { name: 'xterm-256color', cols, rows, env, cwd: process.env.HOME }));
  });
}

/** node-pty 1.1.0's npm tarball loses the executable bit on its macOS helper. */
function ensureMacPtyHelper() {
  if (process.platform !== 'darwin') return;
  const require = createRequire(import.meta.url);
  const packageRoot = dirname(dirname(require.resolve('node-pty')));
  const helpers = [
    join(packageRoot, 'build/Release/spawn-helper'),
    join(packageRoot, 'build/Debug/spawn-helper'),
    join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
  ];
  const helper = helpers.find(existsSync);
  if (!helper) return;
  const mode = statSync(helper).mode;
  if (!(mode & 0o111)) chmodSync(helper, mode | 0o111);
}

/** Node ends a request after 5 minutes; a long recording uploaded over a slow link (the tunnel) needs longer. */
const withUploadTimeout = <T extends { requestTimeout: number }>(srv: T): T => { srv.requestTimeout = 3600_000; return srv; };

export function startServer(cfg: Config, token: string, opts: Opts = {}) {
  const home = opts.home ?? homeDir();
  const uploads = join(home, 'uploads');
  // ponytail: kept in memory, so after a server restart older photos in a Codex chat read "[Image #1]"
  const sentUploads = new Map<string, string[]>();
  const hasBin = opts.installed ?? onPath;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const ptys = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const screens = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  // Heartbeat: a socket that misses a ping round is dropped, so half-open connections don't keep tmux clients around.
  const alive = new WeakSet<WebSocket>();
  const track = (ws: WebSocket) => { alive.add(ws); ws.on('pong', () => alive.add(ws)); };
  let insights: Insights | null = null;
  const mailbox = new Mailbox(Date.now, join(home, 'mailbox.json'));
  const spawnOrigins = new Placements(join(home, 'spawn-origins.json'));
  const launchPending = new Placements(join(home, 'launch-pending.json'));
  const resumableRemoval = new Set<string>();
  const recovery = new Recovery(join(home, 'recovery.json'));
  const codexHome = opts.homes?.codex ?? process.env.CODEX_HOME ?? join(homedir(), '.codex');
  const codexSessions = resolve(codexHome, 'sessions') + sep;
  const runsFile = join(home, 'runs.json');
  const isHeld = (r: Run) => r.status === 'waiting' || r.status === 'failed';
  const runs = new Map<string, Run>(loadRuns(runsFile).map((r) => [r.id, r]));
  // The server stopped between starting a step and its session being made: nothing will ever link it
  for (const r of runs.values()) {
    const st = r.steps[r.current];
    if (r.status === 'running' && st.status === 'running' && !st.pane && !st.direct && !st.sessionId) {
      st.status = 'pending'; r.status = 'waiting'; r.note = `Agent Worlds restarted while step ${r.current + 1} was starting: start it again, or stop the run.`;
    } else if (r.status === 'running' && st.status === 'handed') {
      r.status = 'waiting'; r.note = `Agent Worlds restarted while step ${r.current + 1} was handing off: go on to the next step, or stop the run.`;
    } else continue;
    r.heldAt = Date.now(); saveRuns(runsFile, runs, r.heldAt);
  }
  /**
   * Sessions that reached /mcp: only they have the mailbox tools (a plain `claude` reporting through global hooks has not).
   * Kept in <home>/mailboxed.json: a CLI connects to its MCP servers once, at start, so after a server restart
   * nothing would tell us again. Session ids survive the restart.
   */
  const mailboxedFile = join(opts.home ?? homeDir(), 'mailboxed.json');
  const mailboxed = new Set<string>((() => { try { const v = JSON.parse(readFileSync(mailboxedFile, 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; } })());
  const saveMailboxed = () => {
    try { writeFileSync(mailboxedFile + '.tmp', JSON.stringify([...mailboxed]), { mode: 0o600 }); renameSync(mailboxedFile + '.tmp', mailboxedFile); }
    catch (e) { console.error('[agent-worlds] cannot save mailboxed.json', (e as Error).message); }
  };
  /** Panes/ptys whose CLI reached /mcp before their first hook named the session (its MCP handshake races the hook). */
  const earlyMcp = new Set<string>();
  /** Successful Stop hooks wait here until their HTTP response has finished before their pane is closed. */
  const pendingCompletions = new Map<string, { session: Session; result: string | null }>();
  /** Successful workers retained until their result can be delivered to a stable lead and their pane closes. */
  const completedWorkers = new Map<string, { session: Session; result: string | null; sent?: boolean; adopted?: boolean }>();
  /**
   * The agy session a conversation it has not seen is a subagent of (agy runs each subagent as a conversation of its
   * own, in the same pane). Its invoke_subagent calls count the subagents still to start (agyPending: the hook runs
   * before they do), and the first conversation in that pane claims one. Failing that, a subagent is one a transcript
   * there names (agy writes that once it created it, though in its TUI only later). Anything else is a new conversation.
   * null: a subagent of a session that is gone, whose events are dropped rather than bring it back.
   */
  const agyChildren = new Map<string, { parent: string; log: unknown }>();
  const agyPending = new Map<string, number>();
  /** Conversation id → terminal being started for it; null only while createSession is in flight. */
  const resuming = new Map<string, string | null>();
  const agyParent = (id: string, log: unknown, pane: unknown, pty: unknown): string | null | undefined => {
    const known = agyChildren.get(id);
    if (known) return store.sessions.has(known.parent) ? known.parent : null;
    if (store.sessions.has(id) || (!pane && !pty)) return undefined;
    const here = [...store.sessions.values()].filter((s) => s.agent === 'agy' && ((pane && s.tmux?.pane === pane) || (pty && s.direct === pty)));
    const owed = here.find((s) => (agyPending.get(s.id) ?? 0) > 0);
    if (owed) agyPending.set(owed.id, agyPending.get(owed.id)! - 1);
    const logs = [...here.map((s) => ({ parent: s.id, log: s.logPath as unknown })), ...[...agyChildren.values()].filter((c) => here.some((s) => s.id === c.parent))];
    const parent = owed?.id ?? logs.find((c) => mentions(c.log, id))?.parent;
    if (parent) agyChildren.set(id, { parent, log });
    return parent;
  };
  /**
   * Keeps agyPending: a call adds the subagents it asked for. A failed call, the end of the turn (agy has started
   * them by then) or the next prompt clears what is owed, so a later conversation is never taken for one of them.
   */
  const agyCount = (b: Record<string, unknown>) => {
    const id = String(b.session_id), ev = b.hook_event_name;
    if (ev === 'UserPromptSubmit' || ev === 'Stop' || ev === 'StopFailure' || ev === 'Interrupt' || (ev === 'PostToolUseFailure' && b.tool_name === 'Task')) agyPending.delete(id);
    else if (ev === 'PreToolUse' && b.tool_name === 'Task') {
      const n = Number((b.tool_input as { subagents?: unknown }).subagents);
      agyPending.set(id, (agyPending.get(id) ?? 0) + (Number.isInteger(n) && n > 0 ? Math.min(n, 16) : 1));
    }
  };
  const markMailboxed = (id: string) => { if (!mailboxed.has(id)) { mailboxed.add(id); saveMailboxed(); } };
  /** Shutting down (a restart, an update): sessions leave the store but have not ended, so their mail, mailbox and run steps stay. */
  let closing = false;
  const broadcast = (msg: { type: string; id?: string; [k: string]: unknown }) => {
    if (msg.type === 'session' && msg.session && typeof msg.session === 'object') {
      const s = msg.session as Partial<RecoverableSession>;
      if (typeof s.id === 'string' && isAgent(s.agent) && typeof s.cwd === 'string') recovery.upsert({
        id: s.id, agent: s.agent, cwd: s.cwd, task: typeof s.task === 'string' ? s.task : null,
        lastPrompt: typeof s.lastPrompt === 'string' ? s.lastPrompt : null, updatedAt: Number(s.updatedAt) || Date.now(),
      });
      if (typeof s.id === 'string') resuming.delete(s.id);
      // Not while shutting down: every session is removed then, and nothing worked.
      if (!closing) { work.see(msg.session as Seen); todos.see(msg.session as Seen); }
    }
    if (msg.type === 'session-removed' && msg.id?.startsWith('starting:')) {
      const terminal = msg.id.slice('starting:'.length);
      for (const [id, restoring] of resuming) if (restoring === terminal) resuming.delete(id);
    }
    if (msg.type === 'session-removed' && msg.id && !closing) {
      insights?.forget(msg.id);
      if (!resumableRemoval.delete(msg.id)) {
        mailbox.forget(msg.id);
        if (mailboxed.delete(msg.id)) saveMailboxed();
        if (spawnOrigins.get(msg.id)) spawnOrigins.set(msg.id, null);
        if (launchPending.get(msg.id)) launchPending.set(msg.id, null);
      }
      runSessionGone(msg.id); agyPending.delete(msg.id);
    }
    // A busy session pushes on every tool call: send each session's latest view at most once per window.
    // Any other message flushes the waiting ones first, so the order the client sees is kept.
    const viewId = msg.type === 'session' ? (msg.session as { id?: unknown } | undefined)?.id : undefined;
    if (typeof viewId === 'string') {
      pendingViews.set(viewId, msg);
      pendingTimer ??= setTimeout(flushViews, VIEW_COALESCE_MS).unref();
      return;
    }
    flushViews();
    sendAll(JSON.stringify(msg));
  };
  const pendingViews = new Map<string, object>();
  let pendingTimer: NodeJS.Timeout | null = null;
  const sendAll = (text: string) => { for (const c of wss.clients) if (c.readyState === 1) c.send(text); };
  function flushViews() {
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
    for (const m of pendingViews.values()) sendAll(JSON.stringify(m));
    pendingViews.clear();
  }
  const parents = new Placements(join(home, 'parents.json'));
  const leads = new Placements(join(home, 'leads.json'));
  // Leads from before leads.json existed
  for (const id of new Set(Object.values(parents.data))) if (!leads.get(id)) leads.set(id, '1');
  const store = new Store(cfg, {
    repoInfo: sys.repoInfo, branchOf: sys.branchOf, tmuxSessionOf: sys.tmuxSessionOf,
    clientsConnected: () => wss.clients.size > 0,
    holdMs: opts.holdMs ?? HOLD_MS,
    stats: new Stats(join(home, 'stats.json')),
    placements: new Placements(join(home, 'placements.json')),
    labels: new Placements(join(home, 'labels.json')),
    parents, leads,
    reports: new Placements(join(home, 'reports.json')),
    onRenamed: (from, to) => {
      recovery.rename(from, to);
      mailbox.rename(from, to);
      const origin = spawnOrigins.get(from);
      if (origin) { spawnOrigins.set(to, origin); spawnOrigins.set(from, null); }
      const pending = launchPending.get(from);
      if (pending) { launchPending.set(to, pending); launchPending.set(from, null); }
      for (const r of runs.values()) if (r.parent === from) { r.parent = to; pushRun(r); }
    },
    onEnded: (id, reason) => {
      if (!closing) recovery.delete(id);
      if (store.sessions.has(id) && reason !== 'prompt_input_exit' && reason !== 'logout') resumableRemoval.add(id);
    },
    onEvent: (s, ev, p) => {
      insights?.onEvent(s, ev);
      if (['UserPromptSubmit', 'Stop', 'StopFailure', 'Interrupt'].includes(ev) && launchPending.get(s.id)) launchPending.set(s.id, null);
      // A prompt you typed (not our mail notice) lets its conversations with other sessions go on. This event's own
      // text, not lastPrompt: lastPrompt keeps the previous prompt when a CLI sends none. Kimi sends content blocks.
      const text = typeof p.prompt === 'string' ? p.prompt : Array.isArray(p.prompt) ? p.prompt.map((b: { text?: unknown }) => (typeof b?.text === 'string' ? b.text : '')).join('') : '';
      if (ev === 'UserPromptSubmit' && text.trim() && !text.startsWith(MAIL_NOTICE)) mailbox.prompted(s.id);
      for (const k of [s.tmux && `pane:${s.tmux.pane}`, s.direct && `pty:${s.direct}`]) if (k && earlyMcp.delete(k)) markMailboxed(s.id);
      runEvent(s, ev);
    },
    ...opts.deps,
    onCompleted: (s, result, source) => {
      opts.deps?.onCompleted?.(s, result, source);
      if (source === 'hook') pendingCompletions.set(s.id, { session: s, result });
      else {
        completedWorkers.set(s.id, { session: s, result });
        void retireCompletedWorker(s, result);
      }
    },
    // A long build or soak can outlast BUSY_TTL, and ending the worker would kill it: keep it, tell its lead.
    onTimedOut: (s, result) => {
      opts.deps?.onTimedOut?.(s, result);
      if (s.parent) { swept.set(s.id, 'done'); timeouts.set(s.id, result); }
    },
  }, broadcast);
  insights = new Insights(store, cfg.claudeBin, { summarise: opts.summarise, contextLimit: cfg.contextLimit });
  const allRepos = () => cfg.worlds.flatMap((w) => w.repos);
  const work = new WorkLog(join(home, 'work.json'));
  const visits = new Visits(join(home, 'visits.json'));
  const todos = new Todos(join(home, 'todos.json'), {
    repos: allRepos, onChange: (todo) => broadcast({ type: 'todo', todo }), onRemove: (id) => broadcast({ type: 'todo-removed', id }),
  });
  const merges = new Merges(allRepos, opts.updatesRun);
  const compose = opts.compose ?? composeWith(cfg.claudeBin);
  /** Ticks to-dos whose pull request was merged, whatever period anyone is looking at. Asks nothing while none is followed. */
  let tickedTo = 0;
  const tickTodos = async () => {
    const since = todos.since(), to = Date.now();
    if (since === null) return;
    // From the last full answer on, less an hour: a site may list a merge late.
    const from = Math.max(since, Math.min(tickedTo, to) - 3600_000);
    const [{ changes, errors }, { projects }] = await Promise.all([merges.between(from, to), merges.where()]);
    todos.tick(changes, projects);
    if (!errors.length) tickedTo = to;
  };
  const captures = new Captures(join(home, 'captures.json'), join(home, 'captures'), {
    transcribe: opts.transcribe ?? transcribeWith(cfg.sttPython ?? join(home, 'stt-venv', 'bin', 'python')),
    extract: opts.extract ?? extractWith(cfg.claudeBin),
    fileIssue: opts.fileIssue ?? ghGlabFileIssue,
    repos: allRepos, todos,
    onChange: (capture) => broadcast({ type: 'capture', capture }),
    onRemove: (id) => broadcast({ type: 'capture-removed', id }),
  });
  const jobs = opts.jobs ?? new Jobs({ procRoot: opts.procRoot });
  const cleanup = new WorktreeCleanup({ home, repos: allRepos, disposable: () => cfg.disposableFiles ?? [], procRoot: opts.procRoot, forge: opts.cleanupForge,
    liveDirs: () => [...store.sessions.values()].map((s) => s.cwd)
      .concat([...runs.values()].filter((r) => ['running', 'waiting'].includes(r.status)).flatMap((r) => r.dir ? [r.dir] : [])),
    resumableDirs: () => recovery.list().map((r) => r.cwd),
    onRemoved: (dir) => { recovery.dropFolder(dir); pushRecoverable(); },
  });
  const createSession = opts.createSession ?? sys.createSession;
  // Without tmux, sessions run in ptys this server owns; one ending removes its card.
  const direct = new Direct((name) => { for (const s of [...store.sessions.values()]) if (s.direct === name) store.remove(s); });
  const spawnDirect: sys.SpawnDirect = (...a) => direct.spawn(...a);
  /** Whether tmux is installed; the page explains what it adds when it is not. Installing it needs a restart. */
  let tmux = true;
  if (opts.onRestart) void sys.hasTmux().then((v) => { tmux = v; });
  // Claude runs identical hook commands once, but the same hook installed under two different
  // command strings (say a symlinked path globally plus our --settings file) would report every
  // event twice. A byte-identical payload within a few seconds gets the first one's reply instead.
  // Entries live while the first request is in flight and DEDUPE_MS after it settled.
  const recent = new Map<string, { at: number; reply: Promise<string> }>();
  const DEDUPE_MS = 500;
  const worlds = new Worlds(cfg, join(opts.home ?? homeDir(), 'config.json'), opts.resolveRepo);
  // Running agent processes (Linux /proc), refreshed every 10 s.
  let procs: AgentProc[] = [];
  let unmanaged: Record<string, unknown>[] = [];
  let recoveryReady = false;
  const recoverable = () => {
    if (!recoveryReady) return [];
    const live = new Set([...store.sessions.keys(), ...procs.map((p) => p.sessionId).filter((id): id is string => !!id)]);
    const terminals = new Set([...store.sessions.values()].map((s) => s.tmux?.session ?? s.direct).filter(Boolean));
    for (const [id, terminal] of resuming) if (!terminal || terminals.has(terminal)) live.add(id);
    return recovery.list().filter((s) => !live.has(s.id));
  };
  const pushRecoverable = () => broadcast({ type: 'recoverable', sessions: recoverable() });
  const repoCache = new Map<string, Promise<sys.RepoInfo>>();
  const repoOf = (cwd: string) => {
    if (!repoCache.has(cwd)) repoCache.set(cwd, (store.deps.repoInfo)(cwd));
    if (repoCache.size > 500) repoCache.delete(repoCache.keys().next().value!);
    return repoCache.get(cwd)!;
  };
  const isManaged = (p: AgentProc) => [...store.sessions.values()].some((s) => (p.pane && s.tmux?.pane === p.pane) || (p.direct && s.direct === p.direct) || s.id === p.sessionId);
  /** What a plain-terminal session is doing: its last prompt and when its transcript last changed. Re-read only on change. */
  const ghostInfo = new Map<string, { mtime: number; lastPrompt: string | null }>();
  async function ghostOf(sessionId: string | null): Promise<{ lastPrompt: string | null; lastActivity: number | null }> {
    const file = sessionId ? findTranscript(cfg.claudeProjectsDir, sessionId) : null;
    if (!file) return { lastPrompt: null, lastActivity: null };
    let mtime: number;
    try { mtime = Math.round((await stat(file)).mtimeMs); } catch { return { lastPrompt: null, lastActivity: null }; }
    let hit = ghostInfo.get(file);
    if (hit?.mtime !== mtime) {
      hit = { mtime, lastPrompt: (await transcriptSummary(file)).lastPrompt };
      ghostInfo.set(file, hit);
      if (ghostInfo.size > 200) ghostInfo.delete(ghostInfo.keys().next().value!);
    }
    return { lastPrompt: hit.lastPrompt, lastActivity: mtime };
  }
  /**
   * A session we started (its AGENT_WORLDS_HOME is ours, and it runs in a tmux pane or a pty of ours) but don't
   * know, because the server restarted and it sent no hook since (idle, or deep in one long tool call): take it
   * back instead of showing it as a plain-terminal ghost. Its transcript or log says what it was doing, as far as
   * the agent's files allow (Claude's transcripts say the most; Qwen's and agy's only name the session).
   */
  async function adopt(p: AgentProc) {
    const transcript = p.agent === 'claude' ? findTranscript(cfg.claudeProjectsDir, p.sessionId!) : null;
    const log = p.agent === 'claude' ? transcript : p.log;
    await store.handle({ hook_event_name: 'SessionStart', source: 'resume', session_id: p.sessionId, cwd: p.cwd, ...(log ? { transcript_path: log } : {}) }, p.pane, undefined, p.direct, p.agent);
    const s = store.sessions.get(p.sessionId!);
    if (!s) return;
    s.now = 'Picked up again after a server restart';
    let ended: string | null = null; // the reply that ended its last turn
    if (transcript) {
      const tail = await readTail(transcript, 65536).catch(() => []);
      if (midTurn(tail)) s.state = 'working';
      else ended = lastReply(tail);
      s.lastPrompt = (await transcriptSummary(transcript)).lastPrompt ?? s.lastPrompt;
    } else if (p.agent === 'codex' && p.log) {
      const t = await codexTurn(p.log);
      if (t.working) s.state = 'working';
      else ended = t.last ?? null;
      s.lastPrompt = t.lastPrompt ?? s.lastPrompt;
    } else if (p.agent === 'kimi' && p.log) {
      s.lastPrompt = (await kimiLastPrompt(p.log)) ?? s.lastPrompt;
    } else if (p.agent === 'gemini' && p.log) {
      s.lastPrompt = (await geminiLastPrompt(p.log)) ?? s.lastPrompt;
    } else if (p.agent === 'agy') {
      s.lastPrompt = p.prompt ?? s.lastPrompt;
    }
    // A worker whose task ended before the restart: done (retired by the next tick) or waiting on its question.
    if (s.parent && ended !== null && s.state !== 'working' && store.endTurn(s, ended)) completedWorkers.set(s.id, { session: s, result: ended, adopted: true });
    if (s.ask && log) await stat(log).then((f) => store.askedAt(s, f.mtimeMs), () => {}); // the log's last write is its question
    store.push(s);
  }
  // Setup runs in the terminal, independently of this server. Read its small status files after a restart too.
  async function refreshSetups() {
    const folder = join(home, 'worktree-setup');
    let names: string[];
    try { names = readdirSync(folder).filter((f) => f.endsWith('.json')); } catch { return; }
    if (!names.length) return;
    const panes = await (opts.tmuxPanes ?? sys.tmuxPanes)();
    for (const name of names) {
      try {
        const job = JSON.parse(readFileSync(join(folder, name), 'utf8')) as SetupJob;
        const status = JSON.parse(readFileSync(join(folder, name) + '.status', 'utf8')) as SetupStatus;
        const live = [...store.sessions.values()].find((s) => s.tmux?.session === job.name || s.direct === job.name);
        if (live && !live.id.startsWith('starting:')) {
          if (live.setup?.state !== status.state || live.setup?.message !== status.message) { live.setup = status; store.push(live); }
          continue;
        }
        const pane = [...(panes?.entries() ?? [])].find(([, sessions]) => sessions.has(job.name))?.[0] ?? null;
        if (!live && !pane) continue; // ended session: never recreate its card
        const id = live?.id ?? await store.addStarting({ tmuxSession: job.name, pane, dir: job.dir, task: job.task, agent: isAgent(job.agent) ? job.agent : 'claude', parent: job.parent });
        const card = store.sessions.get(id);
        if (!card || !id.startsWith('starting:')) continue;
        const message = status.state === 'ready' ? 'Worktree setup complete. Starting agent…' : status.message;
        if (card.now !== message || card.setup?.state !== status.state || card.state !== (status.state === 'error' ? 'error' : 'starting')) {
          card.setup = status;
          card.now = message;
          // An old runner's stopped terminal cannot be resumed by restarting the server.
          card.state = status.state === 'error' ? 'error' : 'starting';
          card.card = status.state === 'error' ? { kind: 'error', summary: message } : null;
          store.push(card);
        }
      } catch (e) { console.error('[agent-worlds] cannot read worktree setup status', name, (e as Error).message); }
    }
  }
  async function scanNow() {
    const home = opts.home ?? homeDir();
    procs = scanAgents(opts.procRoot ?? '/proc', cfg.claudeProjectsDir, { home, homes: opts.homes });
    for (const p of procs) if (p.managedHome === home && (p.pane || p.direct) && p.sessionId && !isManaged(p)) await adopt(p);
    await refreshSetups();
    const next = await Promise.all(procs.filter((p) => p.agent === 'claude' && !isManaged(p)).map(async (p) => {
      const info = await repoOf(p.cwd);
      return { pid: p.pid, cwd: p.cwd, repo: info.repo, worldId: store.worldFor(p.sessionId, info.repo, p.cwd), sessionId: p.sessionId, inTmux: !!p.pane, since: p.since, ...(await ghostOf(p.sessionId)) };
    }));
    if (JSON.stringify(next) !== JSON.stringify(unmanaged)) {
      unmanaged = next;
      broadcast({ type: 'unmanaged', unmanaged });
    }
    recoveryReady = true; pushRecoverable();
  }
  // One scan at a time: a second call (the 10 s timer, a test's own scan) waits for the run in flight
  // instead of racing its adoptions and reading half-created sessions.
  let scanning: Promise<void> | null = null, firstScan: Promise<void> | null = null;
  function scan(): Promise<void> {
    return (scanning ??= scanNow().finally(() => { scanning = null; }));
  }
  const worldsChanged = () => { broadcast({ type: 'worlds', worlds: cfg.worlds }); store.recomputeWorlds(); };
  const webDist = opts.webDist ?? WEB_DIST;
  const pairing = new Pairing();
  const password = new Password(join(opts.home ?? homeDir(), 'password.json'));
  const limiter = new LoginLimiter();
  const tunnel = new Tunnel();
  // Tests give a home of their own: they get Tailscale only when they pass one, never the real one by default.
  const funnel = new Funnel(() => (opts.tailscale !== undefined ? opts.tailscale : opts.home === undefined ? findTailscale() : null));
  // A newer version of the code on disk shows an "Update now" banner; the click restarts into it.
  let update = false, restarting = false;
  const stopWatch = opts.onRestart ? watchCode(() => { update = true; broadcast({ type: 'update' }); }) : null;
  /** Drops sessions whose tmux pane is gone (also run at once when a terminal's tmux attach ends). */
  // A pane gone while tmux still runs was closed (or its agent quit, which not every CLI reports): not interrupted.
  // No tmux server at all (a crash, a reboot) keeps the conversations to resume. So does a restore
  // that dies before its first hook (it failed to start): removing its card already released the original.
  const sweepNow = async () => {
    const before = [...store.sessions.values()]; // one added while tmux answers may not be listed yet
    const alive = await (opts.tmuxPanes ?? sys.tmuxPanes)();
    if (!alive) return;
    store.sweep(alive);
    if (alive.size && !closing) for (const s of before) if (!store.sessions.has(s.id)) forgetRecovery(s);
  };
  const waiting = () => [...store.sessions.values()].filter((s) => s.pending.length);
  const access = new AccessLog(join(opts.home ?? homeDir(), 'access.json'));
  const phones = new Phones(opts.home ?? homeDir(), () => (opts.adb !== undefined ? opts.adb : findAdb()));
  /** The open screen per phone: a new viewer takes it over (one encoder per phone). */
  const watching = new Map<string, WebSocket>();
  /** Every running screen, so shutdown can end the phones' servers and adb forwards. */
  const liveScreens = new Set<Screen>();
  /** Phones whose screen only works at scrcpy's own key frame interval, so the next open skips the failed try. */
  const ownInterval = new Set<string>();
  let installed: string | null = null;
  const cloudflared = () => installed ?? (opts.cloudflared !== undefined ? opts.cloudflared : findCloudflared());
  /**
   * Where a request came from. cloudflared and tailscaled connect from this machine, so only then, and only under
   * their own host name, is the caller's address they pass on (CF-Connecting-IP, X-Forwarded-For) trusted.
   */
  const client = (req: IncomingMessage) => {
    const sock = (req.socket.remoteAddress ?? '?').replace(/^::ffff:/, '');
    const local = sock === '127.0.0.1' || sock === '::1';
    const host = req.headers.host?.toLowerCase();
    const viaTunnel = local && !!tunnel.host() && host === tunnel.host();
    const viaFunnel = local && !!funnel.host && host === funnel.host;
    const fwd = viaTunnel ? req.headers['cf-connecting-ip'] : viaFunnel ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() : null;
    const ip = typeof fwd === 'string' && fwd ? fwd : sock;
    const route = viaFunnel ? 'fixed link' : viaTunnel ? 'public link' : local ? 'this computer' : 'network';
    return { ip, route: route as AccessEntry['route'], agent: String(req.headers['user-agent'] ?? '').slice(0, 300) };
  };
  /** Re-reads Tailscale's funnel; a changed host name changes which Host headers are accepted. */
  let funnelReadAt = 0;
  const refreshFunnel = async () => {
    if (closing) return;
    funnelReadAt = Date.now();
    try { await funnel.refresh(port()); } catch (e) { console.error('[agent-worlds] tailscale', (e as Error).message); }
    allowed = null;
  };
  /**
   * A *.ts.net host from tailscaled that isn't the known funnel host: the funnel may have come up after this server
   * (tailscaled still starting at boot, or turned on from the command line). Ask Tailscale again, at most every 5 s.
   */
  const lateFunnel = async (req: IncomingMessage) => {
    const sock = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    if (!(sock === '127.0.0.1' || sock === '::1') || !/\.ts\.net$/i.test(req.headers.host ?? '') || Date.now() - funnelReadAt < 5_000) return false;
    await refreshFunnel();
    return hostOk(req);
  };
  const logAccess = (req: IncomingMessage, via: string, ok: boolean, device: string | null = null) => access.add({ at: Date.now(), device, via, ok, ...client(req) });
  const addresses = opts.phoneAddresses ?? phoneAddresses;
  const port = () => (servers[0].address() as { port?: number } | null)?.port ?? cfg.port;
  /** Cookies that sign this browser in under its own secret (aw_token) and id (aw_dev), so it can be signed out alone. */
  const signInCookies = (req: IncomingMessage, via: string) => {
    const secure = (req.socket as { encrypted?: boolean }).encrypted || req.headers['x-forwarded-proto'] === 'https';
    const attrs = `Max-Age=31536000; HttpOnly; SameSite=Strict; Path=/${secure ? '; Secure' : ''}`;
    const device = deviceId(req) ?? randomBytes(9).toString('base64url');
    const { ip, route, agent } = client(req);
    const secret = access.signIn(device, { ip, route, agent, via });
    return { device, cookies: [`aw_token=${secret}; ${attrs}`, `aw_dev=${device}; ${attrs}`] };
  };
  const login = (req: IncomingMessage, res: ServerResponse, via: string) => {
    const { device, cookies } = signInCookies(req, via);
    logAccess(req, via, true, device);
    res.writeHead(302, { 'set-cookie': cookies, location: '/' });
    res.end();
  };
  /** Start or stop answering on a phone address, and remember it in config.json. 127.0.0.1 is never touched. */
  async function setListening(address: string, on: boolean): Promise<string | null> {
    const i = cfg.listen.indexOf(address);
    if (on === (i >= 0)) return null;
    if (on) {
      const srv = withUploadTimeout(createServer(onRequest)).on('upgrade', onUpgrade);
      try {
        await new Promise<void>((ok, fail) => { srv.once('error', fail); srv.listen(port(), address, () => ok()); });
      } catch (e) { return `cannot listen on ${address}: ${(e as Error).message}`; }
      servers.push(srv); cfg.listen.push(address);
    } else {
      const [srv] = servers.splice(i, 1); cfg.listen.splice(i, 1);
      srv.close(); srv.closeAllConnections();
    }
    allowed = null;
    return saveConfigKey(join(opts.home ?? homeDir(), 'config.json'), 'listen', cfg.listen);
  }
  // host:port names this server answers to. The port is read once listening (config may say 0 in tests).
  let allowed: Set<string> | null = null;
  const allowedHosts = () => {
    if (allowed) return allowed;
    const p = port();
    const hp = (h: string) => `${h.includes(':') ? `[${h}]` : h}:${p}`;
    const set = new Set([...cfg.listen.map(hp), `localhost:${p}`, `127.0.0.1:${p}`, `[::1]:${p}`, ...cfg.extraHosts, ...(tunnel.host() ? [tunnel.host()!] : []), ...(funnel.host ? [funnel.host] : [])].map((h) => h.toLowerCase()));
    if (servers[0].listening) allowed = set;
    return set;
  };
  /** DNS-rebinding guard: a page on evil.example resolving to 127.0.0.1 still sends Host: evil.example. */
  const hostOk = (req: IncomingMessage) => typeof req.headers.host === 'string' && allowedHosts().has(req.headers.host.toLowerCase());

  /**
   * The signed-in browser behind a request: its own secret, or (legacy) the shared token from before browsers had
   * their own, which still works until that browser is signed out. Agents and the CLI send x-aw-token instead.
   */
  const browser = (req: IncomingMessage): { device: string | null; legacy: boolean } | null => {
    const device = deviceId(req), t = cookie(req, 'aw_token');
    if (access.valid(device, t)) return { device, legacy: false };
    if (same(t, token) && access.legacyOk(device)) return { device, legacy: true };
    return null;
  };
  const authed = (req: IncomingMessage) => !!browser(req) || same(req.headers['x-aw-token'] as string, token);
  /** Tells the page why (the code), and cuts the socket after 1 s if it never answers: until then a socket still delivers messages. */
  const shut = (ws: WebSocket, code: number, why: string) => { ws.close(code, why); setTimeout(() => ws.terminate(), 1000).unref(); };
  /** Open sockets per browser, closed when it is signed out. */
  const browserSockets = new Map<string, Set<WebSocket>>();
  /** Open sockets let in by the shared key (a browser from before its own secret, or x-aw-token), closed when it changes. */
  const keySockets = new Set<WebSocket>();
  const ownSocket = (req: IncomingMessage, ws: WebSocket) => {
    const who = browser(req), dev = who?.device;
    if (!who || who.legacy) { keySockets.add(ws); ws.once('close', () => keySockets.delete(ws)); }
    if (!dev) return;
    const set = browserSockets.get(dev) ?? new Set();
    browserSockets.set(dev, set.add(ws));
    ws.once('close', () => { set.delete(ws); if (!set.size) browserSockets.delete(dev); });
    access.touch(dev, client(req));
  };
  const originOk = (req: IncomingMessage) => {
    const o = req.headers.origin;
    if (!o) return true;
    try { return allowedHosts().has(new URL(o).host.toLowerCase()); } catch { return false; }
  };

  async function serveStatic(req: IncomingMessage, res: ServerResponse, path: string) {
    try { await stat(join(webDist, 'index.html')); } catch {
      return send(res, 200, 'Agent Worlds server is running. The web UI is not built yet: run `npm install && npm run build` in web/.\n');
    }
    let file = normalize(join(webDist, decodeURIComponent(path)));
    if (file !== webDist && !file.startsWith(webDist + sep)) return send(res, 400, 'bad path');
    try { if (!(await stat(file)).isFile()) throw 0; } catch { file = join(webDist, 'index.html'); }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': file.endsWith('index.html') ? 'no-store' : 'max-age=3600' });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    const method = req.method ?? 'GET';

    if (!hostOk(req) && !(await lateFunnel(req))) return send(res, 421, { error: 'unknown host; add it to extraHosts in the config' });
    if (url.pathname === '/' && url.searchParams.has('token')) {
      if (!same(url.searchParams.get('token'), token)) {
        // A bookmarked link from before "Sign out all other browsers" still opens the browser that stayed signed in.
        if (browser(req)) { res.writeHead(302, { location: '/' }); return res.end(); }
        logAccess(req, 'link with token', false); return sendHtml(res, 401, BAD_TOKEN_PAGE);
      }
      return login(req, res, 'link with token');
    }
    if (method === 'GET' && url.pathname.startsWith('/pair/')) {
      if (pairing.redeem(url.pathname.slice('/pair/'.length))) return login(req, res, 'QR code');
      logAccess(req, 'QR code', false);
      return sendHtml(res, 401, BAD_PAIR_PAGE);
    }
    if (!originOk(req)) return send(res, 403, { error: 'origin not allowed' });
    if ((method === 'GET' || method === 'HEAD') && PUBLIC_RE.test(url.pathname)) {
      try { await stat(join(webDist, url.pathname)); } catch { return send(res, 404, 'not found\n'); }
      return serveStatic(req, res, url.pathname);
    }
    if (url.pathname === '/login' && password.isSet()) {
      if (method === 'GET') return sendHtml(res, 200, loginPage());
      if (method === 'POST') {
        const wait = limiter.locked();
        if (wait) return sendHtml(res, 429, loginPage(`Too many wrong passwords. Try again in ${Math.ceil(wait / 60_000)} minutes.`));
        const b = await readBody(req);
        if (typeof b.password === 'string' && password.check(b.password)) { limiter.ok(); return login(req, res, 'password'); }
        limiter.fail();
        logAccess(req, 'password', false);
        return sendHtml(res, 401, loginPage('Wrong password.'));
      }
    }
    if (!authed(req)) {
      if (url.pathname.startsWith('/api/')) return send(res, 401, { error: 'unauthorized' });
      if (password.isSet()) { res.writeHead(302, { location: '/login' }); return res.end(); }
      return send(res, 401, 'Unauthorized. Open the URL printed by `agent-worlds url`.\n');
    }
    const who = browser(req);
    // A browser still on the shared token gets its own secret the next time it loads the page.
    // Only on the page itself: its assets load in parallel, and each would mint a different secret.
    if (who?.legacy && method === 'GET' && url.pathname === '/') res.setHeader('set-cookie', signInCookies(req, access.devices().find((d) => d.device === who.device)?.via ?? 'an older sign-in').cookies);
    else if (who?.device) access.touch(who.device, client(req));

    if (method === 'POST' && url.pathname === '/api/hook') {
      const raw = await readBody(req);
      const pane = req.headers['x-aw-pane'];
      const pty = req.headers['x-aw-pty'];
      const agent = req.headers['x-aw-agent'];
      const agyDir = agyHooksDir(opts.home ?? homeDir());
      const event = req.headers['x-aw-event'];
      let body = agent === 'gemini' ? fromGemini(raw) : agent === 'agy' ? fromAgy(raw, event, agyDir, req.headers['x-aw-dir']) : raw;
      const agyCwd = body?.cwd;
      if (body && agent === 'agy') {
        const id = body.session_id;
        const parent = typeof id === 'string' && id ? agyParent(id, body.transcript_path, pane, pty) : undefined;
        if (parent === null) {
          // Nobody can answer for a session that is gone, and an empty reply would let a held tool run
          if (body.hook_event_name === 'PermissionRequest') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(toGemini('')); }
          body = null;
        }
        else if (parent) body = asHelper(body, parent);
      }
      if (!body) { res.writeHead(204); return res.end(); }
      const held = isAgent(agent) && AGENTS[agent].holds && body.hook_event_name === 'PermissionRequest';
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableFinished) ac.abort(); });
      const now = Date.now();
      for (const [k, v] of recent) if (v.at && now - v.at > DEDUPE_MS) recent.delete(k);
      // agy's payloads leave out a write's content: its step tells two calls apart, so one answer never covers another
      const step = agent === 'agy' ? String(raw.stepIdx) : '';
      const key = createHash('sha1').update(String(pane)).update('\0').update(String(pty)).update('\0').update(step).update('\0').update(JSON.stringify(body)).digest('hex');
      let reply = recent.get(key)?.reply;
      if (!reply) {
        if (agent === 'agy') agyCount(body); // once per event, not again for a repeat of it
        reply = store.handle(body, typeof pane === 'string' && sys.PANE_RE.test(pane) ? pane : null, ac.signal, typeof pty === 'string' && direct.has(pty) ? pty : null, isAgent(agent) ? agent : 'claude', req.headers['x-aw-prompt'] === '1');
        const entry = { at: 0, reply };
        recent.set(key, entry);
        reply.finally(() => { entry.at = Date.now(); }).catch(() => {});
      }
      let out: string;
      try { out = await reply; } catch (e) { return send(res, 400, { error: (e as Error).message }); }
      const completedId = body.hook_event_name === 'Stop' && typeof body.session_id === 'string' ? body.session_id : null;
      // Once the response is out, or the connection is gone (it never finishes then): retire a completed worker.
      const settle = () => {
        const completed = completedId && pendingCompletions.get(completedId);
        if (!completed) return;
        pendingCompletions.delete(completedId);
        completedWorkers.set(completedId, completed);
        void retireCompletedWorker(completed.session, completed.result);
      };
      if (res.destroyed) return settle();
      if (completedId) { res.once('finish', settle); res.once('close', settle); }
      // agy takes Gemini's reply to a held tool
      if (held) out = toGemini(out);
      else if (agent === 'agy') out = toAgy(event, agyCwd, agyDir);
      if (!out) { res.writeHead(204); return res.end(); }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(out);
    }
    // Sessions message each other through bin/aw-mcp, which forwards their MCP calls here with the pane they run in.
    if (url.pathname === '/mcp') {
      if (method !== 'POST') return send(res, 405, { error: 'POST only' });
      const body = await readBody(req);
      const pane = req.headers['x-aw-pane'], pty = req.headers['x-aw-pty'];
      const self = [...store.sessions.values()].find((s) => (typeof pane === 'string' && pane && s.tmux?.pane === pane) || (typeof pty === 'string' && pty && s.direct === pty));
      if (self) markMailboxed(self.id);
      else if (typeof pane === 'string' && sys.PANE_RE.test(pane)) earlyMcp.add(`pane:${pane}`);
      else if (typeof pty === 'string' && pty) earlyMcp.add(`pty:${pty}`);
      const out = await handleMcp(body, mcpContext(self?.id ?? null));
      if (out === null) { res.writeHead(202); return res.end(); }
      return send(res, 200, out);
    }
    if (method === 'GET' && url.pathname === '/api/agents') {
      return send(res, 200, { agents: Object.entries(AGENTS).map(([id, a]) => ({ id, name: a.name, installed: id === 'claude' || hasBin(a.bin), modes: a.modes, decides: a.decides, task: a.task, models: !!MODEL_FLAG[id as AgentId] })), default: defaultAgent(cfg.defaultAgent, (id) => id === 'claude' || hasBin(AGENTS[id].bin)), spawn: cfg.spawnAgents ?? null });
    }
    // Which agents and models leads may start with aw_spawn; null lets them use every agent, any model.
    if (method === 'POST' && url.pathname === '/api/agents/spawn') {
      const b = await readBody(req);
      let spawn;
      try { spawn = b.spawn === null ? undefined : parseSpawnAgents(b.spawn); } catch (e) { return send(res, 400, { error: (e as Error).message }); }
      // Built on rules another tab or phone has changed since: saving the whole list would undo that change
      if (b.base !== undefined && JSON.stringify(b.base) !== JSON.stringify(cfg.spawnAgents ?? null)) return send(res, 409, { error: 'These rules were changed in another window; showing the saved ones now. Make your change again.', spawn: cfg.spawnAgents ?? null });
      const err = saveConfigKey(join(opts.home ?? homeDir(), 'config.json'), 'spawnAgents', spawn);
      if (err) return send(res, 500, { error: err });
      cfg.spawnAgents = spawn;
      return send(res, 200, { spawn: spawn ?? null });
    }
    if (method === 'POST' && url.pathname === '/api/agents/default') {
      const b = await readBody(req);
      if (!isAgent(b.agent)) return send(res, 400, { error: `agent must be one of ${Object.keys(AGENTS).join(', ')}` });
      const err = saveConfigKey(join(opts.home ?? homeDir(), 'config.json'), 'defaultAgent', b.agent);
      if (err) return send(res, 500, { error: err });
      cfg.defaultAgent = b.agent;
      return send(res, 200, { default: defaultAgent(cfg.defaultAgent) });
    }
    // Model providers for Qwen sessions. A key goes in and never comes back out: clients only learn whether one is saved.
    if (method === 'GET' && url.pathname === '/api/providers') {
      const home = opts.home ?? homeDir(), keys = readKeys(home), all = allProviders(home);
      const def = cfg.defaultProvider && Object.hasOwn(all, cfg.defaultProvider) ? cfg.defaultProvider : null;
      return send(res, 200, { providers: Object.entries(all).map(([id, p]) => ({ id, name: p.name, model: p.model, keyUrl: p.keyUrl, hasKey: Object.hasOwn(keys, id), ...(p.custom ? { custom: true, baseUrl: p.baseUrl } : {}) })), default: def });
    }
    // The provider New session picks for Qwen; '' goes back to the user's own Qwen settings.
    if (method === 'POST' && url.pathname === '/api/providers/default') {
      const home = opts.home ?? homeDir(), b = await readBody(req);
      if (b.provider !== '' && (typeof b.provider !== 'string' || !Object.hasOwn(allProviders(home), b.provider))) return send(res, 400, { error: 'unknown provider' });
      const err = saveConfigKey(join(home, 'config.json'), 'defaultProvider', b.provider || undefined);
      if (err) return send(res, 500, { error: err });
      cfg.defaultProvider = (b.provider as string) || undefined;
      return send(res, 200, { default: cfg.defaultProvider ?? null });
    }
    // A server of the user's own that speaks the OpenAI API. With no model given, it is asked for its first one.
    if (method === 'POST' && url.pathname === '/api/providers') {
      const home = opts.home ?? homeDir(), b = await readBody(req);
      const name = typeof b.name === 'string' ? b.name.trim() : '', baseUrl = serverUrl(b.baseUrl);
      const key = typeof b.key === 'string' && b.key.trim() ? b.key.trim() : null;
      if (!name || name.length > 60) return send(res, 400, { error: 'name must be 1-60 characters' });
      if (!baseUrl) return send(res, 400, { error: 'address must be an http(s) URL like http://192.168.1.20:8080/v1' });
      if (key !== null && !KEY_RE.test(key)) return send(res, 400, { error: 'key must be 8-500 printable characters with no spaces' });
      if (b.model !== undefined && b.model !== '' && (typeof b.model !== 'string' || !MODEL_RE.test(b.model))) return send(res, 400, { error: 'model must be a model id like qwen3-coder' });
      let model = (b.model as string) || '';
      if (!model) {
        try {
          const r = await fetch(`${baseUrl}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(10_000) });
          const ids = ((await r.json()) as any)?.data?.map((m: any) => m?.id) ?? [];
          model = ids.find((id: unknown) => typeof id === 'string' && MODEL_RE.test(id)) ?? '';
        } catch { /* unreachable or not OpenAI-shaped: said below */ }
        if (!model) return send(res, 422, { error: `couldn't get a model list from ${baseUrl}/models; check the address, or type the model name` });
      }
      let id;
      try {
        id = saveServer(home, { name, baseUrl, model });
        // A server added again under its name is replaced whole, key included: an old key never follows it to a new address.
        if (id) saveKey(home, id, key);
      } catch (e) { return send(res, 500, { error: (e as Error).message }); }
      if (!id) return send(res, 400, { error: 'pick a different name (it needs a letter or digit, and can\'t be a built-in provider\'s)' });
      return send(res, 201, { provider: { id, name, model, hasKey: key !== null, custom: true, baseUrl } });
    }
    const provId = url.pathname.match(/^\/api\/providers\/([a-z0-9-]+)$/);
    if (method === 'DELETE' && provId) {
      const home = opts.home ?? homeDir();
      if (!allProviders(home)[provId[1]]?.custom) return send(res, 404, { error: 'not a server you added' });
      try { removeServer(home, provId[1]); } catch (e) { return send(res, 500, { error: (e as Error).message }); }
      // A removed default is forgotten, so a later server of that name doesn't quietly become the default.
      if (cfg.defaultProvider === provId[1] && !saveConfigKey(join(home, 'config.json'), 'defaultProvider', undefined)) cfg.defaultProvider = undefined;
      return send(res, 200, {});
    }
    const provKey = url.pathname.match(/^\/api\/providers\/([a-z0-9-]+)\/key$/);
    if (method === 'PUT' && provKey) {
      if (!Object.hasOwn(allProviders(opts.home ?? homeDir()), provKey[1])) return send(res, 404, { error: 'unknown provider' });
      const b = await readBody(req);
      if (b.key !== null && (typeof b.key !== 'string' || !KEY_RE.test(b.key.trim()))) return send(res, 400, { error: 'key must be 8-500 printable characters with no spaces' });
      try { saveKey(opts.home ?? homeDir(), provKey[1], b.key === null ? null : (b.key as string).trim()); } catch (e) { return send(res, 500, { error: (e as Error).message }); }
      return send(res, 200, { hasKey: b.key !== null });
    }
    if (method === 'GET' && url.pathname === '/api/claude-defaults') {
      let permissionMode: string | null = null;
      try { const m = JSON.parse(readFileSync(cfg.userSettingsPath, 'utf8'))?.permissions?.defaultMode; if (typeof m === 'string') permissionMode = m; } catch { /* no settings file */ }
      return send(res, 200, { permissionMode });
    }
    if (method === 'POST' && url.pathname === '/api/restart') {
      if (!opts.onRestart) return send(res, 501, { error: 'updating needs the server started with `agent-worlds start`' });
      if (restarting) return send(res, 409, { error: 'already updating' });
      const body = await readBody(req).catch(() => ({} as Record<string, unknown>));
      const busy = () => {
        const w = waiting();
        if (!w.length) return null;
        const names = w.map((s) => `${s.repoName}${s.task ? ` (${s.task.length > 40 ? `${s.task.slice(0, 40)}…` : s.task})` : ''}`).join(', ');
        return `${w.length > 1 ? 'These sessions are' : 'This session is'} waiting for your answer: ${names}. Answer first, then update.`;
      };
      if (busy()) return send(res, 409, { error: busy() });
      if (direct.size && body.force !== true) return send(res, 409, { error: `${direct.size} session${direct.size > 1 ? 's run' : ' runs'} without tmux and will end. You can resume ${direct.size > 1 ? 'them' : 'it'} from Recent sessions afterwards.`, direct: direct.size });
      restarting = true;
      const err = await (opts.prepareRestart ?? prepareRestart)() ?? busy();
      if (err) { restarting = false; return send(res, 409, { error: err }); }
      send(res, 202, { ok: true });
      setTimeout(opts.onRestart, 200);
      return;
    }
    if (method === 'GET' && url.pathname === '/api/worktrees') return send(res, 200, { worktrees: await cleanup.list(url.searchParams.get('repo') ?? undefined) });
    if (method === 'POST' && url.pathname === '/api/worktrees/remove') {
      const b = await readBody(req);
      if (typeof b.dir !== 'string' || b.confirm !== true) return send(res, 400, { error: 'Confirm an individual worktree path' });
      const result = await cleanup.remove(b.dir, true);
      return send(res, result.removed ? 200 : 409, result);
    }
    if (method === 'GET' && url.pathname === '/api/state') return send(res, 200, { worlds: cfg.worlds, sessions: store.list(), recoverable: recoverable(), unmanaged, runs: [...runs.values()], captures: captures.list(), todos: todos.list() });
    if (method === 'GET' && url.pathname === '/api/history') {
      const n = Number(url.searchParams.get('limit') ?? 50);
      const limit = Number.isInteger(n) && n > 0 ? Math.min(n, 200) : 50;
      const running = new Set([...store.sessions.keys(), ...procs.map((p) => p.sessionId).filter(Boolean) as string[]]);
      const repo = url.searchParams.get('repo');
      if (repo !== null && !repo.startsWith('/')) return send(res, 400, { error: 'repo must be an absolute path' });
      const only = repo ? normalize(repo).replace(/\/+$/, '') : undefined;
      const interrupted = recoverable();
      const interruptedIds = new Set(interrupted.map((s) => s.id));
      const remembered = interrupted.filter((s) => !only || inRepo(s.cwd, only, cfg.worktreesDir)).map((s) => ({ sessionId: s.id, cwd: s.cwd, lastPrompt: s.lastPrompt ?? s.task, lastActivity: s.updatedAt, agent: s.agent }));
      const native = [...await history(cfg.claudeProjectsDir, limit, only, cfg.worktreesDir), ...await kimiHistory(home, limit, only, cfg.worktreesDir), ...await codexHistory(codexHome, limit, only, cfg.worktreesDir)];
      const all = [...new Map([...remembered, ...native].filter((s) => !s.cwd || sys.isDir(s.cwd)).map((s) => [s.sessionId, s])).values()];
      const items = await Promise.all(all.sort((a, b) => b.lastActivity - a.lastActivity).slice(0, limit).map(async (h) => {
        const info = h.cwd ? await repoOf(h.cwd) : null;
        return {
          ...h, repo: info?.repo ?? null, worldId: info ? store.worldFor(h.sessionId, info.repo, h.cwd!) : null,
          running: running.has(h.sessionId), managed: store.sessions.has(h.sessionId), interrupted: interruptedIds.has(h.sessionId),
        };
      }));
      return send(res, 200, { sessions: items });
    }
    if (method === 'POST' && url.pathname === '/api/sessions/resume-all') {
      // Each Codex conversation keeps the access its log last recorded; one with no record stays sandboxed.
      const codexAccess = async (id: string) => { const log = codexSession(codexHome, id); return (log && await codexFullAccess(log.path)) === true; };
      await scan();
      const started: string[] = [], failed: { id: string; error: string }[] = [];
      for (const s of recoverable()) {
        if (!sys.isDir(s.cwd)) { failed.push({ id: s.id, error: `folder no longer exists: ${s.cwd}` }); continue; }
        if (s.agent !== 'claude' && !hasBin(AGENTS[s.agent].bin)) { failed.push({ id: s.id, error: `${AGENTS[s.agent].name} is not installed` }); continue; }
        if (resuming.has(s.id)) { failed.push({ id: s.id, error: 'already being restored' }); continue; }
        resuming.set(s.id, null);
        try {
          const r = await createSession({ repo: s.cwd, worktree: false, resume: s.id, agent: s.agent, ...(s.agent === 'codex' ? { codexUnrestricted: await codexAccess(s.id) } : {}), claudeBin: cfg.claudeBin, home, prefix: opts.tmuxPrefix, spawnDirect });
          resuming.set(s.id, r.tmuxSession);
          await store.addStarting({ tmuxSession: r.tmuxSession, pane: r.pane ?? null, direct: r.direct ? r.tmuxSession : null, dir: r.dir, task: s.lastPrompt ?? s.task, agent: s.agent, resuming: true });
          started.push(s.id);
        } catch (e) { resuming.delete(s.id); failed.push({ id: s.id, error: (e as Error).message }); }
      }
      pushRecoverable();
      return send(res, 200, { started, failed });
    }
    const recoveryMatch = url.pathname.match(/^\/api\/recovery\/([^/]+)$/);
    if (method === 'DELETE' && recoveryMatch) {
      const id = decodeURIComponent(recoveryMatch[1]);
      if (!recovery.get(id)) return send(res, 404, { error: 'no such interrupted session' });
      if (resuming.has(id) || !recoverable().some((s) => s.id === id)) return send(res, 409, { error: 'that conversation is not currently interrupted' });
      recovery.delete(id); pushRecoverable();
      return send(res, 200, { ok: true });
    }
    if (method === 'POST' && url.pathname === '/api/sessions/resume') {
      const b = await readBody(req);
      if (typeof b.sessionId !== 'string' || !SESSION_ID_RE.test(b.sessionId)) return send(res, 400, { error: 'sessionId is required' });
      if (b.worldId !== undefined && b.worldId !== null && !cfg.worlds.some((w) => w.id === b.worldId)) return send(res, 400, { error: 'unknown worldId' });
      if (b.worktree === true) return send(res, 400, { error: 'resume in a worktree is not supported' });
      if (b.agent !== undefined && !isAgent(b.agent)) return send(res, 400, { error: `agent must be one of ${Object.keys(AGENTS).join(', ')}` });
      const agent: AgentId = isAgent(b.agent) ? b.agent : 'claude';
      const kimi = agent === 'kimi', codex = agent === 'codex';
      if (b.permissionMode !== undefined && (agent !== 'claude' || !(sys.PERMISSION_MODES as readonly unknown[]).includes(b.permissionMode))) return send(res, 400, { error: agent !== 'claude' ? 'permissionMode is Claude-only' : `permissionMode must be one of ${sys.PERMISSION_MODES.join(', ')}` });
      if (b.codexUnrestricted !== undefined && (agent !== 'codex' || typeof b.codexUnrestricted !== 'boolean')) return send(res, 400, { error: 'codexUnrestricted must be a boolean for Codex sessions' });
      if (agent !== 'claude' && !hasBin(AGENTS[agent].bin)) return send(res, 422, { error: `${AGENTS[agent].name} is not installed (no ${AGENTS[agent].bin} on PATH)` });
      let cwd: string | undefined;
      if (kimi) {
        const dir = await kimiSessionDir(b.sessionId, opts.home ?? homeDir());
        const st = dir ? await kimiState(dir) : null;
        if (!st) return send(res, 404, { error: 'no Kimi Code session with that id' });
        cwd = st.cwd;
      } else if (codex) {
        const session = codexSession(codexHome, b.sessionId);
        if (!session) return send(res, 404, { error: 'no Codex session with that id' });
        cwd = session.cwd;
      } else if (agent === 'claude') {
        const file = findTranscript(cfg.claudeProjectsDir, b.sessionId);
        if (!file) return send(res, 404, { error: 'no transcript for that session' });
        cwd = (await readHead(file, 256 * 1024)).find((e) => typeof e.cwd === 'string')?.cwd as string | undefined;
      } else {
        const saved = recovery.get(b.sessionId);
        if (!saved || saved.agent !== agent) return send(res, 404, { error: `no interrupted ${AGENTS[agent].name} session with that id` });
        cwd = saved.cwd;
      }
      if (!cwd || !sys.isDir(cwd)) return send(res, 422, { error: `the session's folder no longer exists: ${cwd ?? 'unknown'}` });
      if (b.force !== true) {
        // A Kimi copy is only seen through its hooks: no process scan finds one running in another terminal.
        if (!kimi) procs = agent === 'claude'
          ? scanClaude(opts.procRoot ?? '/proc', cfg.claudeProjectsDir)
          : scanAgents(opts.procRoot ?? '/proc', cfg.claudeProjectsDir, { home, homes: opts.homes });
        const live = store.sessions.get(b.sessionId);
        const proc = kimi ? undefined : procs.find((p) => p.agent === agent && (p.sessionId === b.sessionId || (live?.tmux && p.pane === live.tmux.pane)));
        // stop: quit the copy running in another terminal first (only ours: scanClaude keeps this user's processes).
        if (b.stop === true && proc && !live) {
          if (!(await (opts.stopProcess ?? stopProcess)(proc.pid))) return send(res, 409, { error: `it did not quit (pid ${proc.pid}); close it in its terminal`, pid: proc.pid, stopFailed: true });
        } else if (live || proc) return send(res, 409, { error: 'that session is still running', pid: proc?.pid ?? null });
      }
      if (resuming.has(b.sessionId)) return send(res, 409, { error: 'that conversation is already being restored', stopFailed: true });
      try {
        resuming.set(b.sessionId, null);
        const r = await createSession({ repo: cwd, worktree: false, resume: b.sessionId, ...(agent !== 'claude' ? { agent } : {}), ...(b.permissionMode !== undefined ? { permissionMode: b.permissionMode as string } : {}), ...(codex ? { codexUnrestricted: b.codexUnrestricted !== false } : {}), claudeBin: cfg.claudeBin, home, prefix: opts.tmuxPrefix, spawnDirect });
        resuming.set(b.sessionId, r.tmuxSession);
        const saved = recovery.get(b.sessionId);
        await store.addStarting({ tmuxSession: r.tmuxSession, pane: r.pane ?? null, direct: r.direct ? r.tmuxSession : null, dir: r.dir, task: saved?.lastPrompt ?? saved?.task ?? null, ...(agent !== 'claude' ? { agent } : {}), resuming: true });
        pushRecoverable();
        return send(res, 201, { tmuxSession: r.tmuxSession });
      } catch (e) { resuming.delete(b.sessionId); return send(res, 422, { error: (e as Error).message }); }
    }
    if (url.pathname === '/api/phone' && method === 'GET') {
      await refreshFunnel();
      return send(res, 200, { funnel: { installed: !!funnel.name || !!(opts.tailscale !== undefined ? opts.tailscale : findTailscale()), name: funnel.name, url: funnel.url(), enableUrl: funnel.enableUrl }, port: port(), addresses: addresses().map((a) => ({ ...a, allowed: cfg.listen.includes(a.address) })), firewall: await (opts.detectFirewall ?? detectFirewall)(), lanReached: access.entries.some((e) => e.route === 'network'), passwordSet: password.isSet(), cloudflared: !!cloudflared(), canInstall: !!opts.installCloudflared || !!cloudflaredAsset(), tunnel: tunnel.url });
    }
    if (url.pathname === '/api/jobs' && method === 'GET') {
      try { return send(res, 200, await jobs.info()); }
      catch (e) { console.error('[agent-worlds] job list failed', e); return send(res, 503, { error: 'Could not read the jobs on this computer.' }); }
    }
    if (url.pathname === '/api/devices' && method === 'GET') {
      const adb = phones.adb();
      return send(res, 200, { browsers: access.devices(), you: cookie(req, 'aw_dev'), entries: access.entries.slice(0, 100), adb: !!adb, phones: adb ? await phones.list() : [], password: password.isSet() });
    }
    if (url.pathname === '/api/devices/phone-control' && method === 'POST') {
      const b = await readBody(req);
      // Only a person in a signed-in browser: agents hold the shared token, and must not switch on input to a phone.
      if (!browser(req)) return send(res, 403, { error: 'turn phone control on or off from a signed-in browser' });
      if (typeof b.serial !== 'string' || typeof b.on !== 'boolean') return send(res, 400, { error: 'serial and on required' });
      if (!(await phones.ready(b.serial))) return send(res, 404, { error: 'that phone is not connected' });
      phones.setControl(b.serial, b.on);
      const w = watching.get(b.serial);
      if (w) shut(w, 4003, 'control changed'); // the page reopens it with control on or off
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/devices/screenshot' && method === 'GET') {
      const serial = url.searchParams.get('serial') ?? '';
      if (!(await phones.ready(serial))) return send(res, 404, { error: 'that phone is not connected' });
      try {
        const png = await phones.screenshot(serial); // one capture per phone at a time; repeats share it
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'content-length': png.length });
        return res.end(png);
      } catch (e) { return send(res, 502, { error: (e as Error).message }); }
    }
    if (url.pathname === '/api/devices/sign-out' && method === 'POST') {
      const b = await readBody(req);
      if (!browser(req)) return send(res, 403, { error: 'sign a browser out from a signed-in browser' });
      if (typeof b.device !== 'string' || !DEVICE_ID.test(b.device)) return send(res, 400, { error: 'device required' });
      const was = access.devices().find((d) => d.device === b.device);
      if (!access.signOut(b.device)) return send(res, 404, { error: 'that device is not signed in' });
      access.add({ at: Date.now(), device: b.device, via: 'the Devices page', ok: true, out: true, ...client(req), agent: was?.agent ?? '' });
      for (const ws of browserSockets.get(b.device) ?? []) shut(ws, 4001, 'signed out');
      if (b.device === cookie(req, 'aw_dev')) res.setHeader('set-cookie', ['aw_token=; Max-Age=0; Path=/', 'aw_dev=; Max-Age=0; Path=/']);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/devices/sign-out-others' && method === 'POST') {
      // For a lost or stolen device: every other browser is signed out, and the shared key changes, so a cookie or
      // ?token= link from before stops working too. Agents read the key file on every call and keep working.
      const who = browser(req);
      if (!who) return send(res, 403, { error: 'sign the other browsers out from a signed-in browser' });
      try { token = newToken(home); } catch (e) { return send(res, 500, { error: `cannot write a new key: ${(e as Error).message}` }); } // first: nothing changes if it fails
      const mine = browserSockets.get(who.device ?? '') ?? new Set<WebSocket>();
      const gone = access.devices().filter((d) => d.device !== who.device);
      for (const d of gone) {
        access.signOut(d.device);
        access.add({ at: Date.now(), device: d.device, via: 'the Devices page', ok: true, out: true, ...client(req), agent: d.agent });
        for (const ws of browserSockets.get(d.device) ?? []) shut(ws, 4001, 'signed out');
      }
      pairing.clear();
      for (const ws of keySockets) if (!mine.has(ws)) shut(ws, 4001, 'signed out');
      // This browser stays in: if it held the shared key, it gets its own secret now.
      if (who.legacy) res.setHeader('set-cookie', signInCookies(req, access.devices().find((d) => d.device === who.device)?.via ?? 'an older sign-in').cookies);
      return send(res, 200, { ok: true, signedOut: gone.length });
    }
    if (url.pathname === '/api/password' && method === 'POST') {
      const b = await readBody(req);
      if (typeof b.password !== 'string' || b.password.length < 10) return send(res, 400, { error: 'use at least 10 characters' });
      password.set(b.password);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/password' && method === 'DELETE') {
      tunnel.stop(); allowed = null; // no password, no public link
      try { await funnel.stop(port()); } catch (e) { allowed = null; return send(res, 502, { error: `the fixed link may still be on, so the password stays: ${(e as Error).message}` }); }
      allowed = null;
      password.clear();
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/cloudflared/install' && method === 'POST') {
      try { installed = await (opts.installCloudflared ?? installCloudflared)(); return send(res, 200, { ok: true }); }
      catch (e) { return send(res, 502, { error: (e as Error).message }); }
    }
    if (url.pathname === '/api/tunnel' && method === 'POST') {
      const b = await readBody(req);
      if (b.on !== true) { tunnel.stop(); allowed = null; return send(res, 200, { url: null }); }
      if (!password.isSet()) return send(res, 400, { error: 'set a password first: the link is reachable from the internet' });
      const bin = cloudflared();
      if (!bin) return send(res, 400, { error: 'cloudflared is not installed on this computer' });
      try { const u = await tunnel.start(bin, port()); allowed = null; return send(res, 200, { url: u }); }
      catch (e) { return send(res, 502, { error: (e as Error).message }); }
    }
    if (url.pathname === '/api/funnel' && method === 'POST') {
      const b = await readBody(req);
      try {
        if (b.on !== true) { await funnel.stop(port()); allowed = null; return send(res, 200, { url: null }); }
        if (!password.isSet()) return send(res, 400, { error: 'set a password first: the link is reachable from the internet' });
        const u = await funnel.start(port()); allowed = null;
        // the password was removed while this was starting: no password, no public link
        if (!password.isSet()) { await funnel.stop(port()); allowed = null; return send(res, 400, { error: 'the password was removed, so the link was turned off again' }); }
        return send(res, 200, { url: u });
      } catch (e) { allowed = null; return send(res, 502, { error: (e as Error).message, enableUrl: funnel.enableUrl }); }
    }
    if (url.pathname === '/api/phone/allow' && method === 'POST') {
      const b = await readBody(req);
      if (typeof b.address !== 'string' || !addresses().some((a) => a.address === b.address)) return send(res, 400, { error: 'not a network address of this computer' });
      const err = await setListening(b.address, b.allow === true);
      return err ? send(res, 500, { error: err }) : send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/phone/pair' && method === 'POST') {
      const b = await readBody(req);
      const viaTunnel = b.address === 'tunnel' && tunnel.url;
      if (b.address === 'funnel' && funnel.host) { const { code, expiresAt } = pairing.issue(); return send(res, 200, { url: `${funnel.url()}/pair/${code}`, expiresAt }); }
      if (!viaTunnel && (typeof b.address !== 'string' || !cfg.listen.includes(b.address) || !addresses().some((a) => a.address === b.address))) return send(res, 400, { error: 'phones are not allowed on that address' });
      const { code, expiresAt } = pairing.issue();
      return send(res, 200, { url: viaTunnel ? `${tunnel.url}/pair/${code}` : `http://${b.address}:${port()}/pair/${code}`, expiresAt });
    }
    if (url.pathname === '/api/fs' && method === 'GET') {
      const [code, body] = worlds.list(url.searchParams.get('path'));
      return send(res, code, body);
    }
    if (url.pathname === '/api/worlds' || url.pathname.startsWith('/api/worlds/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/worlds/'.length));
      const body = method === 'POST' || method === 'PATCH' ? await readBody(req) : {};
      let r: [number, Record<string, unknown>] | null = null;
      if (url.pathname === '/api/worlds' && method === 'GET') r = [200, { worlds: cfg.worlds }];
      else if (url.pathname === '/api/worlds' && method === 'POST') r = await worlds.create(body);
      else if (url.pathname === '/api/worlds/order' && method === 'POST') r = await worlds.order(body);
      else if (id && method === 'PATCH') r = await worlds.update(id, body);
      else if (id && method === 'DELETE') r = await worlds.remove(id);
      if (!r) return send(res, 405, { error: 'method not allowed' });
      if (r[0] < 300 && method !== 'GET') worldsChanged();
      return send(res, r[0], r[1]);
    }
    if (method === 'POST' && url.pathname === '/api/sessions') {
      const b = await readBody(req);
      const world = cfg.worlds.find((w) => w.id === b.worldId);
      if (!world) return send(res, 400, { error: 'unknown worldId' });
      if (typeof b.repo !== 'string' || !world.repos.includes(b.repo)) return send(res, 400, { error: `repo is not one of the ${world.name} world's repos` });
      if (b.task !== undefined && (typeof b.task !== 'string' || b.task.length > 10000)) return send(res, 400, { error: 'task must be a string up to 10000 chars' });
      if (b.worktree !== undefined && typeof b.worktree !== 'boolean') return send(res, 400, { error: 'worktree must be a boolean' });
      if (b.branch !== undefined && b.branch !== '' && (typeof b.branch !== 'string' || !b.worktree)) return send(res, 400, { error: 'branch must be a string and needs worktree: true' });
      if (b.permissionMode !== undefined && !(sys.PERMISSION_MODES as readonly unknown[]).includes(b.permissionMode)) return send(res, 400, { error: `permissionMode must be one of ${sys.PERMISSION_MODES.join(', ')}` });
      if (b.agent !== undefined && !isAgent(b.agent)) return send(res, 400, { error: `agent must be one of ${Object.keys(AGENTS).join(', ')}` });
      const agent = isAgent(b.agent) ? b.agent : defaultAgent(cfg.defaultAgent);
      if (b.codexUnrestricted !== undefined && (agent !== 'codex' || typeof b.codexUnrestricted !== 'boolean')) return send(res, 400, { error: 'codexUnrestricted must be a boolean for Codex sessions' });
      if (agent !== 'claude' && !hasBin(AGENTS[agent].bin)) return send(res, 422, { error: `${AGENTS[agent].name} is not installed (no ${AGENTS[agent].bin} on PATH)` });
      let provider, via = null;
      if (b.provider !== undefined) {
        if (agent !== 'qwen') return send(res, 400, { error: 'provider is only for Qwen Code sessions' });
        const home = opts.home ?? homeDir(), all = allProviders(home);
        const p = typeof b.provider === 'string' && Object.hasOwn(all, b.provider) ? all[b.provider] : undefined;
        if (!p) return send(res, 400, { error: `provider must be one of ${Object.keys(all).join(', ')}` });
        if (b.model !== undefined && (typeof b.model !== 'string' || !MODEL_RE.test(b.model))) return send(res, 400, { error: 'model must be a model id like openrouter/free' });
        // A server of your own may need no key; Qwen still wants one to send, which such a server ignores.
        const keys = readKeys(home), key = Object.hasOwn(keys, b.provider as string) ? keys[b.provider as string] : p.custom ? 'no-key' : undefined;
        if (!key) return send(res, 400, { error: `add your ${p.name} key first` });
        provider = { id: b.provider as string, auth: p.auth, ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}), model: (b.model as string | undefined) ?? p.model, key };
        via = `${p.name} · ${provider.model}`;
      }
      if (b.todo !== undefined && (typeof b.todo !== 'string' || !todos.get(b.todo))) return send(res, 400, { error: 'that to-do is gone' });
      // Without a worktree it starts on whatever that folder is on: a merge of that branch is not this to-do's.
      const on = b.todo && b.worktree !== true ? await (opts.deps?.branchOf ?? sys.branchOf)(b.repo) : null;
      try {
        const r = await launch({ agent, ...(provider ? { provider } : {}), repo: b.repo, task: (b.task as string) ?? '', worktree: b.worktree === true, branch: (b.branch as string) || undefined, ...(b.permissionMode !== undefined ? { permissionMode: b.permissionMode as string } : {}), ...(b.codexUnrestricted !== undefined ? { codexUnrestricted: b.codexUnrestricted as boolean } : {}), via });
        if (b.todo) {
          todos.begin(b.todo as string, r.tmuxSession, b.repo, on);
          for (const s of store.sessions.values()) todos.see(s); // its first hook may have come before launch returned
        }
        return send(res, 201, { tmuxSession: r.tmuxSession });
      } catch (e) { return send(res, 422, { error: (e as Error).message }); }
    }

    if (method === 'POST' && url.pathname === '/api/runs') {
      const b = await readBody(req);
      const world = cfg.worlds.find((w) => w.id === b.worldId);
      if (!world) return send(res, 400, { error: 'unknown worldId' });
      if (typeof b.repo !== 'string' || !world.repos.includes(b.repo)) return send(res, 400, { error: `repo is not one of the ${world.name} world's repos` });
      if (typeof b.task !== 'string' || !b.task.trim() || b.task.length > 10000) return send(res, 400, { error: 'task must be a non-empty string up to 10000 chars' });
      if (b.worktree !== undefined && typeof b.worktree !== 'boolean') return send(res, 400, { error: 'worktree must be a boolean' });
      const steps = parseSteps(b.steps);
      if ('err' in steps) return send(res, steps.err[0], { error: steps.err[1] });
      if (b.codexUnrestricted !== undefined && (typeof b.codexUnrestricted !== 'boolean' || (b.codexUnrestricted && !steps.some((s) => s.agent === 'codex')))) return send(res, 400, { error: 'codexUnrestricted needs a Codex step and must be a boolean' });
      const r = await beginRun({ task: b.task.trim(), worldId: world.id, repo: b.repo, worktree: b.worktree === true, steps, codexUnrestricted: steps.some((s) => s.agent === 'codex') && b.codexUnrestricted !== false });
      return r.status === 'failed' ? send(res, 422, { error: r.note, run: r }) : send(res, 201, { run: r });
    }
    const runm = url.pathname.match(/^\/api\/runs\/([^/]+)\/(next|stop)$/);
    if (runm && method === 'POST') {
      const r = runs.get(decodeURIComponent(runm[1]));
      if (!r) return send(res, 404, { error: 'no such run' });
      if (runm[2] === 'stop') {
        // endSessions: also end every session its steps started, even once the run is over
        const ending = (await readBody(req).catch(() => ({} as Record<string, unknown>))).endSessions === true;
        const over = r.status === 'done' || r.status === 'stopped';
        if (over && !ending) return send(res, 409, { error: `the run is already ${r.status}` });
        if (!over) { r.status = 'stopped'; r.note = null; pushRun(r); }
        if (ending) {
          const ofRun = [...store.sessions.values()].filter((s) => inRun(r, s));
          const failed = (await Promise.all(ofRun.map(async (s) => { const e = await endSession(s, true); return e && `${s.label ?? s.repoName}: ${e}`; }))).filter(Boolean);
          if (failed.length) return send(res, 502, { error: `could not end ${failed.join('; ')}`, run: r });
        }
        return send(res, 200, { run: r });
      }
      if (r.status !== 'waiting' && r.status !== 'running') return send(res, 409, { error: `the run is ${r.status}` });
      const current = r.steps[r.current];
      const setupSession = [...store.sessions.values()].find((s) => (current.pane && s.tmux?.pane === current.pane) || (current.direct && s.direct === current.direct));
      if (setupSession?.setup && setupSession.setup.state === 'running') return send(res, 409, { error: 'Worktree setup is still running.' });
      if (moving.has(r.id)) return send(res, 409, { error: 'the run is already moving on to the next step' });
      // A checkpoint passed, or you move a step on that never handed off.
      await moveOn(r, async () => {
        if (r.steps[r.current].status !== 'handed') return stepOver(r, null, true);
        if (r.current + 1 < r.steps.length) return startStep(r, r.current + 1);
        r.status = 'done'; pushRun(r);
      });
      return send(res, 200, { run: r });
    }
    // End: quits the agent and closes its terminal. Label: your name for it on its name tag. Reports-to: the lead you put it under.
    const em = url.pathname.match(/^\/api\/sessions\/([^/]+)\/(end|label|reports-to)$/);
    if (em && method === 'POST') {
      const s = store.sessions.get(decodeURIComponent(em[1]));
      if (!s) return send(res, 404, { error: 'no such session' });
      const body = await readBody(req).catch(() => ({} as Record<string, unknown>));
      if (em[2] === 'label') {
        const err = store.relabel(s.id, body.label);
        return err ? send(res, err[0], { error: err[1] }) : send(res, 200, { ok: true });
      }
      if (em[2] === 'reports-to') {
        const err = store.setReportsTo(s.id, body.reportsTo);
        return err ? send(res, err[0], { error: err[1] }) : send(res, 200, { ok: true });
      }
      if ((s.state === 'working' || s.state === 'waiting') && body.force !== true) {
        return send(res, 409, { error: s.busy?.kind === 'lead' ? 'it is waiting for its lead: ending drops what it asked' : s.state === 'working' ? 'it is in the middle of a turn: ending stops that turn' : 'it is waiting on you: ending drops what it asked', working: true });
      }
      const err = await endSession(s, body.force === true);
      return err ? send(res, 502, { error: `could not end it: ${err}` }) : send(res, 200, { ok: true });
    }
    // Restart: a fresh claude resumes the same conversation and draws it from scratch (fixes a wrecked screen for good).
    const rm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/restart$/);
    if (rm && method === 'POST') {
      const s = store.sessions.get(decodeURIComponent(rm[1]));
      if (!s) return send(res, 404, { error: 'no such session' });
      if (!s.tmux) return send(res, 409, { error: 'only a session running in tmux can be restarted' });
      if (s.agent !== 'claude') return send(res, 409, { error: `only a Claude Code session can be restarted, not ${AGENTS[s.agent].name}` });
      const body = await readBody(req).catch(() => ({} as Record<string, unknown>));
      if (s.state === 'working' && s.busy?.kind !== 'lead' && body.force !== true) return send(res, 409, { error: 'it is in the middle of a turn: restarting stops that turn', working: true });
      const proc = scanClaude(opts.procRoot ?? '/proc', cfg.claudeProjectsDir).find((p) => p.pane === s.tmux!.pane);
      if (!proc?.argv) return send(res, 409, { error: 'its claude process was not found' });
      const err = await (opts.restartClaude ?? sys.restartClaude)(s.tmux.pane, s.id, proc.cwd, proc.argv, proc.managedHome);
      return err ? send(res, 502, { error: `restart failed: ${err}` }) : send(res, 200, { ok: true });
    }
    // Continue in another agent: write a handoff and start that agent in the same folder (its changes carry
    // over: same dir, same branch) with the handoff as its first message. The old session stays untouched.
    const cm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/continue$/);
    if (cm && method === 'POST') {
      const s = store.sessions.get(decodeURIComponent(cm[1]));
      if (!s) return send(res, 404, { error: 'no such session' });
      if (s.setup && s.setup.state === 'running') return send(res, 409, { error: 'Worktree setup is still running. Watch its terminal.' });
      const b = await readBody(req);
      if (!isAgent(b.agent)) return send(res, 422, { error: `agent must be one of ${Object.keys(AGENTS).join(', ')}` });
      if (b.agent === s.agent) return send(res, 409, { error: `this session already runs ${AGENTS[s.agent].name}` });
      if (b.agent !== 'claude' && !hasBin(AGENTS[b.agent].bin)) return send(res, 422, { error: `${AGENTS[b.agent].name} is not installed (no ${AGENTS[b.agent].bin} on PATH)` });
      if (b.permissionMode !== undefined && !(sys.PERMISSION_MODES as readonly unknown[]).includes(b.permissionMode)) return send(res, 400, { error: `permissionMode must be one of ${sys.PERMISSION_MODES.join(', ')}` });
      const home = opts.home ?? homeDir();
      try {
        const handoff = await writeHandoff(s, home);
        const task = `Read "${handoff}" and carry on from there.`;
        const r = await launch({ agent: b.agent, repo: s.cwd, task, worktree: false, ...(b.permissionMode !== undefined ? { permissionMode: b.permissionMode as string } : {}), parent: s.parent, originWorldId: spawnOrigins.get(s.id) });
        return send(res, 201, { tmuxSession: r.tmuxSession, handoff });
      } catch (e) { return send(res, 422, { error: (e as Error).message }); }
    }
    // A pasted or dropped file: the browser cannot hand the terminal a path, so save it here and return one to type.
    const um = url.pathname.match(/^\/api\/sessions\/([^/]+)\/upload$/);
    if (um && method === 'POST') {
      if (!store.sessions.get(decodeURIComponent(um[1]))) return send(res, 404, { error: 'no such session' });
      if (Number(req.headers['content-length']) > MAX_UPLOAD) return send(res, 413, { error: 'file too large (500 MB at most)' });
      const ext = extname(url.searchParams.get('name') ?? '').toLowerCase();
      const path = join(uploads, `${Date.now()}-${randomBytes(4).toString('hex')}${/^\.[a-z0-9]{1,8}$/.test(ext) ? ext : ''}`);
      const size = await saveStream(req as AsyncIterable<Buffer>, path, MAX_UPLOAD);
      if (size === 'too-big') return send(res, 413, { error: 'file too large (500 MB at most)' });
      if (!size) { rmSync(path, { force: true }); return send(res, 400, { error: 'empty file' }); }
      return send(res, 200, { path });
    }
    // An attached photo or video, shown in the chat. Only names we made and media types: an uploaded page must not run here.
    const fm = url.pathname.match(/^\/api\/uploads\/(\d+-[0-9a-f]{8}(\.[a-z0-9]+))$/);
    if (fm && MEDIA[fm[2]] && method === 'GET') return sendMedia(req, res, join(uploads, fm[1]), MEDIA[fm[2]]);
    // What "/" offers in this session's chat.
    const lm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/commands$/);
    if (lm && method === 'GET') {
      const s = store.sessions.get(decodeURIComponent(lm[1]));
      if (!s) return send(res, 404, { error: 'no such session' });
      return send(res, 200, { commands: await listCommands(s.agent, s.cwd, { claude: dirname(cfg.claudeProjectsDir), codex: codexHome, user: homedir() }) });
    }

    // Updates: what was merged and worked on from..to (ms), and your to-dos.
    if (url.pathname === '/api/updates' && method === 'GET') {
      const from = Number(url.searchParams.get('from')), to = Number(url.searchParams.get('to'));
      if (!Number.isInteger(from) || !Number.isInteger(to) || from <= 0 || to <= from || to - from > 366 * 24 * 3600_000) return send(res, 400, { error: 'pick a period of at most a year' });
      const [{ changes, errors }, { projects }] = await Promise.all([merges.between(from, to), merges.where()]);
      void tickTodos().catch(() => {}); // the page shows a site that fails; a tick arrives by itself
      // Work whose branch was merged in the period is already told by its pull request.
      const merged = (w: { repo: string; branches: string[] }) => changes.some((c) => w.branches.includes(c.branch) && projects.get(w.repo)?.has(c.project));
      return send(res, 200, { changes, errors, work: work.between(from, to).filter((w) => !merged(w)) });
    }
    // A device in use says so now and then; the answer is the last time you were away, and whether a device has said it was seen.
    if (url.pathname === '/api/visit' && method === 'POST') {
      const { seen, shown } = await readBody(req);
      if ([seen, shown].some((t) => t !== undefined && !Number.isInteger(t))) return send(res, 400, { error: 'seen and shown must be times' });
      const away = visits.visit(seen as number | undefined, shown as number | undefined);
      return send(res, 200, { away: away && { ...away, work: work.between(away.from, away.to) } });
    }
    if (url.pathname === '/api/updates/picture' && method === 'GET') {
      const pic = await merges.picture(url.searchParams.get('url') ?? '').catch(() => null);
      if (!pic) return send(res, 404, { error: 'that picture could not be loaded' });
      res.writeHead(200, { 'content-type': pic.type, 'content-length': pic.data.length, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
      res.end(pic.data);
      return;
    }
    // Prepare update: the picked items in plain words. It is only written here; you send it yourself.
    if (url.pathname === '/api/updates/message' && method === 'POST') {
      const r = readItems(await readBody(req));
      if (typeof r === 'string') return send(res, 400, { error: r });
      const gone = new AbortController(); // you pressed Stop or left: Claude stops too
      res.on('close', () => { if (!res.writableEnded) gone.abort(); });
      try { return send(res, 200, { message: await compose(r.items, r.lang, gone.signal) }); }
      catch (e) { if (gone.signal.aborted) return; console.error('[agent-worlds] update message', (e as Error).message); return send(res, 502, { error: 'Claude did not answer' }); }
    }
    if (url.pathname === '/api/todos' && method === 'POST') {
      const r = todos.add(await readBody(req));
      return typeof r === 'string' ? send(res, 400, { error: r }) : send(res, 201, { todo: r });
    }
    const todom = url.pathname.match(/^\/api\/todos\/([\w-]+)$/);
    if (todom && method === 'PATCH') {
      const r = todos.edit(todom[1], await readBody(req));
      return typeof r === 'string' ? send(res, /^no such/.test(r) ? 404 : 400, { error: r }) : send(res, 200, { todo: r });
    }
    if (todom && method === 'DELETE') return todos.remove(todom[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'no such to-do' });

    // Voice capture: a recording, transcribed on this machine, split into items you file as issues one by one.
    if (url.pathname === '/api/captures' && method === 'GET') return send(res, 200, { captures: captures.list() });
    if (url.pathname === '/api/captures' && method === 'POST') {
      const ext = audioExt(url.searchParams.get('name'), req.headers['content-type'] ?? null);
      if (!ext) return send(res, 415, { error: 'not an audio file (m4a, mp3, wav, ogg, webm, amr, 3gp, flac…)' });
      if (Number(req.headers['content-length']) > MAX_AUDIO) return send(res, 413, { error: 'recording too large (500 MB at most)' });
      const path = join(captures.dir, `${Date.now()}-${randomBytes(4).toString('hex')}.${ext}`);
      const size = await saveStream(req as AsyncIterable<Buffer>, path, MAX_AUDIO);
      if (size === 'too-big') return send(res, 413, { error: 'recording too large (500 MB at most)' });
      if (!size) { rmSync(path, { force: true }); return send(res, 400, { error: 'empty recording' }); }
      const from = url.searchParams.get('fromRepo');
      return send(res, 200, { capture: captures.add(path, from && allRepos().includes(from) ? from : undefined) });
    }
    const capm = url.pathname.match(/^\/api\/captures\/([^/]+)(?:\/(retry|transcript)|\/items\/([^/]+)(\/file)?)?$/);
    if (capm) {
      const id = decodeURIComponent(capm[1]), item = capm[3] && decodeURIComponent(capm[3]);
      const reply = (r: string | object) => typeof r === 'string' ? send(res, /^no such/.test(r) ? 404 : 409, { error: r }) : send(res, 200, { capture: r });
      if (!item && !capm[2] && method === 'DELETE') { const err = captures.remove(id); return err ? reply(err) : send(res, 200, { ok: true }); }
      if (capm[2] === 'retry' && method === 'POST') return reply(captures.retry(id));
      if (capm[2] === 'transcript' && method === 'GET') {
        const c = captures.all.get(id);
        return c ? send(res, 200, { transcript: c.transcript ?? null }) : send(res, 404, { error: 'no such capture' });
      }
      if (item && !capm[4] && method === 'PATCH') {
        const r = captures.edit(id, item, await readBody(req));
        return typeof r === 'string' && !/^(no such|already)/.test(r) ? send(res, 400, { error: r }) : reply(r);
      }
      if (item && capm[4] && method === 'POST') {
        const r = await captures.fileItem(id, item);
        return send(res, r.status, r.error ? { error: r.error, capture: r.capture } : { capture: r.capture });
      }
      return send(res, 405, { error: 'method not allowed' });
    }

    // The Changes view: the file list (refreshed now), one file's diff, and your "viewed" ticks.
    const chm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/(changes|diff|viewed)$/);
    if (chm) {
      const s = store.sessions.get(decodeURIComponent(chm[1]));
      if (!s) return send(res, 404, { error: 'no such session' });
      if (chm[2] === 'changes' && method === 'GET') {
        await insights!.updateChanges(s);
        return s.changes ? send(res, 200, s.changes) : send(res, 409, { error: 'this session is not in a git repo' });
      }
      // Only paths in the session's own list: the request never names a file to read.
      const find = (path: unknown) => (typeof path === 'string' ? s.changes?.files.find((f) => f.path === path) : undefined);
      if (chm[2] === 'diff' && method === 'GET') {
        const f = find(url.searchParams.get('path'));
        if (!f || !s.changes) return send(res, 404, { error: 'that file is not in this session\'s changes' });
        return send(res, 200, { path: f.path, diff: await reviewFileDiff(s.changes.dir, s.changes.base, f) });
      }
      if (chm[2] === 'viewed' && method === 'POST') {
        const body = await readBody(req) as { path?: unknown; viewed?: unknown };
        const f = find(body?.path);
        if (!f) return send(res, 404, { error: 'that file is not in this session\'s changes' });
        if (body.viewed === true) s.viewed[f.path] = f.sig; else delete s.viewed[f.path];
        store.push(s);
        return send(res, 200, { ok: true });
      }
    }

    const hm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/history$/);
    if (hm && method === 'GET') {
      const s = store.sessions.get(decodeURIComponent(hm[1]));
      if (!s) return send(res, 404, { error: 'no such session' });
      const path = s.agent === 'codex'
        ? s.logPath?.endsWith('.jsonl') && resolve(s.logPath).startsWith(codexSessions) ? s.logPath : null
        : s.agent === 'claude' ? s.transcriptPath : null;
      if (!path) return send(res, 409, { error: 'no transcript yet for this session' });
      try {
        const entries = await readTail(path, 2 * 1024 * 1024);
        return send(res, 200, { turns: (s.agent === 'codex' ? restoreUploads(codexConversation(entries), sentUploads.get(s.id) ?? []) : conversation(entries)).slice(-400) });
      }
      catch { return send(res, 502, { error: 'cannot read the transcript' }); }
    }
    const wm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/world$/);
    if (wm && method === 'POST') {
      const body = await readBody(req);
      if (body.worldId !== null && typeof body.worldId !== 'string') return send(res, 400, { error: 'worldId must be a world id or null' });
      const err = store.place(decodeURIComponent(wm[1]), body.worldId);
      return err ? send(res, err[0], { error: err[1] }) : send(res, 200, { ok: true });
    }
    const m = url.pathname.match(/^\/api\/sessions\/([^/]+)\/(permission|answer|input|ack|catchup)$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      const body = await readBody(req);
      if (m[2] === 'permission' || m[2] === 'answer') {
        await store.checkAnswered(id);
        const err = m[2] === 'permission' ? store.decide(id, body) : store.answer(id, body);
        return err ? send(res, err[0], { error: err[1] }) : send(res, 200, { ok: true });
      }
      if (m[2] === 'catchup') {
        const s = store.sessions.get(id);
        if (!s) return send(res, 404, { error: 'no such session' });
        const r = insights!.requestCatchup(s);
        if (r === 'busy') return send(res, 409, { error: 'a catch-up is already running for this session' });
        if (r === 'no-transcript') return send(res, 409, { error: 'no transcript yet for this session' });
        return send(res, 202, { ok: true });
      }
      if (m[2] === 'ack') return store.ack(id) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'no such session' });
      const s = store.sessions.get(id);
      if (!s) return send(res, 404, { error: 'no such session' });
      if (s.setup && s.setup.state === 'running') return send(res, 409, { error: 'The agent has not started: worktree setup is still running. Watch its terminal.' });
      if (typeof body.text !== 'string' || body.text.length > 10000) return send(res, 400, { error: 'text must be a string up to 10000 chars' });
      let text = body.text.replace(/\r\n?/g, '\n');
      if (s.agent === 'codex' && /^\$\S+$/.test(text)) text += ' '; // closes its skill list, which would take the Enter
      if (s.agent === 'codex' && text.match(sys.UPLOAD_PATH)) sentUploads.set(s.id, [...(sentUploads.get(s.id) ?? []), text].slice(-50));
      if (s.direct) return (await direct.type(s.direct, text)) ? send(res, 200, { ok: true }) : send(res, 409, { error: 'session has ended' });
      if (!s.tmux) return send(res, 409, { error: 'session is not running in tmux' });
      return (await (opts.typeInto ?? sys.typeInto)(s.tmux.pane, text))
        ? send(res, 200, { ok: true }) : send(res, 502, { error: 'tmux send-keys failed' });
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    if (method === 'GET' || method === 'HEAD') return serveStatic(req, res, url.pathname);
    return send(res, 405, 'method not allowed\n');
  }

  const onRequest = (req: IncomingMessage, res: ServerResponse) => {
    route(req, res).catch((e) => {
      const status = (e as { status?: number }).status ?? 500;
      if (status === 500) console.error('[agent-worlds]', e);
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'internal error' : (e as Error).message });
      else res.destroy();
    });
  };

  const onUpgrade = async (req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy()); // Node takes its own listener away here: one lost connection would end the server
    const url = new URL(req.url ?? '/', 'http://x');
    const reject = (code: number, text: string) => { socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); };
    if (!hostOk(req) && !(await lateFunnel(req))) return reject(421, 'Misdirected Request');
    if (!originOk(req)) return reject(403, 'Forbidden');
    if (!authed(req)) return reject(401, 'Unauthorized');
    if (url.pathname === '/ws') {
      // Just started: without the sessions still running, a page would say that nothing is there.
      if (firstScan) { await Promise.race([firstScan, new Promise((ok) => setTimeout(ok, 5_000).unref())]); if (closing) return void socket.destroy(); if (!authed(req)) return reject(401, 'Unauthorized'); }
      return wss.handleUpgrade(req, socket, head, (ws) => {
        track(ws); ownSocket(req, ws);
        flushViews(); // a view still waiting is older than the snapshot: it must not arrive after it
        // After a restart an idle session sends no hook event, so its Changes list is read when a page connects.
        for (const s of store.sessions.values()) if (!insights?.changesRead.has(s.id)) insights?.scheduleChanges(s);
        ws.send(JSON.stringify({ type: 'snapshot', worlds: cfg.worlds, sessions: store.list(), recoverable: recoverable(), unmanaged, update, tmux, runs: [...runs.values()], captures: captures.list(), todos: todos.list() }));
      });
    }
    if (url.pathname === '/pty') {
      const s = store.sessions.get(url.searchParams.get('session') ?? '');
      if (!s?.tmux?.session && !(s?.direct && direct.has(s.direct))) return reject(404, 'Not Found');
      if (ptys.clients.size >= MAX_PTYS) return reject(503, 'Service Unavailable');
      const [name, spawn] = s.direct ? [s.direct, (n: string) => direct.view(n)] : [s.tmux!.session!, opts.spawnPty ?? spawnTmuxPty];
      // A tmux attach that ends may mean the session died (or tmux did): sweep now instead of showing it as alive for 15 s.
      return ptys.handleUpgrade(req, socket, head, (ws) => { track(ws); ownSocket(req, ws); attachPty(ws, name, spawn, s.direct ? undefined : () => void sweepNow()); });
    }
    if (url.pathname === '/screen') {
      const serial = url.searchParams.get('serial') ?? '';
      const adb = phones.adb();
      if (!adb || !(await phones.ready(serial))) return reject(404, 'Not Found');
      if (!authed(req)) return reject(401, 'Unauthorized'); // signed out while adb was asked
      const remote = !['this computer', 'network'].includes(client(req).route);
      // Input only from a person in a signed-in browser; agents (shared token) may watch.
      const person = !!browser(req);
      return screens.handleUpgrade(req, socket, head, (ws) => { track(ws); ownSocket(req, ws); void attachScreen(ws, adb, serial, remote, person); });
    }
    reject(404, 'Not Found');
  };
  /**
   * Relays one phone's screen. Over the fixed or public link the picture is smaller and frames are dropped rather than
   * queued when the link falls behind, so the view stays within about half a second. Input goes through only when
   * control is on for this phone; with it off the phone's server is started without a control channel at all.
   */
  async function attachScreen(ws: WebSocket, adb: string, serial: string, remote: boolean, person: boolean) {
    const before = watching.get(serial);
    if (before) shut(before, 4002, 'opened in another window');
    watching.set(serial, ws);
    const ctl = person && phones.canControl(serial);
    let screen: Screen | null = null;
    let size = { width: 0, height: 0 };
    let behind = false;
    const fail = (message: string) => { if (ws.readyState === ws.OPEN) { ws.send(JSON.stringify({ type: 'error', message })); ws.close(1011); } };
    ws.on('close', () => { if (watching.get(serial) === ws) watching.delete(serial); screen?.stop(); });
    ws.on('message', (raw, binary) => { try { onInput(raw, binary); } catch (e) { console.error('[agent-worlds] screen input', (e as Error).message); } });
    const onInput = (raw: import('ws').RawData, binary: boolean) => {
      if (!ctl || binary || !screen || ws.readyState !== ws.OPEN) return;
      let m: { t?: unknown; a?: unknown; x?: unknown; y?: unknown; k?: unknown; s?: unknown };
      try { m = JSON.parse(String(raw)); } catch { return; }
      const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
      if (m.t === 'touch' && num(m.a) && [0, 1, 2].includes(m.a as number) && num(m.x) && num(m.y) && size.width) screen.send(control.touch(m.a as number, m.x as number, m.y as number, size.width, size.height));
      else if (m.t === 'key' && typeof m.k === 'string' && Object.hasOwn(KEY, m.k)) { const k = KEY[m.k as keyof typeof KEY]; screen.send(control.key(ACTION.down, k)); screen.send(control.key(ACTION.up, k)); }
      else if (m.t === 'text' && typeof m.s === 'string' && m.s) screen.send(control.text(m.s));
      else if (m.t === 'back') { screen.send(control.back(ACTION.down)); screen.send(control.back(ACTION.up)); }
      else if (m.t === 'rotate') screen.send(control.rotate());
    };
    const run = async (jar: string, keyFrames: boolean) => {
      const s = screen = new Screen(adb, serial, jar, { maxSize: remote ? 1024 : 1920, bitRate: remote ? 3_000_000 : 8_000_000, control: ctl, keyFrames });
      liveScreens.add(s);
      s.on('end', (reason: string | null) => {
        liveScreens.delete(s);
        // Samsung's Android 12 (SM-A137F) crashes in its encoder setup when a key frame interval is asked for. Without
        // it the screen works, but a link that fell behind waits up to 10 s for the next key frame instead of 2.
        if (reason && keyFrames && !s.pictured && ws.readyState === ws.OPEN) return void run(jar, false);
        if (reason) fail(reason); else if (ws.readyState === ws.OPEN) ws.close(1000);
      });
      s.on('video', (e: VideoEvent) => {
        if (ws.readyState !== ws.OPEN) return;
        if (e.kind === 'meta') return ws.send(JSON.stringify({ type: 'meta', name: e.name, codec: e.codec, control: ctl, remote }));
        if (e.kind === 'size') { size = { width: e.width, height: e.height }; return ws.send(JSON.stringify({ type: 'size', ...size })); }
        if (!keyFrames && !e.config) ownInterval.add(serial);
        // Falling behind: skip frames until the next key frame instead of building a queue.
        if (!e.config && (ws.bufferedAmount > 512 * 1024 || (behind && !e.key))) { behind = true; return; }
        if (e.key) behind = false;
        ws.send(Buffer.concat([Buffer.from([(e.config ? 1 : 0) | (e.key ? 2 : 0)]), e.data]));
      });
      try { await s.start(); } catch (e) {
        if (screen !== s) return; // it ended and the second try took over
        s.stop(); fail((e as Error).message);
      }
    };
    try {
      const jar = opts.scrcpyServer ?? await scrcpyServer(opts.home ?? homeDir());
      if (ws.readyState === ws.OPEN) await run(jar, !ownInterval.has(serial));
    } catch (e) { fail((e as Error).message); }
  }
  /**
   * The agents leads may start, most preferred first, with their allowed models ([] for any), installed ones only.
   * With no rules set: every agent, the user's default first.
   */
  function spawnRules(): SpawnAgents {
    const usable = (id: AgentId) => id === 'claude' || hasBin(AGENTS[id].bin);
    if (cfg.spawnAgents) return Object.fromEntries(Object.entries(cfg.spawnAgents).filter(([id]) => usable(id as AgentId)));
    const def = defaultAgent(cfg.defaultAgent, usable);
    return Object.fromEntries([def, ...(Object.keys(AGENTS) as AgentId[]).filter((id) => id !== def && usable(id))].map((id) => [id, []]));
  }
  const peer = (s: Session): Peer => ({ id: s.id, agent: AGENTS[s.agent].name, model: s.model, context: s.context, repo: s.repoName, branch: s.branch, task: s.task, state: s.busy?.kind === 'lead' ? 'waiting' : s.state, parent: s.parent });
  const label = (s: { id: string; agent: AgentId; repoName: string; branch: string | null }) => `${AGENTS[s.agent].name} ${s.id.slice(0, 8)} (${s.repoName}${s.branch ? `@${s.branch}` : ''})`;
  function mcpContext(self: string | null) {
    return {
      self,
      // Its own workers too while they start (before their CLI reached /mcp)
      peers: (): Peer[] => {
        const me = self ? store.sessions.get(self) : undefined;
        const others = [...store.sessions.values()].filter((s) => s.id !== self && (mailboxed.has(s.id) || (self && s.parent === self)));
        return [...(me ? [{ ...peer(me), you: true as const }] : []), ...others.map(peer)];
      },
      spawnable: () => {
        const usable = Object.entries(spawnRules()) as [AgentId, string[]][];
        if (!usable.length) return 'The user has allowed no agents for it.';
        return `The user allows, in preference order: ${usable.map(([id, models]) => `${id} (${!MODEL_FLAG[id] ? 'its own model' : models.length ? `models ${models.join(', ')}` : 'any model'})`).join('; ')}. Choose an explicit agent for each task based on its strengths. Distribute independent suitable tasks across enabled CLIs. When several models are listed for an agent, choose one explicitly for the task's difficulty and cost. An omitted agent is spread across allowed CLIs.`;
      },
      send(to: string, text: string): string | Error {
        const from = store.sessions.get(self!)!;
        const hits = [...store.sessions.values()].filter((s) => s.id !== self && (mailboxed.has(s.id) || (s.parent === self && !s.id.startsWith('starting:'))) && s.id.startsWith(to));
        if (hits.length !== 1) return new Error(hits.length ? `"${to}" matches ${hits.length} sessions: use more of the id` : `no session "${to}": see aw_agents`);
        if (retiring.has(hits[0].id) || ending.has(hits[0].id)) return new Error(`${label(hits[0])} is ending now: start a new worker if more work is needed`);
        const r = mailbox.send(from.id, hits[0].id, text);
        if (typeof r === 'string') return new Error(r);
        store.log(from, `Message to ${label(hits[0])}: ${text}`);
        store.log(hits[0], `Message from ${label(from)}: ${text}`);
        store.push(from); store.push(hits[0]);
        return `Sent to ${label(hits[0])}. ${!mailboxed.has(hits[0].id) ? 'It will be told when its tools are ready.' : !atPrompt(hits[0]) ? 'It is busy now and will be told when it is free.' : 'It is being told now.'}`;
      },
      handoff: (summary: string) => handoff(self!, summary),
      spawn: (a: SpawnArgs) => spawn(self!, a),
      stop: (session: string) => stopWorker(self!, session),
      inbox(): string {
        const got = mailbox.take(self!);
        return got.length ? got.map((m) => {
          const s = store.sessions.get(m.from);
          return `From ${s ? label(s) : m.from} at ${new Date(m.at).toLocaleTimeString()}:\n${m.text}`;
        }).join('\n\n') : 'No new messages.';
      },
    };
  }
  /**
   * Starts a session: New session, a run's step and aw_spawn all come here. Its CLI in tmux (or a pty), then its
   * 'starting' card; `made` runs in between. card: the task its card shows, when not the first message.
   */
  async function launch(o: { agent: AgentId; repo: string; task: string; worktree: boolean; branch?: string; permissionMode?: string; codexUnrestricted?: boolean; provider?: Provider; model?: string; via?: string | null; card?: string; parent?: string | null; originWorldId?: string; label?: string },
    made?: (c: Awaited<ReturnType<typeof sys.createSession>>) => Promise<void> | void) {
    const setup = cfg.worlds.find((w) => w.repos.includes(o.repo))?.worktreeSetup?.[o.repo];
    const c = await createSession({ agent: o.agent, ...(o.provider ? { provider: o.provider } : {}), ...(o.model ? { model: o.model } : {}), repo: o.repo, task: o.task, worktree: o.worktree, ...(cfg.worktreesDir ? { worktreesDir: cfg.worktreesDir } : {}), branch: o.branch, ...(setup ? { setup } : {}), ...(o.permissionMode !== undefined ? { permissionMode: o.permissionMode } : {}), ...(o.agent === 'codex' ? { codexUnrestricted: o.codexUnrestricted !== false } : {}), claudeBin: cfg.claudeBin, home: opts.home ?? homeDir(), prefix: opts.tmuxPrefix, spawnDirect });
    if (c.setupFile && o.parent) {
      const job = JSON.parse(readFileSync(c.setupFile, 'utf8')) as SetupJob;
      writeFileSync(c.setupFile + '.tmp', JSON.stringify({ ...job, parent: o.parent }), { mode: 0o600 });
      renameSync(c.setupFile + '.tmp', c.setupFile);
    }
    await made?.(c);
    const id = await store.addStarting({ tmuxSession: c.tmuxSession, pane: c.pane ?? null, direct: c.direct ? c.tmuxSession : null, dir: c.dir, task: o.card ?? (o.task || null), agent: o.agent, via: o.via ?? null, parent: o.parent ?? null });
    const live = [...store.sessions.values()].find((s) => (c.pane && s.tmux?.pane === c.pane) || (c.direct && s.direct === c.tmuxSession));
    const liveId = live?.id ?? id;
    if (o.task.trim() && !live?.lastPrompt && live?.state !== 'done' && live?.state !== 'error') launchPending.set(liveId, 'pending');
    if (o.parent) {
      const origin = o.originWorldId ?? store.sessions.get(o.parent)?.worldId;
      if (origin) spawnOrigins.set(liveId, origin);
    }
    if (o.label) store.relabel(liveId, o.label); // carries over to the real id with the first hook
    if (c.setupFile) await refreshSetups();
    return { ...c, id };
  }
  /** A run's steps from a request (POST /api/runs, aw_spawn): the steps, or err: [status, why not]. */
  function parseSteps(raw: unknown): { kind: StepKind; agent: AgentId; checkpoint: boolean }[] | { err: [number, string] } {
    const steps = Array.isArray(raw) ? raw as Record<string, unknown>[] : [];
    if (!steps.length || steps.length > 8) return { err: [400, 'steps must list 1 to 8 steps'] };
    for (const st of steps) {
      if (!st || !isStepKind(st.kind)) return { err: [400, `each step needs a kind: ${Object.keys(STEP_KINDS).join(', ')}`] };
      if (!isAgent(st.agent)) return { err: [400, `each step needs an agent: ${Object.keys(AGENTS).join(', ')}`] };
      if (st.agent !== 'claude' && !hasBin(AGENTS[st.agent].bin)) return { err: [422, `${AGENTS[st.agent].name} is not installed (no ${AGENTS[st.agent].bin} on PATH)`] };
    }
    return steps.map((st) => ({ kind: st.kind as StepKind, agent: st.agent as AgentId, checkpoint: st.checkpoint === true }));
  }
  async function beginRun(o: Omit<Parameters<typeof newRun>[0], 'now'>) {
    const r = newRun({ ...o, now: Date.now() });
    runs.set(r.id, r);
    await startStep(r, 0);
    return r;
  }
  /**
   * A spawned session's real id once its agent is up (its first hook replaces the 'starting' card); null if it is not up
   * in time, 'gone' if it ended first. 20 s keeps the whole call well inside Codex's 60 s MCP tool timeout.
   */
  async function realId(starting: string, pane: string | null, direct: string | null): Promise<string | 'gone' | null> {
    if (!starting.startsWith('starting:')) return starting; // its agent was up before the card was made
    for (const end = Date.now() + (opts.spawnIdMs ?? 20_000); Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
      if (store.sessions.get(starting)?.state === 'error') return 'gone';
      if (store.sessions.has(starting)) continue;
      return [...store.sessions.values()].find((s) => (pane && s.tmux?.pane === pane) || (direct && s.direct === direct))?.id ?? 'gone';
    }
    return null;
  }
  /** aw_spawn calls still starting, per world: the cap counts them, or two at once could both slip under it. */
  const spawning = new Map<string, number>();
  /** Agent choices still launching, so simultaneous calls do not all choose the same CLI. */
  const selecting = new Map<string, Partial<Record<AgentId, number>>>();
  /** aw_spawn: a lead starts a worker session (or a run) in a configured world's folder, if its world allows spawning. */
  async function spawn(self: string, a: SpawnArgs): Promise<string | Error> {
    const lead = store.sessions.get(self);
    const world = cfg.worlds.find((w) => w.id === lead?.worldId);
    if (!lead || !world) return new Error('this session is not in a world, so it cannot start sessions: ask the user to start them');
    if (!world.leadSpawn) return new Error(`starting sessions is off for the ${world.name} world. Ask the user to start the session for you, or to allow it: in Agent Worlds, Manage worlds (W), "Sessions here may start and end their own workers" on ${world.name} (or "leadSpawn": true in config.json).`);
    const path = resolve(lead.cwd, a.folder);
    const folders = cfg.worlds.flatMap((w) => w.repos);
    const byName = folders.filter((r) => basename(r) === a.folder);
    const folder = folders.includes(path) ? path : byName.length === 1 ? byName[0] : null;
    if (!folder) return new Error(byName.length ? `"${a.folder}" names ${byName.length} folders: use its full path` : `"${a.folder}" is not one of the configured worlds' folders: ${folders.join(', ')}`);
    if (a.agent !== undefined && !isAgent(a.agent)) return new Error(`agent must be one of ${Object.keys(AGENTS).join(', ')}`);
    // An omitted agent shares work across the allowed CLIs; order breaks ties.
    const choices = Object.keys(spawnRules()) as AgentId[];
    const counts = (id: AgentId) => [...store.sessions.values()].filter((s) => s.parent === self && s.agent === id).length + (selecting.get(self)?.[id] ?? 0);
    const agent = isAgent(a.agent) ? a.agent : choices.reduce((best, id) => counts(id) < counts(best) ? id : best, choices[0] ?? defaultAgent(cfg.defaultAgent));
    if (agent !== 'claude' && !hasBin(AGENTS[agent].bin)) return new Error(`${AGENTS[agent].name} is not installed (no ${AGENTS[agent].bin} on PATH)`);
    const steps = a.steps === undefined ? null : parseSteps(a.steps);
    if (steps && 'err' in steps) return new Error(steps.err[1]);
    const allowed = cfg.spawnAgents, asked = a.model?.trim() || undefined;
    const off = allowed && (steps ? steps.map((st) => st.agent) : [agent]).find((id) => !allowed[id]);
    if (off) return new Error(`the user has not allowed leads to start ${AGENTS[off].name}. ${mcpContext(self).spawnable()}`);
    const models = allowed?.[agent] ?? [];
    if (asked) {
      if (steps) return new Error('model is for a single session, not a run: leave it out with steps');
      if (!MODEL_FLAG[agent]) return new Error(`Agent Worlds cannot pick a model for ${AGENTS[agent].name}: leave model out`);
      if (!isModelId(asked)) return new Error('model must be a model id like sonnet or gpt-5-codex');
      if (models.length && !models.includes(asked)) return new Error(`the user allows ${AGENTS[agent].name} only on ${models.join(', ')}`);
      // A model the account cannot use starts a Codex that only prints an error, so refuse it here.
      const known = agent === 'codex' ? codexModels(codexHome) : null;
      if (known && !known.some((m) => m.slug === asked)) return new Error(`Codex on this account has no model ${asked}: use one of ${known.filter((m) => m.listed).map((m) => m.slug).join(', ')}, or leave model out for its default`);
    }
    if (!steps && !asked && models.length > 1) return new Error(`choose a model for this task on ${AGENTS[agent].name}: ${models.join(', ')}`);
    // The sole allowed model is unambiguous; otherwise the CLI picks its own default.
    const model = asked ?? (steps ? undefined : models[0]);
    const max = world.maxSpawned ?? MAX_SPAWNED;
    // A run takes one place, whatever its steps: it works one step at a time, and its finished steps' sessions stay open
    const places = new Set<string>();
    for (const s of store.sessions.values()) {
      if (!s.parent || (spawnOrigins.get(s.id) ?? store.sessions.get(s.parent)?.worldId) !== world.id) continue;
      const r = [...runs.values()].find((x) => x.parent && inRun(x, s));
      places.add(r ? `run:${r.id}` : s.id);
    }
    for (const r of runs.values()) if (r.parent && r.worldId === world.id && (r.status === 'running' || r.status === 'waiting')) places.add(`run:${r.id}`);
    const live = places.size + (spawning.get(world.id) ?? 0);
    if (live >= max) return new Error(`the ${world.name} world already has ${live} sessions or runs started by leads, its limit (maxSpawned ${max}): end one with aw_stop first, or ask the user to raise maxSpawned`);
    spawning.set(world.id, (spawning.get(world.id) ?? 0) + 1);
    const task = a.task.trim(), worktree = a.worktree !== false;
    let released = false;
    try {
      if (!steps) {
        const pending = selecting.get(self) ?? {};
        pending[agent] = (pending[agent] ?? 0) + 1;
        selecting.set(self, pending);
      }
      if (steps) {
        const r = await beginRun({ task, worldId: world.id, repo: folder, worktree, steps, parent: self });
        if (r.status === 'failed') return new Error(r.note ?? 'the run could not start');
        store.log(lead, `Started run ${r.id} in ${basename(folder)}: ${task}`); store.push(lead);
        return `Started run ${r.id} in ${folder} (${r.steps.map((x) => `${STEP_KINDS[x.kind].label} on ${AGENTS[x.agent].name}`).join(', ')}). Each step's session shows in aw_agents with you as its parent; end one with aw_stop.`;
      }
      const c = await launch({ agent, repo: folder, task, worktree, parent: self, originWorldId: world.id, label: workerLabel(lead.label ?? lead.repoName, basename(folder), a.label), ...(model ? { model } : {}) });
      // Its card counts under the cap from here on: release the place now, not after the wait for its id
      spawning.set(world.id, spawning.get(world.id)! - 1); released = true;
      const on = `${AGENTS[agent].name}${model ? ` (${model})` : ''}`;
      store.log(lead, `Started ${on} in ${basename(folder)}: ${task}`); store.push(lead);
      const id = await realId(c.id, c.pane ?? null, c.direct ? c.tmuxSession : null);
      if (id === 'gone') return new Error(`${on} in ${c.dir} exited before it came up: look at its terminal, or ask the user`);
      return id
        ? `Started ${on} in ${c.dir}: session id ${id}. It shows in aw_agents with you as its parent; message it with aw_send, end it with aw_stop.`
        : `Started ${on} in ${c.dir} (tmux session ${c.tmuxSession}), but its agent is not up yet: it may be asking to trust the folder in its terminal. It shows in aw_agents with you as its parent once it is; until then, aw_stop takes ${c.tmuxSession}.`;
    } catch (e) { return new Error(`could not start it: ${(e as Error).message}`); }
    finally {
      if (!steps) {
        const pending = selecting.get(self)!;
        pending[agent] = pending[agent]! - 1;
        if (Object.values(pending).every((n) => !n)) selecting.delete(self);
      }
      if (!released) spawning.set(world.id, spawning.get(world.id)! - 1);
    }
  }
  /** aw_stop: a lead ends one of its own workers, the way End does (a run it is a step of stops too). */
  async function stopWorker(self: string, which: string): Promise<string | Error> {
    const hits = [...store.sessions.values()].filter((s) => s.id.startsWith(which) || s.tmux?.session === which || s.direct === which);
    if (hits.length !== 1) return new Error(hits.length ? `"${which}" matches ${hits.length} sessions: use more of the id` : `no session "${which}": see aw_agents`);
    const s = hits[0];
    if (s.parent !== self) return new Error('you did not start that session, so you cannot end it: ask the user');
    // Its run stops too, also while the step is still starting (no session id yet)
    const r = [...runs.values()].find((x) => x.parent === self && (x.status === 'running' || x.status === 'waiting') && inRun(x, s));
    if (r) { r.status = 'stopped'; r.note = null; pushRun(r); }
    const err = await endSession(s);
    if (err) return new Error(`could not end it: ${err}`);
    const lead = store.sessions.get(self);
    if (lead) { store.log(lead, `Ended ${label(s)}`); store.push(lead); }
    return `Ended ${label(s)}.`;
  }
  // Runs: one task through steps on different agents (see runs.ts).
  /** Whether a session is one of a run's steps, this round or an earlier one (by id, or by its pane before its first hook). */
  const inRun = (r: Run, s: Session) => [...r.steps, ...r.earlier].some((st) => st.sessionId === s.id
    || (st.pane && s.tmux?.pane === st.pane) || (st.direct && s.direct === st.direct));
  const retiring = new Set<string>();
  const ending = new Set<string>();
  /** Exact ids stay run sessions forever; pane/direct fallback is only safe for the current step of a live run. */
  const isRunSession = (r: Run, s: Session) => [...r.steps, ...r.earlier].some((st) => st.sessionId === s.id)
    || (!r.steps[r.current].sessionId && ['running', 'waiting'].includes(r.status) && ((r.steps[r.current].pane && s.tmux?.pane === r.steps[r.current].pane)
      || (r.steps[r.current].direct && s.direct === r.steps[r.current].direct)));
  /** Preserve a one-task worker's result for its lead, then retire it and free its spawn slot. */
  async function retireCompletedWorker(s: Session, result: string | null) {
    if (store.sessions.get(s.id) !== s || !s.parent || s.state !== 'done') { completedWorkers.delete(s.id); return; }
    swept.set(s.id, 'done'); // this done spell is handled: the sweep must not queue (and resend) it again
    if (retiring.has(s.id)) return;
    if ([...runs.values()].some((r) => isRunSession(r, s))) { completedWorkers.delete(s.id); return; }
    if (mailbox.hasUnread(s.id)) return;
    const lead = store.sessions.get(s.parent);
    if (!lead) return; // keep the done card, and retry if its lead comes back
    if (retiring.has(lead.id) || ending.has(lead.id)) return; // retry after its end attempt settles
    retiring.add(s.id);
    try {
      const completed = completedWorkers.get(s.id);
      const heading = `${label(s)} finished its task.`;
      const body = result?.trim() || 'It did not provide a final summary.';
      // After a restart the result may already sit unread in its lead's inbox: don't send it twice.
      if (!completed?.sent && !(completed?.adopted && mailbox.hasUnreadSystem(s.parent, s.id))) {
        const queued = mailbox.sendSystem(s.id, s.parent, `${heading}\n\n${body}`.slice(0, 10_000));
        if (typeof queued === 'string') return; // keep the result on its worker card until the lead makes room
        if (completed) completed.sent = true;
      }
      const err = await endSession(s);
      if (err) {
        if (!mailbox.hasUnreadSystem(s.id)) completedWorkers.delete(s.id);
        store.log(lead, `Could not end ${label(s)}: ${err}`); store.push(lead);
        await deliverMail();
        return;
      }
      completedWorkers.delete(s.id);
      store.log(lead, `${heading} Ended it automatically.`); store.push(lead);
      await deliverMail();
    } finally {
      retiring.delete(s.id);
      retryCompletedChildren(s.id);
    }
  }
  /** Workers whose current done spell has been handled: id → that state. */
  const swept = new Map<string, Session['state']>();
  /** Workers whose background work timed out, with their last message, until their lead is told. */
  const timeouts = new Map<string, string | null>();
  /**
   * Workers reach done without onCompleted too (an Agent Worlds restart losing completedWorkers): queue those for
   * retirement. Tell the lead, once, about a worker waiting on a question or whose background work timed out.
   * The question comes to you when the lead ended, can't be told, or has not answered within LEAD_ANSWERS.
   */
  function sweepWorkers() {
    for (const [id, st] of swept) if (store.sessions.get(id)?.state !== st) swept.delete(id);
    for (const [id, result] of timeouts) {
      const s = store.sessions.get(id);
      if (!s?.parent || s.state !== 'done') { timeouts.delete(id); continue; }
      if (!store.sessions.get(s.parent)) continue;
      const mins = Math.round((Date.now() - s.hookAt) / 60_000);
      const text = `${label(s)}: its background work has not reported for ${mins} min. Its last message:\n\n${result?.trim() || '(none)'}\n\nStop it with aw_stop if it is stuck.`;
      if (typeof mailbox.send(id, s.parent, text.slice(0, 10_000)) !== 'string') timeouts.delete(id); // else retry next tick
    }
    for (const s of store.sessions.values()) {
      const lead = s.parent ? store.sessions.get(s.parent) : undefined;
      const ask = s.card?.kind === 'asking' && !s.pending.length ? s.ask : null;
      const late = !!ask && Date.now() - ask.at >= LEAD_ANSWERS;
      if (ask && s.busy?.kind === 'lead' && (!lead || late)) { ask.yours = true; store.askUser(s); store.push(s); }
      if (!s.parent || swept.has(s.id) || completedWorkers.has(s.id) || pendingCompletions.has(s.id)) continue;
      if (s.state === 'done') completedWorkers.set(s.id, { session: s, result: s.card?.kind === 'done' ? s.card.summary : null });
      else if (ask && !ask.told && lead && s.card?.kind === 'asking') {
        // Ordinary mail, not a system notice: it must not stop the lead from ending.
        const sent = mailbox.send(s.id, s.parent, `${label(s)} is waiting for an answer to its question:\n\n${s.card.summary ?? ''}\n\nAnswer with aw_send to ${s.id}.`);
        if (typeof sent === 'string') { // it was not told: yours meanwhile, and try again next tick
          if (s.busy?.kind === 'lead') { store.askUser(s); store.push(s); }
          continue;
        }
        ask.told = true;
        // Its lead came back after a restart, or could be told after all. One you were already given stays yours.
        if (s.state === 'waiting' && !ask.yours && !late) { store.askLead(s); store.push(s); }
        store.log(lead, `${label(s)} is waiting on a question: ${s.card.summary ?? ''}`); store.push(lead);
      }
    }
  }
  function retryCompletedChildren(parent: string) {
    for (const completed of completedWorkers.values()) if (completed.session.parent === parent) void retireCompletedWorker(completed.session, completed.result);
  }
  const pushRun = (r: Run) => { r.heldAt = isHeld(r) ? r.heldAt ?? Date.now() : undefined; saveRuns(runsFile, runs, Date.now()); broadcast({ type: 'run', run: r }); };
  /** Runs with a handoff or a step start in flight: a second "next" or handoff meanwhile would skip a step. */
  const moving = new Set<string>();
  async function moveOn(r: Run, f: () => Promise<void>) {
    moving.add(r.id);
    try { await f(); } finally { moving.delete(r.id); }
  }
  const stepOf = (id: string) => {
    for (const r of runs.values()) if ((r.status === 'running' || r.status === 'waiting') && r.steps[r.current].sessionId === id) return r;
    return null;
  };
  async function startStep(r: Run, i: number) {
    if (r.status === 'stopped') return;
    const step = r.steps[i];
    r.current = i; step.status = 'running'; r.status = 'running'; r.note = null;
    pushRun(r);
    try {
      const first = r.dir === null;
      const task = stepPrompt(r, i);
      // A worktree's branch is named after the run, not after the step's long first message.
      // A lead's run keeps to the models the user named for each step's agent
      const model = r.parent ? cfg.spawnAgents?.[step.agent]?.[0] : undefined;
      const lead = r.parent ? store.sessions.get(r.parent) : undefined;
      await launch({ agent: step.agent, repo: r.dir ?? r.repo, task, worktree: first && r.worktree, ...(first && r.worktree ? { branch: `aw/run-${r.id}` } : {}), ...(model ? { model } : {}), codexUnrestricted: r.codexUnrestricted === true, card: `${STEP_KINDS[step.kind].label}: ${r.task}`, parent: r.parent ?? null, originWorldId: r.worldId, ...(lead ? { label: workerLabel(lead.label ?? lead.repoName, basename(r.repo), STEP_KINDS[step.kind].label) } : {}) }, async (c) => {
        if (first) { r.dir = c.dir; await excludeRunFiles(c.dir).catch(() => {}); }
        step.pane = c.pane ?? null; step.direct = c.direct ? c.tmuxSession : null;
      });
    } catch (e) {
      step.status = 'pending';
      // Stopped while it was starting: stopped it stays
      if ((r.status as Run['status']) !== 'stopped') { r.status = 'failed'; r.note = `Step ${i + 1} could not start: ${(e as Error).message}`; }
    }
    pushRun(r);
  }
  /** The current step is over (handed off, or you moved it on): wait at a checkpoint, or start the next. */
  async function stepOver(r: Run, summary: string | null, force = false) {
    const step = r.steps[r.current];
    const s = step.sessionId ? store.sessions.get(step.sessionId) : undefined;
    step.status = 'handed'; step.summary = summary;
    // No session to read (it never started, or it ended): no handoff, rather than the step before's under this one's name
    let path: string | null = null;
    if (s) try { path = await writeHandoff(s, opts.home ?? homeDir()); } catch (e) { console.error('[agent-worlds] handoff not written', (e as Error).message); }
    r.handoff = path ? { path, summary, from: r.current } : null;
    if (r.status === 'stopped') return pushRun(r);
    // A code review that asks for changes sends the work back to the build step before it. Not when you moved it on yourself.
    const build = r.steps.slice(0, r.current).map((x) => x.kind).lastIndexOf('build');
    if (!force && step.kind === 'review-code' && build >= 0 && r.dir && await reviewVerdict(join(r.dir, RUN_FILES(r.id), 'code-review.md')) === 'CHANGES') {
      if (r.rounds >= MAX_ROUNDS) { r.status = 'waiting'; r.note = `Review code still asks for changes after ${MAX_ROUNDS} rounds back to Build. Read ${RUN_FILES(r.id)}/code-review.md, then go on or stop the run.`; return pushRun(r); }
      r.rounds++;
      for (const x of r.steps.slice(build, r.current + 1)) r.earlier.push({ pane: x.pane, direct: x.direct, sessionId: x.sessionId });
      for (const x of r.steps.slice(build, r.current + 1)) Object.assign(x, { status: 'pending', pane: null, direct: null, sessionId: null, summary: null });
      return startStep(r, build);
    }
    if (r.current + 1 >= r.steps.length) { r.status = 'done'; r.note = null; return pushRun(r); }
    if (step.checkpoint && !force) { r.status = 'waiting'; r.note = `${STEP_KINDS[step.kind].label} is done. Read what it wrote, then start ${STEP_KINDS[r.steps[r.current + 1].kind].label}.`; return pushRun(r); }
    await startStep(r, r.current + 1);
  }
  async function handoff(id: string, summary: string): Promise<string | Error> {
    const r = stepOf(id);
    if (!r || r.steps[r.current].status !== 'running') return new Error('this session is not the current step of a run, so there is nothing to hand off');
    if (moving.has(r.id)) return new Error('the run is already moving on to the next step');
    const step = r.steps[r.current];
    await moveOn(r, () => stepOver(r, summary));
    return r.status === 'waiting' && r.steps[r.current] === step ? 'Handed off. The user checks your work before the next step starts; you can stop here.'
      : r.status === 'done' ? 'Handed off: that was the last step, the run is done.'
      : r.status === 'failed' ? `Handed off, but the next step could not start (${r.note}). The user has been told; you can stop here.`
      : r.status === 'stopped' ? 'Handed off. The user stopped the run; you can stop here.'
      : 'Handed off: the next step has started. You can stop here.';
  }
  /** A step's session: link it on its first hook; a turn that ends without a handoff needs you. */
  function runEvent(s: { id: string; state: string; tmux: { pane: string } | null; direct: string | null }, ev: string) {
    for (const r of runs.values()) {
      const step = r.steps[r.current];
      if ((r.status !== 'running' && r.status !== 'waiting') || step.status !== 'running') continue;
      // Its first hook, or a new conversation in the same pane (/clear) after the old one went away
      if (!step.sessionId && ((step.pane && s.tmux?.pane === step.pane) || (step.direct && s.direct === step.direct))) { step.sessionId = s.id; pushRun(r); }
      // Waiting on a step that is at work again (you answered it, or a new conversation took over): running again
      if (r.status === 'waiting' && step.sessionId === s.id && (ev === 'UserPromptSubmit' || ev === 'PreToolUse')) { r.status = 'running'; r.note = null; pushRun(r); }
      if (r.status === 'running' && step.sessionId === s.id && (ev === 'Stop' || ev === 'StopFailure') && (s.state === 'done' || s.state === 'error')) {
        r.status = 'waiting'; r.note = `${STEP_KINDS[step.kind].label} ended its turn without handing off: talk to it, or go on.`;
        pushRun(r);
      }
    }
  }
  /** Ended for good: no longer offered as interrupted, nor the conversation it was restoring. */
  function forgetRecovery(s: Session) {
    recovery.delete(s.id);
    const terminal = s.tmux?.session ?? s.direct;
    for (const [id, restoring] of resuming) if (restoring === terminal) { recovery.delete(id); resuming.delete(id); parents.set(id, null); }
    pushRecoverable();
  }
  /** An ended session's worktree goes with it when nothing in it would be lost; a toast says which. Not after a crash, restart or /exit. */
  const cleaningEnded = new Map<string, boolean>(); // folder -> another session there ended meanwhile
  async function cleanEnded(cwd: string) {
    if (closing) return;
    if (cleaningEnded.has(cwd)) { cleaningEnded.set(cwd, true); return; }
    cleaningEnded.set(cwd, false);
    try {
      const r = await cleanup.removeEnded(cwd, opts.endedWaits);
      if (!r || closing || cleaningEnded.get(cwd)) return;
      if (r.reason) console.warn(`[agent-worlds] ${r.removed ? 'deleted' : 'kept'} ended worktree`, r.dir, r.reason);
      broadcast({ type: 'toast', text: r.removed ? `Deleted the worktree ${basename(r.dir)}: ${r.reason ?? 'nothing in it was unsaved'}.` : `Kept the worktree ${basename(r.dir)}: ${r.reason}.` });
    } catch (e) { console.error('[agent-worlds] worktree cleanup failed', e); }
    finally {
      const again = cleaningEnded.get(cwd);
      cleaningEnded.delete(cwd);
      if (again) void cleanEnded(cwd);
    }
  }
  /** Quits a session's agent and closes its terminal; its card goes. Null when done, else why not. */
  async function endSession(s: Session, discardUnreadResults = false): Promise<string | null> {
    if (ending.has(s.id)) return 'it is already ending';
    if (!discardUnreadResults && mailbox.hasUnreadSystem(s.id)) return 'it has an unread completed-worker result: read aw_inbox before ending it, or force End to discard it';
    ending.add(s.id);
    try {
      if (s.direct) direct.kill(s.direct); // its exit removes the card
      else {
        if (!s.tmux) return 'it does not run in tmux or under this server';
        const err = await (opts.endPane ?? sys.endPane)(s.tmux.pane);
        if (err && !/can't find pane|no server running/.test(err)) return err; // already gone is fine
      }
      // Forget it only after the terminal ended: a failed End remains a worker and can be retried safely.
      parents.set(s.id, null);
      if (spawnOrigins.get(s.id)) spawnOrigins.set(s.id, null);
      if (launchPending.get(s.id)) launchPending.set(s.id, null);
      mailbox.forget(s.id); if (mailboxed.delete(s.id)) saveMailboxed();
      forgetRecovery(s);
      if (store.sessions.get(s.id) === s) store.remove(s);
      void cleanEnded(s.cwd);
      return null;
    } finally {
      ending.delete(s.id);
      if (!retiring.has(s.id)) retryCompletedChildren(s.id);
    }
  }
  function runSessionGone(id: string) {
    const r = stepOf(id);
    if (!r || r.steps[r.current].status !== 'running') return;
    r.status = 'waiting'; r.note = `${STEP_KINDS[r.steps[r.current].kind].label}'s session ended before handing off.`;
    r.steps[r.current].sessionId = null; // gone: a handoff can't read it
    pushRun(r);
  }

  // One pass at a time: each notice waits ENTER_DELAY_MS, so a pass can outlast the 2 s tick and type the same notice twice.
  let delivering = false;
  /** Tell sessions that are free (at their prompt, or their turn ended) that mail is waiting, by typing a notice into them. */
  async function deliverMail() {
    if (delivering) return;
    delivering = true;
    try {
      sweepWorkers();
      for (const completed of [...completedWorkers.values()]) await retireCompletedWorker(completed.session, completed.result);
      await deliverPass();
    } finally { delivering = false; }
  }
  /** Free to read mail: its turn is over, even if background work or a wake-up will bring it back. */
  function atPrompt(s: Session) {
    if (s.state === 'idle' && (launchPending.get(s.id) || (s.task && !s.lastPrompt))) return false; // its launch task has not reached the agent yet
    if (s.pending.length) return false;
    // It asked you something in plain text and sits at its prompt. Left out, a lead that ended on "?" never heard from its workers.
    if (s.state === 'waiting') return s.card?.kind === 'asking' && Date.now() - (s.waitingSince ?? 0) >= ASK_GRACE;
    return ['idle', 'done', 'error'].includes(s.state) || s.busy?.kind === 'background' || s.busy?.kind === 'lead';
  }

  async function deliverPass() {
    for (const id of mailbox.waiting()) {
      const s = store.sessions.get(id);
      if (!s) {
        // Not back yet after a restart: its mail waits until its next hook names it, for a day at most
        if (mailbox.unnotified(id).some((m) => Date.now() - m.at < MAIL_WAITS)) continue;
        mailbox.forget(id); if (mailboxed.delete(id)) saveMailboxed(); continue;
      }
      if (!mailboxed.has(id)) continue; // a newly started worker must connect to aw_inbox before we tell it to read mail
      if (!atPrompt(s)) continue;
      const mail = mailbox.unnotified(id);
      // Agent and id only: a repo folder or branch name could carry a newline (typed as Enter) or text aimed at the agent.
      const from = [...new Set(mail.map((m) => store.sessions.get(m.from)).filter((x) => !!x).map((x) => `${AGENTS[x.agent].name} ${x.id.slice(0, 8).replace(/[^\w-]/g, '')}`))].join(', ') || 'another session';
      const notice = `${MAIL_NOTICE} ${mail.length === 1 ? 'A new message' : `${mail.length} new messages`} from ${from}: call the aw_inbox tool to read, and aw_send to reply.`;
      const typed = s.direct ? await direct.type(s.direct, notice) : s.tmux ? await (opts.typeInto ?? sys.typeInto)(s.tmux.pane, notice) : false;
      if (typed) mailbox.markNotified(mail);
    }
  }

  // One server per listen address (e.g. 127.0.0.1 plus a private VPN address for a phone).
  const servers = cfg.listen.map(() => withUploadTimeout(createServer(onRequest)).on('upgrade', onUpgrade));

  let sweeper: NodeJS.Timeout | null = null;
  let todoTimer: NodeJS.Timeout | null = null;
  let interrupts: NodeJS.Timeout | null = null;
  let scanner: NodeJS.Timeout | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let cleanupTimer: NodeJS.Timeout | null = null;
  let jobsTimer: NodeJS.Timeout | null = null;
  let cleaning = false;
  const cleanupNow = async () => {
    if (cleaning || closing) return;
    cleaning = true;
    try {
      let removed = 0, kept = 0;
      await cleanup.sweep((r) => {
        if (r.removed) removed++; else kept++;
        console.warn(`[agent-worlds] worktree cleanup ${r.removed ? 'removed' : 'kept'}`, r.dir, r.reason ?? '');
      });
      console.warn(`[agent-worlds] worktree cleanup finished: ${removed} removed, ${kept} kept`);
    } catch (e) { console.error('[agent-worlds] worktree cleanup failed', e); }
    finally { cleaning = false; }
  };
  return {
    cleanup, server: servers[0], servers, store, insights: insights!, scan, deliverMail, sweep: sweepNow,
    async listen(): Promise<void> {
      await cleanup.reconcile();
      // Soon after a start, then hourly: every update restarts the server, and a full hour's wait each time meant it never ran.
      const cleanupIn = (ms: number) => {
        cleanupTimer = setTimeout(() => { void cleanupNow().then(() => { if (!closing) cleanupIn(3600_000); }); }, ms);
        cleanupTimer.unref();
      };
      cleanupIn(opts.cleanupFirstMs ?? 5 * 60_000);
      jobsTimer = setInterval(() => { void jobs.watch().catch(() => {}); }, 60_000);
      jobsTimer.unref();
      sweeper = setInterval(sweepNow, 15_000);
      todoTimer = setInterval(() => { void tickTodos().catch(() => {}); }, 5 * 60_000);
      todoTimer.unref();
      sweeper.unref();
      interrupts = setInterval(() => { void refreshSetups(); void store.checkInterrupts(); void store.checkAnswered(); void store.checkCodexPrompts(sys.capturePane); store.checkBusy(); void deliverMail(); }, 2_000);
      interrupts.unref();
      const rescan = () => scan().catch((e) => console.error('[agent-worlds] process scan failed', e));
      firstScan = rescan().finally(() => { firstScan = null; });
      scanner = setInterval(rescan, 10_000);
      scanner.unref();
      heartbeat = setInterval(() => {
        for (const c of [...wss.clients, ...ptys.clients]) {
          if (!alive.delete(c)) c.terminate();
          else c.ping();
        }
      }, 30_000);
      heartbeat.unref();
      return Promise.all(servers.map((srv, i) => new Promise<void>((ok, fail) => {
        srv.once('error', fail);
        srv.listen(cfg.port, cfg.listen[i], () => ok());
      }))).then(() => { void refreshFunnel(); }); // the fixed link outlives this server (tailscaled keeps it)
    },
    close(): Promise<void> {
      closing = true;
      if (sweeper) clearInterval(sweeper);
      if (todoTimer) clearInterval(todoTimer);
      if (jobsTimer) clearInterval(jobsTimer);
      if (interrupts) clearInterval(interrupts);
      if (scanner) clearInterval(scanner);
      if (heartbeat) clearInterval(heartbeat);
      if (cleanupTimer) clearTimeout(cleanupTimer);
      tunnel.stop();
      stopWatch?.();
      direct.killAll();
      for (const s of [...store.sessions.values()]) store.remove(s);
      work.flush();
      for (const s of liveScreens) s.stop();
      for (const c of [...wss.clients, ...ptys.clients, ...screens.clients]) c.terminate();
      access.flush();
      return Promise.all(servers.map((srv) => new Promise<void>((ok) => { srv.close(() => ok()); srv.closeAllConnections(); }))).then(() => {});
    },
  };
}

/** Live terminals across all sessions; each one is a `tmux attach` process. */
const MAX_PTYS = 16;

const dim = (v: unknown, d: number) => (Number.isInteger(v) && (v as number) > 0 && (v as number) <= 1000 ? (v as number) : d);

async function attachPty(ws: WebSocket, session: string, spawn: (session: string, cols: number, rows: number) => Promise<PtyLike>, onEnd?: () => void) {
  let term: PtyLike | null = null;
  const early: string[] = [];
  let size: [number, number] = [80, 24];
  let closed = false;
  ws.on('message', (raw) => {
    let msg: { t?: string; d?: unknown; cols?: unknown; rows?: unknown };
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (ws.readyState !== ws.OPEN) return; // closing (signed out): no more keystrokes
    if (msg.t === 'in' && typeof msg.d === 'string') { if (term) term.write(msg.d); else early.push(msg.d); }
    else if (msg.t === 'resize') { size = [dim(msg.cols, 80), dim(msg.rows, 24)]; term?.resize(...size); }
  });
  ws.on('close', () => { closed = true; term?.kill(); });
  try {
    term = await spawn(session, ...size);
  } catch (e) {
    console.error('[agent-worlds] pty spawn failed', e);
    return ws.close(1011, 'pty failed');
  }
  if (closed) return term.kill();
  term.onData((d) => { if (ws.readyState === 1) ws.send(d); });
  term.onExit(() => { onEnd?.(); if (ws.readyState === 1) ws.close(1000, 'detached'); });
  term.resize(...size);
  for (const d of early.splice(0)) term.write(d);
}
