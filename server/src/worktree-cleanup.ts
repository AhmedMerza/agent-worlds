import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { readdir, readlink, realpath, lstat, readFile, mkdir, writeFile, rename, mkdtemp, rmdir, open, unlink } from 'node:fs/promises';
import { basename, dirname, join, matchesGlob, resolve, sep } from 'node:path';
import { execFile } from './child.ts';
import { branchChange, type ForgeLookup } from './forge.ts';

const run = promisify(execFile);
const gitFor = async (timeout: number, repo: string, ...args: string[]) => (await run('git', ['-C', repo, ...args], {
  timeout, maxBuffer: 4 << 20,
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' },
})).stdout.trimEnd();
const git = (repo: string, ...args: string[]) => gitFor(15_000, repo, ...args);
/** Deleting a big checkout on a busy disk takes minutes, and a git killed halfway leaves half a checkout. */
const REMOVE_TIMEOUT_MS = 10 * 60_000;
/** The merge must be three days old anyway: asking the forge about each idle checkout once a day is enough. */
const FORGE_RECHECK = 24 * 3600_000;
const inside = (path: string, parent: string) => path === parent || path.startsWith(parent + sep);
export const CLEANUP_DELAY = 3 * 24 * 3600_000;
const IN_USE = 'In use by a session, run or process';
export type WorktreeRecord = { session: string; repo: string; dir: string; branch: string; baseSha: string; createdAt: number; removedAt?: number };
export type WorktreeRow = { repo: string; dir: string; branch: string | null; head: string; owned: boolean; bytes: number | null; ageMs: number; live: boolean | null; reason: string | null; url?: string };
export type SweepResult = { dir: string; removed: boolean; reason: string | null };
export type CleanupOptions = { home: string; /** Globs of ignored files the user said may go. */ disposable?: () => string[]; repos: () => string[]; liveDirs: () => string[]; /** Folders of conversations still offered for Resume: ending another session there keeps them. */ resumableDirs?: () => string[]; procRoot?: string; forge?: ForgeLookup; now?: () => number; onRemoved?: (dir: string) => void; step?: (step: 'beforeQuarantine' | 'afterQuarantine' | 'beforeBranchDelete' | 'afterRollbackRename' | 'afterBranchDelete', dir: string) => void | Promise<void> };

type CleanupJournal = {
  id: string; repo: string; dir: string; quarantine: string; branch: string; head: string;
  phase: 'checkout' | 'branch'; reason?: string; retries?: number; retryAt?: number;
};

// Both the file and its directory must reach disk before the destructive operation.
async function syncDirectory(dir: string) {
  const handle = await open(dir, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

async function branchCheckouts(repo: string, branch: string): Promise<string[]> {
  const raw = await git(repo, 'worktree', 'list', '--porcelain', '-z');
  return raw.split('\0\0').filter((block) => {
    const fields = block.split('\0');
    if (!fields.some((f) => f.startsWith('worktree ')) || fields.includes('bare')) return false;
    // An initializing add may have resolved this branch but not written HEAD yet.
    return fields.includes(`branch refs/heads/${branch}`) || fields.includes('locked initializing')
      || !fields.some((f) => /^HEAD [a-f0-9]{40,64}$/.test(f) && !/^HEAD 0+$/.test(f));
  })
    .flatMap((block) => block.split('\0').filter((field) => field.startsWith('worktree ')).map((field) => field.slice(9)));
}

/** One creation-state file per terminal, outside the checkout so ignored data is never thrown away. */
export async function recordWorktree(home: string, record: WorktreeRecord) {
  const folder = join(home, 'worktrees');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, record.session + '.json');
  await writeFile(file + '.tmp', JSON.stringify(record), { mode: 0o600 });
  await rename(file + '.tmp', file);
}

/** What running processes hold open. `unknown`: a read failed for a reason other than permission, so absence proves nothing. */
type ProcessScan = { paths: Set<string>; git: boolean; unknown: boolean };

/**
 * One pass over /proc. Every machine has processes that refuse to be read: other users' (root, mysql,
 * containers) and our own hardened ones (ssh-agent, the login's sd-pam). Only their command line
 * counts, or nothing could ever be called idle. This guards running work, not data: what is in the
 * folder has its own checks. ENOENT/ESRCH means that handle or process is gone, not hidden.
 */
async function scanProcesses(procRoot = '/proc'): Promise<ProcessScan | null> {
  let names: string[];
  try { names = await readdir(procRoot); } catch { return null; }
  const scan: ProcessScan = { paths: new Set(), git: false, unknown: false };
  const add = (path: string) => scan.paths.add(path.replace(/ \(deleted\)$/, ''));
  const isGit = (name: string) => /^git(?:-|$)/.test(name);
  const look = async (pid: string) => {
    const folder = join(procRoot, pid);
    let denied = false;
    const read = async <T>(fn: () => Promise<T>): Promise<T | null> => {
      try { return await fn(); }
      catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? '';
        if (['EACCES', 'EPERM'].includes(code)) denied = true;
        else if (!['ENOENT', 'ESRCH'].includes(code)) scan.unknown = true;
        return null;
      }
    };
    // Deleted-but-open files still belong to the checkout. Include directory handles,
    // mapped files and executable/root links, not just the process's current directory.
    for (const link of ['cwd', 'exe', 'root']) {
      const path = await read(() => readlink(join(folder, link)));
      if (path === null) continue;
      add(path);
      if (link === 'exe' && isGit(basename(path.replace(/ \(deleted\)$/, '')))) scan.git = true;
    }
    for (const fd of await read(() => readdir(join(folder, 'fd'))) ?? []) {
      const path = await read(() => readlink(join(folder, 'fd', fd)));
      if (path?.startsWith('/')) add(path);
    }
    for (const line of (await read(() => readFile(join(folder, 'maps'), 'utf8')) ?? '').split('\n')) {
      const path = line.match(/^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(\/.*)$/)?.[1];
      if (path) add(path.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))));
    }
    if (!denied) return;
    // Readable for everyone, whoever owns the process.
    if (isGit((await readFile(join(folder, 'comm'), 'utf8').catch(() => '')).trim())) scan.git = true;
    for (const arg of (await readFile(join(folder, 'cmdline'), 'utf8').catch(() => '')).split('\0')) if (arg.startsWith('/')) add(arg);
  };
  // Several at a time: one after another took 4 s on a busy machine, and a removal looks three times.
  const pids = names.filter((n) => /^\d+$/.test(n));
  await Promise.all(Array.from({ length: 16 }, async () => { for (let pid = pids.pop(); pid; pid = pids.pop()) await look(pid); }));
  return scan;
}

