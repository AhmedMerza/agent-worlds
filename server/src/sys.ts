import { execFile } from './child.ts';
import { dirname, basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { statSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { recordWorktree } from './worktree-cleanup.ts';
import { homeDir } from './config.ts';
import { worktreesOf } from './history.ts';
import { writeSetupStatus, type SetupOptions, type SetupJob } from './worktree-setup.ts';
import { AGENTS, launchArgs, shq, type AgentId, type Provider } from './agents.ts';

export type RepoInfo = { repo: string; branch: string | null; worktree: boolean; top?: string; head?: string | null };

function run(cmd: string, args: string[], timeout = 3000, env?: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((done) => {
    execFile(cmd, args, { timeout, env }, (err, stdout) => done(err ? null : stdout.toString()));
  });
}

/** Main repo path (worktrees resolved to the repo they belong to), branch, and whether cwd is a linked worktree. */
export async function repoInfo(cwd: string): Promise<RepoInfo> {
  const out = await run('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
  if (!out) return { repo: cwd, branch: null, worktree: false, top: cwd };
  const [top, common] = out.trim().split('\n');
  const repo = basename(common) === '.git' ? dirname(common) : common;
  const [head, branch] = await Promise.all([run('git', ['-C', cwd, 'rev-parse', '-q', '--verify', 'HEAD']), branchOf(cwd)]);
  return { repo, branch, worktree: top !== repo, top, head: head?.trim() || null };
}

export async function branchOf(cwd: string): Promise<string | null> {
  const b = await run('git', ['-C', cwd, 'branch', '--show-current']);
  return b && b.trim() ? b.trim() : null;
}

/**
 * The ref a new worktree branch starts from: the repo's default branch, never whatever the main
 * checkout happens to have checked out. origin/HEAD names the branch, but `origin` can be a stale fork,
 * so the local branch's upstream (fetched first, failure tolerated) wins; then origin/HEAD itself,
 * main, master. HEAD only when the repo has none of those.
 */
export async function defaultStart(repo: string): Promise<string> {
  const ok = async (ref: string) => (await run('git', ['-C', repo, 'rev-parse', '-q', '--verify', ref + '^{commit}'])) !== null;
  const remote = (await run('git', ['-C', repo, 'symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']))?.trim();
  const name = remote?.replace(/^[^/]+\//, '');
  const up = name && (await run('git', ['-C', repo, 'rev-parse', '--abbrev-ref', `${name}@{upstream}`]))?.trim();
  if (up) {
    const [rem, ...br] = up.split('/');
    // Never wait on a credential or passphrase prompt: a failed fetch just falls back to the last-fetched ref
    await run('git', ['-C', repo, 'fetch', '-q', rem, br.join('/')], 10_000,
      { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' });
    if (await ok(up)) return up;
  }
  for (const ref of [remote, 'main', 'master']) {
    if (ref && (await ok(ref))) return ref;
  }
  return 'HEAD';
}

export const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'] as const;

export const PANE_RE = /^%\d{1,6}$/;

export const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

export async function tmuxSessionOf(pane: string): Promise<string | null> {
  if (!PANE_RE.test(pane)) return null;
  const s = await run('tmux', ['display-message', '-p', '-t', pane, '#{session_name}']);
  return s && s.trim() ? s.trim() : null;
}

/** The pane's visible screen only (no scrollback), for prompts Codex does not report through hooks. */
export function capturePane(pane: string): Promise<string | null> {
  return PANE_RE.test(pane) ? run('tmux', ['capture-pane', '-p', '-t', pane]) : Promise.resolve(null);
}

/** Live tmux panes and their sessions; empty when no server runs, null when tmux is unavailable. */
export function tmuxPanes(): Promise<Map<string, Set<string>> | null> {
  return new Promise((done) => {
    execFile('tmux', ['list-panes', '-a', '-F', '#{pane_id}\t#{session_name}'], { timeout: 3000 }, (err, stdout, stderr) => {
      if (!err) {
        const panes = new Map<string, Set<string>>();
        for (const line of stdout.toString().trimEnd().split('\n').filter(Boolean)) {
          const [pane, session] = line.split('\t');
          if (!panes.has(pane)) panes.set(pane, new Set());
          panes.get(pane)!.add(session);
        }
        return done(panes);
      }
      const msg = String(stderr);
      done(/no server running|error connecting/i.test(msg) ? new Map() : null);
    });
  });
}

/** The flags of a running claude worth keeping when it starts again: never its first prompt or session. */
export function keptFlags(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') break;
    if (a === '--dangerously-skip-permissions' || /^--(settings|permission-mode|model|mcp-config)=/.test(a)) out.push(a);
    else if (/^--(settings|permission-mode|model|mcp-config)$/.test(a) && i + 1 < argv.length) out.push(a, argv[++i]);
  }
  return out;
}

/** Quits the pane's claude and resumes the same conversation in a fresh one, in the same pane, so the browser stays attached. */
export function restartClaude(pane: string, sessionId: string, cwd: string, argv: string[], home: string | null): Promise<string | null> {
  if (!PANE_RE.test(pane)) return Promise.resolve('not a tmux pane');
  const env = home ? ['-e', `AGENT_WORLDS_HOME=${home}`] : [];
  return runErr('tmux', ['respawn-pane', '-k', '-t', pane, '-c', cwd, ...env, argv[0], '--resume', sessionId, ...keptFlags(argv)]);
}

/** Closes a session's pane: its agent gets SIGHUP and quits. Only that pane, since it may be in a tmux session of yours. */
export function endPane(pane: string): Promise<string | null> {
  if (!PANE_RE.test(pane)) return Promise.resolve('not a tmux pane');
  return runErr('tmux', ['kill-pane', '-t', pane]);
}

const typing = new Map<string, Promise<unknown>>();
/** One message at a time per terminal: a second one typed before the first's Enter would join it. */
export function inTurn<T>(terminal: string, type: () => Promise<T>): Promise<T> {
  const mine = (typing.get(terminal) ?? Promise.resolve()).then(type);
  const done = mine.catch(() => {}).then(() => { if (typing.get(terminal) === done) typing.delete(terminal); });
  typing.set(terminal, done);
  return mine;
}

/** Type literal text into a pane, then press Enter. Text never touches a shell. */
export async function typeInto(pane: string, text: string): Promise<boolean> {
  return PANE_RE.test(pane) && inTurn(pane, () => typeNow(pane, text));
}
async function typeNow(pane: string, text: string): Promise<boolean> {
  if (text && (await run('tmux', ['send-keys', '-t', pane, '-l', '--', text])) === null) return false;
  // An Enter right behind the text lands in the same paste burst: Codex then keeps it as a newline in its input box.
  if (text) await new Promise((r) => setTimeout(r, enterDelay(text)));
  return (await run('tmux', ['send-keys', '-t', pane, 'Enter'])) !== null;
}
const ENTER_DELAY_MS = 300;
/** A photo or video attached in the chat, as its path in a message. */
export const UPLOAD_PATH = /\/\S*\/uploads\/\d+-[0-9a-f]{8}\.[a-z0-9]{1,8}/g;
/** Codex loads each photo named in a message as it arrives, and an Enter meanwhile is a newline: three 12 MP ones took over
 *  0.3 s and under 1.5 s. */
export const enterDelay = (text: string) => ENTER_DELAY_MS + 600 * (text.match(UPLOAD_PATH)?.length ?? 0);

const slug = (s: string, max = 24) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '') || 'task';

/** Sessions run inside tmux so they outlive the server and can be watched from several screens at once. */
export const hasTmux = async () => (await run('tmux', ['-V'])) !== null;
export const TMUX_INSTALL = process.platform === 'darwin' ? 'brew install tmux' : 'sudo dnf install tmux, or sudo apt install tmux';
export const TMUX_MISSING = `tmux is not installed, so sessions run inside Agent Worlds itself and end when it restarts or updates. Install tmux (${TMUX_INSTALL}) and restart Agent Worlds to keep sessions running across restarts and to open them from your own terminal.`;
/** Runs the agent CLI as a session the server owns (no tmux). */
export type SpawnDirect = (name: string, file: string, args: string[], cwd: string, env: Record<string, string>) => Promise<void>;

/**
 * Start the agent CLI (`claude` unless told otherwise) in a new detached tmux session, optionally in a fresh worktree
 * (<repo>-worktrees/<branch>, under `worktreesDir` when set; new branch forked from the repo's default branch, see defaultStart). Agent arguments stay quoted; worktree setup runs in the same terminal before the CLI.
 */
export async function createSession(opts: { repo: string; task?: string; worktree: boolean; worktreesDir?: string; branch?: string; claudeBin?: string; agent?: AgentId; prefix?: string; home?: string; resume?: string; permissionMode?: string; codexUnrestricted?: boolean; provider?: Provider; model?: string; spawnDirect?: SpawnDirect; setup?: SetupOptions }): Promise<{ setupFile?: string; tmuxSession: string; dir: string; branch: string | null; pane?: string | null; direct?: boolean }> {
  const direct = !(await hasTmux());
  if (direct && !opts.spawnDirect) throw new Error(`this needs tmux, which is not installed (${TMUX_INSTALL}). Start sessions from the web page instead.`); // before any worktree is made
  const id = randomBytes(2).toString('hex');
  let dir = opts.repo;
  let branch: string | null = null;
  let baseSha: string | null = null;
  if (opts.worktree) {
    if (!('head' in await repoInfo(opts.repo))) throw new Error(`${opts.repo} is not a git repo, so it cannot use a worktree`);
    // Not made here: a missing folder most often means its disk is not mounted, and the worktree would fill the main one.
    if (opts.worktreesDir && !isDir(opts.worktreesDir)) throw new Error(`worktreesDir in config.json is not a folder: ${opts.worktreesDir}. Is its disk mounted?`);
    branch = opts.branch || `aw/${slug(opts.task || 'session', 32)}-${id}`;
    const [valid, start] = await Promise.all([run('git', ['check-ref-format', '--branch', branch]), defaultStart(opts.repo)]);
    if (valid === null || branch.startsWith('-')) throw new Error(`invalid branch name: ${branch}`);
    baseSha = (await run('git', ['-C', opts.repo, 'rev-parse', start + '^{commit}']))?.trim() ?? null;
    if (!baseSha) throw new Error('could not record worktree base SHA');
    dir = join(worktreesOf(opts.repo, opts.worktreesDir), branch.replace(/\//g, '-'));
    // The branch is made on its own first: `git branch` fails atomically when it exists, so on a failed add the
    // branch, and any checkout git registered on it, are provably this call's to undo (never a user's or a racing call's).
    const made = await runErr('git', ['-C', opts.repo, 'branch', '--no-track', branch, baseSha]);
    if (made !== null) throw new Error(`could not create branch ${branch}: ${made}`);
    // A big checkout (30k+ files) takes well over 30s; a kill there left a branch with no worktree.
    const err = await runErr('git', ['-C', opts.repo, '-c', `checkout.workers=${CHECKOUT_WORKERS}`, 'worktree', 'add', dir, branch], WORKTREE_ADD_TIMEOUT_MS);
    if (err !== null) {
      const list = (await run('git', ['-C', opts.repo, 'worktree', 'list', '--porcelain'], WORKTREE_ADD_TIMEOUT_MS)) ?? '';
      for (const entry of list.split('\n\n')) {
        const path = /^worktree (.+)$/m.exec(entry)?.[1];
        if (path && entry.split('\n').includes(`branch refs/heads/${branch}`)) await run('git', ['-C', opts.repo, 'worktree', 'remove', '--force', path], WORKTREE_ADD_TIMEOUT_MS);
      }
      await run('git', ['-C', opts.repo, 'branch', '-D', branch]);
      throw new Error(`git worktree add failed: ${err}`);
    }
  }
  const name = `${opts.prefix ?? 'aw-'}${slug(basename(opts.repo))}-${id}`;
  if (branch && baseSha) {
    const info = await repoInfo(dir);
    await recordWorktree(opts.home ?? homeDir(), { session: name, repo: info.repo, dir, branch, baseSha, createdAt: Date.now() });
  }
  const task = (opts.task ?? '').trim();
  // With `home`, the session reports to this server (Claude through <home>/hooks.json) even when the
  // user never installed the hooks globally.
  const agent = opts.agent ?? 'claude';
  const bin = agent === 'claude' ? opts.claudeBin ?? 'claude' : AGENTS[agent].bin;
  const { args, env: agentEnv } = launchArgs(agent, { home: opts.home, resume: opts.resume, permissionMode: opts.permissionMode, codexUnrestricted: opts.codexUnrestricted, task, provider: opts.provider, dir, model: opts.model });
  const vars = { ...(opts.home ? { AGENT_WORLDS_HOME: opts.home } : {}), ...agentEnv };
  const env = Object.entries(vars).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  // Kimi takes no starting prompt and drops keys typed before its TUI draws, so a task goes in through a
  // one-shot `kimi -p` run (a normal session, its hooks fire), which `kimi -c` then continues interactively.
  // The -c is gated on the -p exit code: a failed -p (a trust prompt, a crash) must show its failure in the
  // pane, not resume some other conversation. (Resuming the -p run's own session id is an open question.)
  const chain = agent === 'kimi' && task ? { file: 'bash', argv: ['-c', `${shq(bin)}${args.length ? ` ${args.map(shq).join(' ')}` : ''} -p ${shq(task)} && exec ${shq(bin)}${args.length ? ` ${args.map(shq).join(' ')}` : ''} -c`] } : { file: bin, argv: args };
  let setupFile: string | undefined;
  let command = chain;
  if (opts.worktree && opts.setup?.enabled !== false) {
    const folder = join(opts.home ?? homeDir(), 'worktree-setup');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    setupFile = join(folder, name + '.json');
    const job: SetupJob = { repo: opts.repo, dir, name, task, agent, options: opts.setup ?? {} };
    writeFileSync(setupFile, JSON.stringify(job), { mode: 0o600 });
    writeSetupStatus(setupFile + '.status', { state: 'running', message: 'Preparing worktree configuration and dependencies…' });
    const runner = fileURLToPath(new URL('./worktree-setup.ts', import.meta.url));
    // Keep setup output above the native agent, even when preparation fails.
    command = { file: '/bin/sh', argv: ['-c', `${[process.execPath, runner, setupFile].map(shq).join(' ')}; exec ${[chain.file, ...chain.argv].map(shq).join(' ')}`] };
  }
  if (direct) {
    // AGENT_WORLDS_PTY lets aw-hook tell the server which of its sessions an event belongs to (tmux has TMUX_PANE for that).
    try { await opts.spawnDirect!(name, command.file, command.argv, dir, { ...vars, AGENT_WORLDS_PTY: name }); } catch (e) { throw new Error(`could not start ${chain.file}: ${(e as Error).message}`); }
    return { tmuxSession: name, dir, branch, pane: null, direct: true, ...(setupFile ? { setupFile } : {}) };
  }
  // The pane id comes from new-session itself: asked for afterwards, an agent that exits at once leaves none, and
  // the sweep can never clear a card without a pane (its conversation then stays 'already being restored').
  let pane = '';
  const err = await runErr('tmux', ['new-session', '-d', '-P', '-F', '#{pane_id}', '-s', name, '-c', dir, ...env, command.file, ...command.argv], undefined, (out) => { pane = out.trim(); });
  if (err !== null) throw new Error(`tmux failed: ${err}`);
  // Several clients (a desktop terminal and the browser) may attach at once: size the window to
  // whichever client was used last instead of shrinking it to the smallest one.
  // One call for both options (";" separates tmux commands). A failing command stops the rest, so
  // window-size (`latest` needs tmux 3.1) goes last.
  const t = `=${name}:`;
  await run('tmux', ['set-option', '-w', '-t', t, 'aggressive-resize', 'on', ';', 'set-option', '-w', '-t', t, 'window-size', 'latest']);
  return { tmuxSession: name, dir, branch, pane: PANE_RE.test(pane) ? pane : null, ...(setupFile ? { setupFile } : {}) };
}

/** Git writes a checkout one file at a time unless told otherwise: 34k files took 12 s, 4 s with 8 workers. Small repos stay on one (git's own threshold). */
const CHECKOUT_WORKERS = Math.min(8, availableParallelism());
export const WORKTREE_ADD_TIMEOUT_MS = 10 * 60_000;
/** null on success, else the reason: a timeout says so, and git's progress lines ("Updating files: 20%") are dropped. */
export function runErr(cmd: string, args: string[], timeout = 30_000, onOut?: (stdout: string) => void): Promise<string | null> {
  return new Promise((done) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => {
      if (!err) { onOut?.(String(stdout)); return done(null); }
      const lines = String(stderr).split(/[\r\n]+/).map((l) => l.trim()).filter((l) => l && !/^(Updating files|Preparing worktree):?/.test(l));
      const why = (err as { killed?: boolean }).killed ? `timed out after ${timeout / 1000}s` : '';
      done([why, lines.join('\n') || (why ? '' : err.message)].filter(Boolean).join(': ').slice(-500));
    });
  });
}