/** Whether a process uses this folder; null when that cannot be told. Pass a scan to check many folders at once. */
export async function processUse(dir: string, procRoot = '/proc', scan?: ProcessScan | null): Promise<boolean | null> {
  const seen = scan === undefined ? await scanProcesses(procRoot) : scan;
  if (!seen) return null;
  for (const path of seen.paths) if (inside(path, dir)) return true;
  return seen.unknown ? null : false;
}

/** A Git add may have resolved a ref before registering its checkout. Fail closed
 * for every UID. Scan before the final worktree list: an add that exits during
 * this scan must have registered by the time that subsequent list is read. */
async function gitRunning(procRoot = '/proc'): Promise<boolean | null> {
  const seen = await scanProcesses(procRoot);
  return !seen ? null : seen.git ? true : seen.unknown ? null : false;
}

/** Ignored by git AND remade by an install, a build or a run. Anything not listed here is kept. */
const REBUILT_DIRS = new Set(['node_modules', 'vendor', 'build', 'dist', '.dart_tool', '.gradle', '.kotlin', 'Pods', 'ephemeral', '.symlinks',
  '__pycache__', '.pytest_cache', '.ruff_cache', '.mypy_cache', '.vite', '.vite-cache', '.next', '.nuxt', '.turbo', '.phpunit.cache']);
const REBUILT_FILES = [
  /\.(g|freezed|mocks)\.dart$/, /(^|\/)app_localizations(_\w+)?\.dart$/, /(^|\/)\.flutter-plugins(-dependencies)?$/,
  /(^|\/)GeneratedPluginRegistrant\.(h|m|java|swift)$/, /(^|\/)(Generated\.xcconfig|flutter_export_environment\.sh)$/,
  /(^|\/)\.phpunit\.result\.cache$/, /(^|\/)bootstrap\/cache\/[^/]+\.php$/, /(^|\/)storage\/logs\//,
  /(^|\/)storage\/framework\/(cache|views|sessions|testing)\//, /\.tsbuildinfo$/, /\.pyc$/, /(^|\/)\.eslintcache$/, /(^|\/)(auto-imports|components)\.d\.ts$/,
];

/** Run and handoff notes git does not hold. Committed ones are in the commit, which has to be on a remote anyway. */
const hasUnsavedNotes = async (dir: string) => (await git(dir, 'status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching', '--', '.aw')) !== '';

const UNDERWAY = ['rebase-merge', 'rebase-apply', 'sequencer', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG'];
/** What only this checkout's own git folder holds, and removal deletes with it: a paused operation, or commits made on no branch. */
async function heldByGitDir(dir: string, branch: string | null): Promise<string | null> {
  const names = new Set(await readdir(await git(dir, 'rev-parse', '--absolute-git-dir')));
  if (UNDERWAY.some((n) => names.has(n))) return 'A rebase, merge or bisect is not finished';
  if (branch) return null;
  const seen = [...new Set((await git(dir, 'log', '-g', '--format=%H', 'HEAD')).split('\n').filter(Boolean))];
  return seen.length && await git(dir, 'rev-list', '-n', '1', ...seen, '--not', '--branches', '--remotes') ? 'Commits made on no branch' : null;
}

/** The first thing in the checkout that removal would lose, or null: tracked changes, new files, ignored files we cannot remake. */
async function unsaved(repo: string, dir: string, disposable: string[] = []): Promise<string | null> {
  const entries = (await git(dir, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching')).split('\0').filter(Boolean);
  if (entries.some((e) => !e.startsWith('!! '))) return 'Uncommitted or untracked files';
  for (const entry of entries) {
    const path = entry.slice(3);
    // `path` ends in / for a folder, so a FILE called build or vendor is not taken for one.
    if (path.split('/').slice(0, -1).some((part) => REBUILT_DIRS.has(part)) || REBUILT_FILES.some((re) => re.test(path))) continue;
    // Git names a wholly ignored folder as `dir/`: its own name or `dir/**` covers it, a glob for some files in it does not.
    const name = path.replace(/\/$/, '');
    if (disposable.some((g) => matchesGlob(name, g) || (name !== path && g.endsWith('/**') && matchesGlob(name, g.slice(0, -3))))) continue;
    const file = join(dir, path), stat = await lstat(file);
    // A link holds no data of its own; its target stays.
    if (stat.isSymbolicLink()) continue;
    // Setup copies .env and friends from the main checkout: the same bytes there means nothing is lost.
    if (stat.isFile()) {
      const [here, main] = await Promise.all([readFile(file), readFile(join(repo, path)).catch(() => null)]);
      if (main && here.equals(main)) continue;
      // Flutter writes this one, but people add API keys to it: only SDK paths and build numbers are remade.
      if (/(^|\/)local\.properties$/.test(path) && here.toString().split('\n').every((l) => /^\s*($|#|(sdk|ndk|cmake)\.dir=|flutter\.)/.test(l))) continue;
    }
    return `Ignored files that may not be rebuildable: ${path}`;
  }
  return null;
}

async function size(dir: string): Promise<number | null> {
  try {
    const { stdout } = await run('du', ['-sk', '--', dir], { timeout: 10_000 });
    const kb = Number(stdout.split(/\s/)[0]);
    return Number.isFinite(kb) ? kb * 1024 : null;
  } catch { return null; }
}

/** Serialized inventory/removal. Each removal rechecks everything; inventories never authorize deletion. */
export class WorktreeCleanup {
  private lock: Promise<unknown> = Promise.resolve();
  private opts: CleanupOptions;
  private asked = new Map<string, { head: string; at: number }>();
  constructor(opts: CleanupOptions) { this.opts = opts; }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.lock.then(fn, fn); this.lock = next.catch(() => {}); return next;
  }
  private journalDir() { return join(this.opts.home, 'worktree-cleanup'); }
  private async saveJournal(j: CleanupJournal) {
    const folder = this.journalDir();
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await syncDirectory(dirname(folder));
    const file = join(folder, j.id + '.json');
    const handle = await open(file + '.tmp', 'w', 0o600);
    try { await handle.writeFile(JSON.stringify(j)); await handle.sync(); } finally { await handle.close(); }
    await rename(file + '.tmp', file);
    await syncDirectory(folder);
  }
  private async clearJournal(j: CleanupJournal) {
    await unlink(join(this.journalDir(), j.id + '.json'));
    await syncDirectory(this.journalDir());
    await rmdir(dirname(j.quarantine)).catch(() => {});
  }
  private async journals(): Promise<CleanupJournal[]> {
    let names: string[];
    try { names = await readdir(this.journalDir()); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
    return Promise.all(names.filter((name) => name.endsWith('.json')).map(async (name) => {
      const j = JSON.parse(await readFile(join(this.journalDir(), name), 'utf8'));
      if (name !== j.id + '.json' || !['checkout', 'branch'].includes(j.phase)
        || ![j.repo, j.dir, j.quarantine].every((v) => typeof v === 'string' && v.length) || typeof j.branch !== 'string'
        || !/^[a-f0-9]{40,64}$/.test(j.head)) throw new Error(`Invalid cleanup journal: ${name}; cleanup stopped`);
      return j;
    }));
  }
  private async restoreBranch(j: CleanupJournal) {
    if (!j.branch) return; // the checkout was on no branch
    await git(j.repo, 'update-ref', '--no-deref', `refs/heads/${j.branch}`, j.head, '').catch(async () => {
      // A competing writer (including a symbolic ref) wins. Never overwrite it.
      const ref = `refs/heads/${j.branch}`;
      const head = await git(j.repo, 'rev-parse', '--verify', ref);
      // Reading an old ref while a surviving deletion holds its lock is not recovery.
      // Git's verify transaction acquires the backend's locks (loose/packed/reftable)
      // without changing the competing ref. Lock failures retain the journal for retry.
      await new Promise<void>((resolve, reject) => {
        const child = execFile('git', ['-C', j.repo, 'update-ref', '--no-deref', '--stdin'], {
          timeout: 15_000, maxBuffer: 4 << 20,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' },
        }, (error) => error ? reject(error) : resolve());
        child.stdin!.end(`verify ${ref} ${head}\n`);
      });
    });
  }
  private async markRemoved(j: CleanupJournal) {
    this.opts.onRemoved?.(j.dir);
    for (const r of await this.records()) if (r.dir === j.dir && r.repo === j.repo)
      await recordWorktree(this.opts.home, { ...r, removedAt: this.opts.now?.() ?? Date.now() });
  }
  private async exists(path: string) {
    try { await lstat(path); return true; }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw e; }
  }
  private async reconcilePending() {
    for (const j of await this.journals()) {
      if ((j.retryAt ?? 0) > (this.opts.now?.() ?? Date.now())) continue;
      try {
        if (j.phase === 'checkout' && await this.exists(j.quarantine)) {
          if (await this.exists(j.dir)) throw new Error(`Original path ${j.dir} is occupied; checkout retained at ${j.quarantine}`);
          await rename(j.quarantine, j.dir);
          await syncDirectory(dirname(j.dir));
          await syncDirectory(dirname(j.quarantine));
        }
        if (j.phase === 'checkout' && await this.exists(j.dir)) {
          // Also repairs a crash after rollback rename but before Git metadata repair.
          await git(j.repo, 'worktree', 'repair', '--', j.dir);
        } else {
          // A crash may precede the post-delete race check. Conservatively restore
          // even without a currently registered checkout; unused branches cost no data.
          await this.restoreBranch(j);
          await this.markRemoved(j);
        }
        await this.clearJournal(j);
      } catch (e) {
        j.reason = `Cleanup recovery pending: ${(e as Error).message}. Branch ${j.branch}, recovery SHA ${j.head}; original ${j.dir}; retained checkout ${j.quarantine}`;
        j.retries = (j.retries ?? 0) + 1;
        j.retryAt = (this.opts.now?.() ?? Date.now()) + Math.min(3600_000, 1000 * 2 ** Math.min(j.retries, 12));
        await this.saveJournal(j);
      }
    }
  }
  reconcile(): Promise<void> { return this.serial(() => this.reconcilePending()); }
  private async pendingRows(): Promise<WorktreeRow[]> {
    return Promise.all((await this.journals()).map(async (j) => ({
      repo: j.repo, dir: await this.exists(j.quarantine) ? j.quarantine : j.dir, branch: j.branch || null, head: j.head,
      owned: true, bytes: null, ageMs: 0, live: null,
      reason: j.reason ?? `Cleanup recovery pending for ${j.dir}; retained checkout ${j.quarantine}; branch ${j.branch} at ${j.head}`,
    })));
  }
  private async records(): Promise<WorktreeRecord[]> {
    const dir = join(this.opts.home, 'worktrees');
    const out: WorktreeRecord[] = [];
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      try {
        const r = JSON.parse(await readFile(join(dir, name), 'utf8'));
        if (name === r.session + '.json' && typeof r.repo === 'string' && typeof r.dir === 'string' && typeof r.branch === 'string' && /^[a-f0-9]{40,64}$/.test(r.baseSha)) out.push(r);
      } catch { /* malformed records never prove ownership */ }
    }
    return out;
  }
  private async candidates(only?: string): Promise<WorktreeRow[]> {
    const records = await this.records(), rows: WorktreeRow[] = [];
    for (const repo of only ? [only] : new Set([...this.opts.repos(), ...records.filter((r) => !r.removedAt).map((r) => r.repo)])) {
      try {
        const canonical = await realpath(repo);
        if (canonical !== resolve(repo)) continue;
        const raw = await git(repo, 'worktree', 'list', '--porcelain', '-z');
        for (const block of raw.split('\0\0')) {
          const fields = block.split('\0');
          const dir = fields.find((s) => s.startsWith('worktree '))?.slice(9);
          if (!dir || dir === repo || fields.includes('bare')) continue;
          const branch = fields.find((s) => s.startsWith('branch refs/heads/'))?.slice(18) ?? null;
          const head = fields.find((s) => s.startsWith('HEAD '))?.slice(5) ?? '';
          const owned = records.some((r) => !r.removedAt && r.repo === repo && r.dir === dir) // whatever branch the agent moved it to
            || (dirname(dir) === `${repo}-worktrees` && basename(dir).startsWith('aw-') && !!branch?.startsWith('aw/'));
          let ageMs = 0;
          try { ageMs = Math.max(0, (this.opts.now?.() ?? Date.now()) - (await lstat(dir)).birthtimeMs); } catch { /* kept below */ }
          rows.push({ repo, dir, branch, head, owned, bytes: null, ageMs, live: null, reason: null });
        }
      } catch { /* repo cannot be inspected: nothing in it can be removed */ }
    }
    return rows;
  }
  /** Nothing happened in the checkout for three days: it was made, and last committed to or switched, before that. */
  private async idle(row: WorktreeRow): Promise<boolean> {
    if (row.ageMs < CLEANUP_DELAY || this.opts.resumableDirs?.().some((d) => inside(d, row.dir))) return false;
    // The entry's own time, not the file's: every `git gc` rewrites the file. An expired log leaves the commit's time.
    const moved = /@\{(\d+)\}$/.exec(await git(row.dir, 'log', '-g', '-1', '--date=unix', '--format=%gd', 'HEAD').catch(() => ''))?.[1]
      ?? await git(row.dir, 'log', '-1', '--format=%ct', 'HEAD');
    return (this.opts.now?.() ?? Date.now()) - Number(moved) * 1000 >= CLEANUP_DELAY;
  }
  /** `verify`: 'local' reads this machine only; 'merged' also wants a request merged three days ago, or our own checkout idle that long
   * with its commits on a remote; 'pushed' wants the commits on a remote. */
  private async inspect(row: WorktreeRow, verify: 'local' | 'merged' | 'pushed', scan?: ProcessScan | null, dead?: Set<string>): Promise<WorktreeRow> {
    const keep = (reason: string | null) => ({ ...row, reason });
    try {
      if (await realpath(row.dir) !== row.dir || !(await lstat(row.dir)).isDirectory()) return keep('Worktree path changed');
      row.live = this.opts.liveDirs().some((d) => inside(d, row.dir)) || await processUse(row.dir, this.opts.procRoot, scan);
      if (row.live !== false) return keep(row.live ? IN_USE : 'Cannot verify running processes');
      if (!row.branch && !row.owned) return keep('Detached HEAD');
      const attached = row.branch ? await branchCheckouts(row.repo, row.branch) : [row.dir];
      if (attached.length !== 1 || attached[0] !== row.dir) return keep('Local branch is checked out elsewhere');
      if ((await git(row.dir, 'rev-parse', '--show-toplevel')) !== row.dir) return keep('Worktree path changed');
      if ((await git(row.dir, 'ls-files', '-v')).split('\n').some((line) => /^[a-zS]/.test(line))) return keep('Tracked files hide changes from Git status');
      const held = await heldByGitDir(row.dir, row.branch);
      if (held) return keep(held);
      if (await hasUnsavedNotes(row.dir)) return keep('Run or handoff data in .aw/');
      const lost = await unsaved(row.repo, row.dir, this.opts.disposable?.());
      if (lost) return keep(lost);
      if (verify === 'local') return keep(null);
      if (verify === 'pushed') {
        if (await this.onRemote(row)) return keep(null);
        const merged = await this.forgeChange(row).catch(() => null);
        return keep(merged?.change?.state === 'merged' && merged.change.headSha === row.head ? null : 'Its last commits were not found on any remote');
      }
      if (row.owned && await this.idle(row) && await this.onRemote(row, dead)) return keep(null);
      // Remembered only once there is an answer: an unreachable forge is asked again next hour.
      const answered = () => this.asked.set(row.dir, { head: row.head, at: this.opts.now?.() ?? Date.now() });
      if (!row.branch) return keep('Detached HEAD: not idle for three days, or its commit is on no remote');
      const { remotes, target, change } = await this.forgeChange(row);
      answered();
      if (!target) return keep('No forge remote');
      if (!change) return keep('Cannot verify a unique forge change');
      row.url = change.url;
      if (change.state !== 'merged') return keep('Pull or merge request is not merged');
      if (change.headSha !== row.head) return keep('Merged change has a different head SHA');
      const mergedAt = Date.parse(change.mergedAt ?? '');
      if (!Number.isFinite(mergedAt) || (this.opts.now?.() ?? Date.now()) - mergedAt < CLEANUP_DELAY) return keep('Merged less than three days ago or merge time unknown');
      // Check the live remote, not stale tracking refs. A deleted source branch is safe: the merged forge head proves the commits were pushed.
      const source = (await git(row.repo, 'config', '--get', `branch.${row.branch}.remote`).catch(() => '')) || (remotes.includes('origin') ? 'origin' : target);
      if (!remotes.includes(source)) return keep('Cannot verify pushed branch');
      const sourceUrl = await git(row.repo, 'remote', 'get-url', source);
      const pushed = await git(row.repo, 'ls-remote', '--heads', sourceUrl, `refs/heads/${row.branch}`);
      if (pushed && pushed.split(/\s/)[0] !== row.head) return keep('Branch has unpushed commits or remote head changed');
      if ((await git(row.dir, 'rev-parse', 'HEAD')) !== row.head || (await git(row.dir, 'branch', '--show-current')) !== row.branch) return keep('Worktree changed during checks');
      return keep(null);
    } catch { return keep('Safety check failed or forge/remote unreachable'); }
  }
  private async forgeChange(row: WorktreeRow) {
    const remotes = (await git(row.repo, 'remote')).split('\n');
    const target = remotes.includes('upstream') ? 'upstream' : remotes.includes('origin') ? 'origin' : null;
    const change = target && row.branch ? await (this.opts.forge ?? branchChange)(row.repo, await git(row.repo, 'remote', 'get-url', target), row.branch) : null;
    return { remotes, target, change };
  }
  /**
   * Whether a remote holds this commit right now. Tracking refs only say where to look: a branch
   * may have been deleted or rewritten there since, so the remote itself is asked.
   */
  private async onRemote(row: WorktreeRow, dead = new Set<string>()): Promise<boolean> {
    const refs = (await git(row.repo, 'for-each-ref', '--contains', row.head, '--format=%(refname)', 'refs/remotes')).split('\n').filter(Boolean);
    for (const remote of (await git(row.repo, 'remote')).split('\n').filter(Boolean)) {
      const prefix = `refs/remotes/${remote}/`;
      const branches = refs.filter((r) => r.startsWith(prefix) && r !== prefix + 'HEAD').map((r) => r.slice(prefix.length));
      const key = row.repo + '\0' + remote;
      if (!branches.length || dead.has(key)) continue;
      try {
        const heads = await git(row.repo, 'ls-remote', '--heads', remote).catch((e) => { dead.add(key); throw e; });
        const live = new Map(heads.split('\n').map((l) => l.split('\t')).map(([sha, ref]) => [ref?.slice(11), sha]));
        const has = (sha: string) => git(row.repo, 'merge-base', '--is-ancestor', row.head, sha).then(() => true, () => false);
        const moved: string[] = [];
        for (const branch of branches) {
          const sha = live.get(branch);
          if (!sha) continue;
          if (sha === await git(row.repo, 'rev-parse', prefix + branch) || await has(sha)) return true;
          moved.push(branch);
        }
        // Moved on since the last fetch (a busy default branch): get the new tip and look again.
        for (const branch of moved.sort((a, b) => Number(b === row.branch) - Number(a === row.branch)).slice(0, 3)) {
          await git(row.repo, 'fetch', '-q', '--no-tags', remote, `refs/heads/${branch}`);
          if (await has(live.get(branch)!)) return true;
        }
      } catch { /* this remote cannot be asked; another may hold it */ }
    }
    return false;
  }
  list(repo?: string): Promise<WorktreeRow[]> {
    return this.serial(async () => {
      await this.reconcilePending();
      const rows = (await this.pendingRows()).filter((r) => !repo || r.repo === repo);
      const pending = await this.journals();
      const scan = await scanProcesses(this.opts.procRoot);
      for (const row of (await this.candidates()).filter((r) => !repo || r.repo === repo)) {
        if (pending.some((j) => j.repo === row.repo && (j.dir === row.dir || j.quarantine === row.dir || j.branch === row.branch))) continue;
        const checked = await this.inspect(row, 'local', scan);
        checked.bytes = await size(row.dir).catch(() => null);
        rows.push(checked);
      }
      return rows;
    });
  }
  /**
   * The user ended the session this checkout was made for. It goes once the agent has quit, if its commits are
   * on a remote; the merge need not have happened. Null when Agent Worlds did not make a checkout there.
   */
  async removeEnded(cwd: string, waits = [1_000, 4_000, 10_000]): Promise<{ dir: string; removed: boolean; reason: string | null } | null> {
    const record = (await this.records()).find((r) => !r.removedAt && inside(cwd, r.dir));
    if (!record) return null;
    let result = { removed: false, reason: IN_USE as string | null };
    // Agents take a moment to quit after their terminal closes.
    for (const wait of waits) {
      await new Promise((ok) => setTimeout(ok, wait));
      result = await this.remove(record.dir, false, { ended: record, repo: record.repo });
      if (result.reason !== IN_USE) break;
    }
    return { dir: record.dir, ...result };
  }
  /** `scan` is one earlier look at the processes, enough to rule a folder OUT; removal itself always looks again.
   * `ended` is the creation record of a session just ended. `repo` saves listing every other repo. `dead` collects the remotes that failed, so one sweep waits for each only once. */
  remove(dir: string, explicit = false, { ended, scan, repo, dead }: { ended?: WorktreeRecord; scan?: ProcessScan | null; repo?: string; dead?: Set<string> } = {}): Promise<{ removed: boolean; reason: string | null }> {
    return this.serial(async () => {
      if (ended && this.opts.resumableDirs?.().some((d) => inside(d, dir))) return { removed: false, reason: 'Another conversation in it can still be resumed' };
      await this.reconcilePending();
      const pending = await this.journals();
      if (pending.some((j) => j.dir === dir || j.quarantine === dir))
        return { removed: false, reason: 'Cleanup recovery pending; refresh the worktree list for the retained location and recovery SHA' };
      const row = (await this.candidates(repo)).find((r) => r.dir === dir);
      if (!row) return { removed: false, reason: 'Not a registered linked worktree' };
      if (pending.some((j) => j.repo === row.repo && j.branch === row.branch)) return { removed: false, reason: 'Cleanup recovery pending for this branch' };
      if (!row.owned && !explicit && !ended) return { removed: false, reason: 'Not an Agent Worlds worktree; explicit removal required' };
      const checked = await this.inspect(row, ended ? 'pushed' : 'merged', scan, dead);
      if (checked.reason) return { removed: false, reason: checked.reason };
      const made = ended ?? (await this.records()).find((r) => !r.removedAt && r.repo === row.repo && r.dir === dir);
      let quarantine: string | undefined;
      let staging: string | undefined;
      let journal: CleanupJournal | undefined;
      const restore = async () => {
        if (!quarantine) return;
        if (quarantine !== dir) {
          // git worktree move nests into an existing destination directory. Rename
          // instead: a racing nonempty replacement must never be overwritten.
          try { await lstat(dir); throw new Error('Original path is occupied'); }
          catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
          await rename(quarantine, dir);
          quarantine = dir;
          await syncDirectory(dirname(dir));
          await syncDirectory(dirname(journal!.quarantine));
          await this.opts.step?.('afterRollbackRename', dir);
        }
        await git(row.repo, 'worktree', 'repair', '--', dir);
        quarantine = undefined;
        if (journal) { await this.clearJournal(journal); journal = undefined; }
      };
      try {
        // These checks alone cannot protect ignored files written before removal.
        if (this.opts.liveDirs().some((d) => inside(d, dir)) || await processUse(dir, this.opts.procRoot) !== false
          || (await git(dir, 'ls-files', '-v')).split('\n').some((line) => /^[a-zS]/.test(line))
          || await heldByGitDir(dir, row.branch)
          || await hasUnsavedNotes(dir)
          || await unsaved(row.repo, dir, this.opts.disposable?.())
          || (await git(dir, 'rev-parse', 'HEAD')) !== row.head
          || (await git(dir, 'branch', '--show-current')) !== (row.branch ?? '')) return { removed: false, reason: 'Worktree changed during checks' };
        await this.opts.step?.('beforeQuarantine', dir);
        staging = await mkdtemp(join(dirname(dir), `.aw-removing-${basename(dir)}-`));
        const moved = join(staging, 'checkout');
        journal = { id: randomUUID(), repo: row.repo, dir, quarantine: moved, branch: row.branch ?? '', head: row.head, phase: 'checkout' };
        await this.saveJournal(journal);
        await gitFor(REMOVE_TIMEOUT_MS, row.repo, 'worktree', 'move', '--', dir, moved); // Same filesystem; NEVER --force.
        quarantine = moved;
        await this.opts.step?.('afterQuarantine', moved);
        // Writers using the original pathname can now only create a separate folder.
        // Handles that followed the move are detected by the full process scan.
        const final = await this.inspect({ ...row, dir: moved }, 'local');
        if (final.reason || this.opts.liveDirs().some((d) => inside(d, dir))
          || (await git(moved, 'rev-parse', 'HEAD')) !== row.head
          || (await git(moved, 'branch', '--show-current')) !== (row.branch ?? '')) {
          await restore();
          return { removed: false, reason: final.reason ?? 'Worktree changed during checks' };
        }
        await gitFor(REMOVE_TIMEOUT_MS, row.repo, 'worktree', 'remove', '--', moved); // NEVER --force
        quarantine = undefined;
        await this.markRemoved(journal);
        let note: string | null = null;
        let branchDeleted = false;
        let recoveryPending = false;
        try {
          // Atomic compare-and-delete: an external ref update must never lose its new commits.
          // An agent may have switched to a branch it did not make here (dev, a colleague's): that one is not ours to delete.
          if (!row.branch) note = 'Worktree removed; it was on no branch';
          else if (made && row.branch !== made.branch) note = `Worktree removed; local branch ${row.branch} kept`;
          else if ((await branchCheckouts(row.repo, row.branch!)).length) note = 'Worktree removed; local branch kept because it is checked out elsewhere';
          else {
            await this.opts.step?.('beforeBranchDelete', dir);
            journal.phase = 'branch';
            await this.saveJournal(journal);
            await git(row.repo, 'update-ref', '--no-deref', '-d', `refs/heads/${row.branch}`, row.head);
            branchDeleted = true;
            recoveryPending = true;
            await this.opts.step?.('afterBranchDelete', dir);
            // Git's ref lock does not lock worktree registration. If a checkout raced
            // the deletion (or cannot be inspected), restore create-only: never overwrite
            // a concurrent writer's ref, including a symbolic ref.
            let keepBranch = true;
            try {
              const running = await gitRunning(this.opts.procRoot);
              keepBranch = (await branchCheckouts(row.repo, row.branch!)).length > 0 || running !== false;
            }
            finally {
              if (keepBranch) await this.restoreBranch(journal);
            }
            recoveryPending = false;
            if (keepBranch) {
              branchDeleted = false;
              note = 'Worktree removed; local branch kept because another checkout or Git operation may use it';
            }
            if (branchDeleted) await git(row.repo, 'config', '--remove-section', `branch.${row.branch}`).catch((e) => { if (!/no such section/i.test(e.stderr ?? '')) throw e; });
          }
        } catch {
          note = recoveryPending
            ? `Worktree removed; could not verify or restore local branch ${row.branch} at ${row.head}; inspect the branch before continuing`
            : branchDeleted ? 'Worktree and local branch removed; could not clear local branch settings'
              : 'Worktree removed; local branch kept because its head changed or Git refused deletion';
        }
        if (!recoveryPending) { await this.clearJournal(journal); journal = undefined; }
        else {
          journal.reason = note ?? 'Cleanup recovery pending';
          await this.saveJournal(journal);
        }
        return { removed: true, reason: note };
      } catch {
        if (quarantine) {
          try { await restore(); }
          catch { return { removed: false, reason: `Worktree kept at ${quarantine}; original path could not be restored` }; }
        }
        return { removed: false, reason: 'Git refused cleanup; inspect the worktree and local branch' };
      } finally {
        if (staging) await rmdir(staging).catch(() => {});
      }
    });
  }
  /** `onResult` hears about each checkout as it is settled: a restart halfway must not lose what was already done. */
  async sweep(onResult?: (r: SweepResult) => void): Promise<SweepResult[]> {
    // Inventory is read-only. Automatic removal considers owned checkouts only, with fresh guards each time.
    const rows = await this.serial(async () => {
      const recovering = await this.journals();
      await this.reconcilePending();
      const pending = await this.journals();
      return (await this.candidates()).filter((r) => ![...recovering, ...pending].some((j) => j.repo === r.repo && (j.dir === r.dir || j.quarantine === r.dir || j.branch === r.branch)));
    });
    const results: SweepResult[] = [];
    // One look at the processes rules out the busy folders; a look per folder took 3 s each, 40 minutes a sweep.
    const scan = await scanProcesses(this.opts.procRoot);
    const now = this.opts.now?.() ?? Date.now(), dead = new Set<string>();
    for (const row of rows) {
      const asked = this.asked.get(row.dir);
      if (!row.owned || (asked?.head === row.head && now - asked.at < FORGE_RECHECK)) continue;
      const busy = this.opts.liveDirs().some((d) => inside(d, row.dir)) || await processUse(row.dir, this.opts.procRoot, scan);
      const result = { dir: row.dir, ...busy ? { removed: false, reason: IN_USE } : await this.remove(row.dir, false, { scan, repo: row.repo, dead }) };
      results.push(result);
      onResult?.(result);
    }
    return results;
  }
}
