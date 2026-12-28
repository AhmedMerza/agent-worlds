import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { rmSync, mkdirSync, writeFileSync, existsSync, symlinkSync, readFileSync, chmodSync, readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './fixtures.ts';
import { WorktreeCleanup, CLEANUP_DELAY, recordWorktree, processUse } from '../src/worktree-cleanup.ts';
import type { ForgeChange } from '../src/forge.ts';
import { Recovery } from '../src/recovery.ts';

const git = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
async function fixture(owned = true) {
  const root = tmp('aw-cleanup-'), repo = join(root, 'repo'), remote = join(root, 'remote.git'), home = join(root, 'home'), proc = join(root, 'proc');
  mkdirSync(repo); mkdirSync(proc);
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'test@example.com'); git(repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'file'), 'base'); writeFileSync(join(repo, '.gitignore'), 'ignored\n.aw/\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  git(root, 'init', '--bare', remote); git(repo, 'remote', 'add', 'origin', remote); git(repo, 'push', '-u', 'origin', 'main');
  const branch = owned ? 'aw/test' : 'manual/test', dir = join(`${repo}-worktrees`, owned ? 'aw-test' : 'manual-test');
  git(repo, 'worktree', 'add', '-b', branch, dir);
  writeFileSync(join(dir, 'file'), 'changed'); git(dir, 'commit', '-am', 'work'); git(dir, 'push', '-u', 'origin', branch);
  const head = git(dir, 'rev-parse', 'HEAD'), now = Date.now();
  let change: ForgeChange | null = { state: 'merged', headSha: head, mergedAt: new Date(now - CLEANUP_DELAY).toISOString(), url: 'https://example.com/pr/1' };
  let unavailable = false;
  const live: string[] = [], removed: string[] = [];
  const recovery = new Recovery(join(home, 'recoverable.json'));
  recovery.upsert({ id: 'old-session', agent: 'codex', cwd: dir, task: null, lastPrompt: null, updatedAt: now });
  const cleaner = new WorktreeCleanup({ home, repos: () => [repo], liveDirs: () => live, procRoot: proc, now: () => now,
    forge: async () => { if (unavailable) throw new Error('offline'); return change; }, onRemoved: (d) => { removed.push(d); recovery.dropFolder(d); } });
  return { root, repo, remote, home, proc, branch, dir, head, now, live, removed, cleaner, recovery,
    change: (c: Partial<ForgeChange>) => { change = { ...change!, ...c }; }, offline: () => { unavailable = true; } };
}

test('merged at identical SHA for three days: removes owned checkout, local branch and resume entries; remote stays', async () => {
  const f = await fixture();
  assert.deepEqual(await f.cleaner.sweep(), [{ dir: f.dir, removed: true, reason: null }]);
  assert.equal(existsSync(f.dir), false);
  assert.equal(git(f.repo, 'branch', '--list', f.branch), '');
  assert.equal(git(f.repo, 'ls-remote', '--heads', 'origin', `refs/heads/${f.branch}`).split(/\s/)[0], f.head);
  assert.deepEqual(f.recovery.list(), []); assert.deepEqual(f.removed, [f.dir]);
});

const keeps: [string, (f: Awaited<ReturnType<typeof fixture>>) => void | Promise<void>][] = [
  ['assume-unchanged tracked file', (f) => { git(f.dir, 'update-index', '--assume-unchanged', 'file'); writeFileSync(join(f.dir, 'file'), 'hidden changes'); }],
  ['skip-worktree tracked file', (f) => { git(f.dir, 'update-index', '--skip-worktree', 'file'); writeFileSync(join(f.dir, 'file'), 'hidden changes'); }],
  ['process scan unavailable', (f) => { rmSync(f.proc, { recursive: true }); }],
  ['dirty tracked file', (f) => { writeFileSync(join(f.dir, 'file'), 'unsaved'); }],
  ['untracked file', (f) => { writeFileSync(join(f.dir, 'new-file'), 'unsaved'); }],
  ['ignored file', (f) => { writeFileSync(join(f.dir, 'ignored'), 'secret'); }],
  ['run or handoff data', (f) => { mkdirSync(join(f.dir, '.aw')); writeFileSync(join(f.dir, '.aw', 'handoff.md'), 'notes'); }],
  ['unpushed commit', (f) => { writeFileSync(join(f.dir, 'file'), 'local'); git(f.dir, 'commit', '-am', 'local'); f.change({ headSha: git(f.dir, 'rev-parse', 'HEAD') }); }],
  ['merged at another SHA', (f) => { f.change({ headSha: git(f.repo, 'rev-parse', 'main') }); }],
  ['less than three days', (f) => { f.change({ mergedAt: new Date(f.now - CLEANUP_DELAY + 1).toISOString() }); }],
  ['invalid merge time', (f) => { f.change({ mergedAt: 'not-a-time' }); }],
  ['unmerged request', (f) => { f.change({ state: 'open' }); }],
  ['forge unreachable', (f) => { f.offline(); }],
  ['remote unreachable', (f) => { git(f.repo, 'remote', 'set-url', 'origin', join(f.root, 'absent.git')); }],
  ['live managed session or run', (f) => { f.live.push(join(f.dir, 'subfolder')); }],
  ['live process cwd', (f) => { mkdirSync(join(f.proc, '123')); symlinkSync(f.dir, join(f.proc, '123', 'cwd')); }],
];
for (const [name, mutate] of keeps) test(`keeps ${name} with real git`, async () => {
  const f = await fixture(); await mutate(f);
  const result = await f.cleaner.remove(f.dir);
  assert.equal(result.removed, false, result.reason ?? name);
  assert.ok(result.reason);
  if (['dirty tracked file', 'untracked file'].includes(name)) assert.equal(result.reason, 'Uncommitted or untracked files');
  if (name === 'ignored file') assert.equal(result.reason, 'Ignored files that may not be rebuildable: ignored');
  if (name === 'run or handoff data') assert.equal(result.reason, 'Run or handoff data in .aw/');
  if (name === 'live managed session or run' || name === 'live process cwd') assert.equal(result.reason, 'In use by a session, run or process');
  if (name === 'assume-unchanged tracked file' || name === 'skip-worktree tracked file') assert.equal(result.reason, 'Tracked files hide changes from Git status');
  if (name === 'process scan unavailable') assert.equal(result.reason, 'Cannot verify running processes');
  assert.ok(existsSync(f.dir));
  assert.equal(git(f.repo, 'branch', '--list', f.branch).includes(f.branch), true);
  assert.equal(f.recovery.list().length, 1);
});

test('non-AW worktrees: read-only list and automatic sweep never remove; explicit click uses all safety checks', async () => {
  const f = await fixture(false);
  const rows = await f.cleaner.list(); assert.equal(rows.length, 1); assert.equal(rows[0].owned, false); assert.ok(rows[0].bytes! > 0); assert.equal(rows[0].live, false);
  assert.deepEqual(await f.cleaner.sweep(), []); assert.equal((await f.cleaner.remove(f.dir)).removed, false); assert.ok(existsSync(f.dir));
  writeFileSync(join(f.dir, 'ignored'), 'secret'); assert.equal((await f.cleaner.remove(f.dir, true)).removed, false);
});
test('explicit removal of safe non-AW worktree', async () => { const f = await fixture(false); assert.equal((await f.cleaner.remove(f.dir, true)).removed, true); });
test('both legacy path AND aw branch required for automatic ownership', async () => {
  const f = await fixture(); git(f.dir, 'branch', '-m', 'manual/renamed');
  assert.equal((await f.cleaner.list())[0].owned, false); assert.deepEqual(await f.cleaner.sweep(), []); assert.ok(existsSync(f.dir));
});
test('creation record proves ownership outside legacy naming, preserves base SHA, and records removal', async () => {
  const f = await fixture(false);
  await recordWorktree(f.home, { session: 'terminal-1', repo: f.repo, dir: f.dir, branch: f.branch, baseSha: git(f.repo, 'rev-parse', 'main'), createdAt: f.now });
  assert.equal((await f.cleaner.list())[0].owned, true);
  assert.equal((await f.cleaner.sweep())[0].removed, true);
  const record = JSON.parse(readFileSync(join(f.home, 'worktrees', 'terminal-1.json'), 'utf8'));
  assert.equal(record.removedAt, f.now); assert.equal(record.baseSha, git(f.repo, 'rev-parse', 'main'));
});
test('missing proc directory is unknown', async () => { assert.equal(await processUse('/tmp/anything', '/does-not-exist-aw-120'), null); });
test('real child with cwd in checkout blocks removal', async () => {
  const f = await fixture(); const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: f.dir, stdio: 'ignore' });
  try { assert.equal(await processUse(f.dir), true); } finally { child.kill(); await new Promise((r) => child.once('exit', r)); }
});

test('list performs no forge or remote reads and never removes', async () => {
  const f = await fixture();
  const cleaner = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc,
    forge: async () => { throw new Error('list must not call forge'); } });
  const rows = await cleaner.list(f.repo); assert.equal(rows[0].reason, null); assert.ok(existsSync(f.dir));
  assert.deepEqual(await cleaner.list('/not-configured'), []);
});

test('merged identical SHA with source branch deleted: removes checkout and local branch', async () => {
  const f = await fixture(); git(f.repo, 'push', 'origin', '--delete', f.branch);
  assert.equal((await f.cleaner.remove(f.dir)).removed, true);
  assert.equal(existsSync(f.dir), false); assert.equal(git(f.repo, 'branch', '--list', f.branch), '');
});

test('server inventory, explicit confirmation, live session protection, removed-folder history and recovery pruning', async () => {
  const { startServer } = await import('../src/server.ts');
  const { parseConfig } = await import('../src/config.ts');
  const f = await fixture(false), token = 'cleanup-test-token', logs = join(f.home, 'logs');
  mkdirSync(logs, { recursive: true });
  const project = join(logs, f.dir.replace(/[^a-zA-Z0-9]/g, '-')); mkdirSync(project);
  writeFileSync(join(project, 'session-gone.jsonl'), JSON.stringify({ session_id: 'session-gone', cwd: f.dir, type: 'last-prompt', lastPrompt: 'past work' }) + '\n');
  new Recovery(join(f.home, 'recovery.json')).upsert({ id: 'session-gone', agent: 'codex', cwd: f.dir, task: null, lastPrompt: null, updatedAt: f.now });
  await recordWorktree(f.home, { session: 'startup-test', repo: f.repo, dir: f.dir, branch: f.branch, baseSha: f.head, createdAt: f.now });
  crashCleanup(f, 'afterQuarantine');
  assert.equal(existsSync(f.dir), false);
  const app = startServer({ ...parseConfig({ worlds: [{ id: 'test', repos: [f.repo] }], claudeProjectsDir: logs, disposableFiles: ['junk'] }), port: 0 }, token, {
    home: f.home, procRoot: f.proc, tmuxPanes: async () => new Map(),
    deps: { repoInfo: async () => ({ repo: f.repo, branch: f.branch, worktree: true }), tmuxSessionOf: async () => 'aw-test-120-mocked' },
    cleanupForge: async () => ({ state: 'merged', headSha: f.head, mergedAt: new Date(f.now - CLEANUP_DELAY - 1000).toISOString(), url: 'https://example.com/pr/1' }),
  });
  await app.listen();
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const headers = { 'x-aw-token': token, 'content-type': 'application/json' };
  const get = (path: string) => fetch(base + path, { headers });
  const remove = (body: unknown) => fetch(base + '/api/worktrees/remove', { method: 'POST', headers, body: JSON.stringify(body) });
  try {
    assert.equal(existsSync(f.dir), true, 'listen must reconcile before serving any inventory request');
    assert.equal((await fetch(base + '/api/worktrees')).status, 401);
    assert.equal((await (await get('/api/worktrees')).json() as any).worktrees.length, 1);
    assert.ok(existsSync(f.dir)); assert.equal((await remove({ dir: f.dir })).status, 400);
    assert.equal((await remove({ dir: f.repo, confirm: true })).status, 409);
    assert.equal((await (await get('/api/history?repo=' + encodeURIComponent(f.repo))).json() as any).sessions.length, 1);
    await app.store.handle({ session_id: 'session-live', hook_event_name: 'SessionStart', cwd: f.dir }, '%120');
    assert.equal((await remove({ dir: f.dir, confirm: true })).status, 409);
    app.store.remove(app.store.sessions.get('session-live')!);
    await app.store.handle({ session_id: 'session-hook-only', hook_event_name: 'SessionStart', cwd: f.dir }, null);
    assert.equal((await remove({ dir: f.dir, confirm: true })).status, 409, 'a live hook-only session needs no tmux pane to protect its folder');
    app.store.remove(app.store.sessions.get('session-hook-only')!);
    writeFileSync(join(f.repo, '.git', 'info', 'exclude'), 'junk\n'); writeFileSync(join(f.dir, 'junk'), 'x'); // may go: named in disposableFiles
    assert.equal((await remove({ dir: f.dir, confirm: true })).status, 200);
    assert.deepEqual((await (await get('/api/history?repo=' + encodeURIComponent(f.repo))).json() as any).sessions, []);
    assert.deepEqual(new Recovery(join(f.home, 'recovery.json')).list(), []);
    assert.equal((await remove({ dir: f.dir, confirm: true })).status, 409);
  } finally { await app.close(); }
});

test('the server cleans up by itself soon after a start, without waiting an hour', async (t) => {
  const { startServer } = await import('../src/server.ts');
  const { parseConfig } = await import('../src/config.ts');
  const f = await fixture(), logs = join(f.home, 'logs'), lines: string[] = [];
  mkdirSync(logs, { recursive: true });
  t.mock.method(console, 'warn', (...a: unknown[]) => { lines.push(a.join(' ')); });
  const app = startServer({ ...parseConfig({ worlds: [{ id: 'test', repos: [f.repo] }], claudeProjectsDir: logs }), port: 0 }, 'cleanup-timer-token', {
    home: f.home, procRoot: f.proc, tmuxPanes: async () => new Map(), cleanupFirstMs: 50,
    deps: { repoInfo: async () => ({ repo: f.repo, branch: f.branch, worktree: true }), tmuxSessionOf: async () => null },
    cleanupForge: async () => ({ state: 'merged', headSha: f.head, mergedAt: new Date(f.now - CLEANUP_DELAY - 1000).toISOString(), url: 'https://example.com/pr/1' }),
  });
  await app.listen();
  try {
    const done = () => lines.some((l) => l.includes('cleanup finished: 1 removed, 0 kept'));
    for (const end = Date.now() + 20_000; !done() && Date.now() < end;) await new Promise((ok) => setTimeout(ok, 50));
    assert.ok(done(), lines.join('\n')); assert.equal(existsSync(f.dir), false);
  } finally { await app.close(); }
});

test('a sweep reports each checkout as it is settled, not at the end', async () => {
  const f = await fixture(), second = join(`${f.repo}-worktrees`, 'aw-second');
  git(f.repo, 'worktree', 'add', '-b', 'aw/second', second); writeFileSync(join(second, 'new'), 'x');
  const seen: string[] = [];
  const all = await f.cleaner.sweep((r) => { seen.push(r.dir); if (r.dir === f.dir) f.live.push(second); });
  assert.deepEqual(seen, all.map((r) => r.dir)); assert.equal(all.length, 2);
  assert.equal(all.find((r) => r.dir === second)!.reason, 'In use by a session, run or process', 'the second was settled after the first was reported');
});

test('changes made while forge checks run are rechecked before removal', async () => {
  const f = await fixture();
  const cleaner = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc,
    forge: async () => { writeFileSync(join(f.dir, 'ignored'), 'new secret'); return { state: 'merged', headSha: f.head, mergedAt: new Date(f.now - CLEANUP_DELAY - 1000).toISOString(), url: 'https://example.com/pr/1' }; } });
  assert.equal((await cleaner.remove(f.dir)).removed, false); assert.ok(existsSync(join(f.dir, 'ignored')));
});

test('branch advancing between inspection and deletion is kept by atomic expected-SHA delete', async () => {
  const f = await fixture(), next = git(f.repo, 'rev-parse', 'main');
  const cleaner = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc,
    forge: async () => ({ state: 'merged', headSha: f.head, mergedAt: new Date(f.now - CLEANUP_DELAY - 1000).toISOString(), url: 'https://example.com/pr/1' }),
    onRemoved: () => { git(f.repo, 'update-ref', `refs/heads/${f.branch}`, next, f.head); },
  });
  const result = await cleaner.remove(f.dir);
  assert.equal(result.removed, true); assert.match(result.reason!, /local branch kept/);
  assert.equal(git(f.repo, 'rev-parse', `refs/heads/${f.branch}`), next);
});

test('hidden tracked changes introduced during merge verification are kept', async () => {
  const f = await fixture();
  const cleaner = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc,
    forge: async () => { git(f.dir, 'update-index', '--assume-unchanged', 'file'); writeFileSync(join(f.dir, 'file'), 'hidden while checking'); return { state: 'merged', headSha: f.head, mergedAt: new Date(f.now - CLEANUP_DELAY - 1000).toISOString(), url: 'https://example.com/pr/1' }; } });
  assert.equal((await cleaner.remove(f.dir)).removed, false); assert.equal(readFileSync(join(f.dir, 'file'), 'utf8'), 'hidden while checking');
});

test('duplicate checkout of same branch keeps both folders and the branch', async () => {
  const f = await fixture(), other = join(f.root, 'second-checkout');
  git(f.repo, 'worktree', 'add', '--force', other, f.branch);
  assert.equal((await f.cleaner.remove(f.dir)).removed, false);
  assert.ok(existsSync(f.dir)); assert.equal(git(other, 'rev-parse', 'HEAD'), f.head);
});

test('new checkout attached after folder removal keeps the local branch', async () => {
  const f = await fixture(), other = join(f.root, 'new-checkout');
  const cleaner = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc,
    forge: async () => ({ state: 'merged', headSha: f.head, mergedAt: new Date(f.now - CLEANUP_DELAY - 1000).toISOString(), url: 'https://example.com/pr/1' }),
    onRemoved: () => { git(f.repo, 'worktree', 'add', other, f.branch); } });
  const result = await cleaner.remove(f.dir);
  assert.equal(result.removed, true); assert.match(result.reason!, /checked out elsewhere/);
  assert.equal(git(other, 'rev-parse', 'HEAD'), f.head);
});

test('symbolic ref retargeted after folder removal never deletes the primary branch', async () => {
  const f = await fixture();
  git(f.repo, 'update-ref', 'refs/heads/main', f.head);
  const cleaner = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc,
    forge: async () => ({ state: 'merged', headSha: f.head, mergedAt: new Date(f.now - CLEANUP_DELAY - 1000).toISOString(), url: 'https://example.com/pr/1' }),
    onRemoved: () => { git(f.repo, 'symbolic-ref', `refs/heads/${f.branch}`, 'refs/heads/main'); } });
  assert.equal((await cleaner.remove(f.dir)).removed, true);
  assert.equal(git(f.repo, 'branch', '--list', 'main').includes('main'), true, 'deletion must not dereference a concurrently retargeted branch');
});

// Every fixture uses a temporary real Git repository. The injected steps place writes
// exactly between the relevant safety check and destructive Git operation.
function racingCleaner(f: Awaited<ReturnType<typeof fixture>>, step: NonNullable<ConstructorParameters<typeof WorktreeCleanup>[0]['step']>) {
  return new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => f.live, procRoot: f.proc,
    forge: async () => ({ state: 'merged', headSha: f.head, mergedAt: new Date(f.now - CLEANUP_DELAY - 1000).toISOString(), url: 'https://example.com/pr/1' }), step });
}

test('P1 process: open file outside cwd keeps real Git worktree', async () => {
  const f = await fixture();
  const child = spawn(process.execPath, ['-e', "require('fs').openSync(process.argv[1], 'r'); process.stdout.write('ready'); setInterval(() => {}, 1000)", join(f.dir, 'file')], { cwd: f.root, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise<void>((resolve, reject) => { child.stdout.once('data', () => resolve()); child.once('error', reject); child.once('exit', () => reject(new Error('child exited before ready'))); });
    symlinkSync(`/proc/${child.pid}`, join(f.proc, String(child.pid)));
    assert.equal(await processUse(f.dir, f.proc), true, 'an open fd counts even though cwd is outside');
    assert.equal((await f.cleaner.remove(f.dir)).removed, false);
    assert.equal(readFileSync(join(f.dir, 'file'), 'utf8'), 'changed');
  } finally { child.kill(); await new Promise((r) => child.once('exit', r)); }
});

for (const source of ['maps', 'exe', 'root', 'unreadable'] as const) test(`P1 process: ${source} keeps real Git worktree`, async () => {
  const f = await fixture(), pid = join(f.proc, '123'); mkdirSync(pid); mkdirSync(join(pid, 'fd'));
  for (const link of ['cwd', 'exe', 'root']) symlinkSync(source === link ? join(f.dir, 'file') : f.root, join(pid, link));
  if (source === 'unreadable') mkdirSync(join(pid, 'maps')); // a read error that is not a refusal
  else writeFileSync(join(pid, 'maps'), source === 'maps' ? `1000-2000 r--p 00000000 00:00 1 ${join(f.dir, 'file')}\n` : '');
  assert.equal(await processUse(f.dir, f.proc), source === 'unreadable' ? null : true);
  assert.equal((await f.cleaner.remove(f.dir)).removed, false);
  assert.ok(existsSync(f.dir));
});

for (const name of ['ignored', '.aw/handoff.md']) test(`P1 quarantine: late ${name} survives real Git removal race`, async () => {
  const f = await fixture(); let reached = false;
  const cleaner = racingCleaner(f, (step) => {
    if (step !== 'beforeQuarantine') return;
    reached = true;
    if (name.startsWith('.aw/')) mkdirSync(join(f.dir, '.aw'));
    writeFileSync(join(f.dir, name), 'late private data');
  });
  const result = await cleaner.remove(f.dir);
  assert.equal(reached, true); assert.equal(result.removed, false);
  assert.equal(readFileSync(join(f.dir, name), 'utf8'), 'late private data');
  assert.equal(git(f.dir, 'rev-parse', '--show-toplevel'), f.dir);
  assert.equal(git(f.repo, 'rev-parse', f.branch), f.head);
});

test('P1 quarantine: writes to old pathname after move are never removed', async () => {
  const f = await fixture(); let reached = false;
  const cleaner = racingCleaner(f, (step) => {
    if (step !== 'afterQuarantine') return;
    reached = true; mkdirSync(f.dir, { recursive: true }); writeFileSync(join(f.dir, 'ignored'), 'new folder data');
  });
  assert.equal((await cleaner.remove(f.dir)).removed, true); assert.equal(reached, true);
  assert.equal(existsSync(join(f.dir, 'ignored')), true, 'replacement folder data must survive');
  assert.equal(readFileSync(join(f.dir, 'ignored'), 'utf8'), 'new folder data');
});

test('P1 quarantine: failed restoration keeps moved data and names its location', async () => {
  const f = await fixture(); let moved = '';
  const cleaner = racingCleaner(f, (step, dir) => {
    if (step !== 'afterQuarantine') return;
    moved = dir; writeFileSync(join(dir, 'ignored'), 'quarantined data');
    mkdirSync(f.dir); writeFileSync(join(f.dir, 'ignored'), 'new path data');
  });
  const result = await cleaner.remove(f.dir);
  assert.equal(result.removed, false); assert.ok(result.reason?.includes(moved));
  assert.equal(readFileSync(join(moved, 'ignored'), 'utf8'), 'quarantined data');
  assert.equal(readFileSync(join(f.dir, 'ignored'), 'utf8'), 'new path data');
  assert.equal(git(moved, 'rev-parse', 'HEAD'), f.head);
});

test('P1 branch: checkout between snapshot and ref deletion restores branch create-only', async () => {
  const f = await fixture(), other = join(f.root, 'racing-checkout'); let reached = false;
  git(f.repo, 'config', `branch.${f.branch}.description`, 'keep branch settings');
  const cleaner = racingCleaner(f, (step) => {
    if (step !== 'beforeBranchDelete') return;
    reached = true; git(f.repo, 'worktree', 'add', other, f.branch);
  });
  const result = await cleaner.remove(f.dir);
  assert.equal(result.removed, true); assert.equal(reached, true);
  assert.equal(git(f.repo, 'branch', '--list', f.branch).includes(f.branch), true, 'checked-out branch must still exist');
  assert.equal(git(other, 'rev-parse', 'HEAD'), f.head);
  assert.match(result.reason!, /local branch kept/);
  assert.equal(git(f.repo, 'config', `branch.${f.branch}.description`), 'keep branch settings');
});

test('P1 process: handle opened after initial checks follows quarantine and blocks deletion', async () => {
  const f = await fixture(); let child: ReturnType<typeof spawn> | undefined;
  const cleaner = racingCleaner(f, async (step) => {
    if (step !== 'beforeQuarantine') return;
    child = spawn(process.execPath, ['-e', "require('fs').openSync(process.argv[1], 'r'); process.stdout.write('ready'); setInterval(() => {}, 1000)", join(f.dir, 'file')], { cwd: f.root, stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((resolve, reject) => { child!.stdout!.once('data', () => resolve()); child!.once('error', reject); child!.once('exit', () => reject(new Error('child exited before ready'))); });
    symlinkSync(`/proc/${child.pid}`, join(f.proc, String(child.pid)));
  });
  try {
    const result = await cleaner.remove(f.dir);
    assert.equal(result.removed, false); assert.match(result.reason!, /In use/);
    assert.equal(readFileSync(join(f.dir, 'file'), 'utf8'), 'changed');
    assert.equal(git(f.dir, 'rev-parse', '--show-toplevel'), f.dir);
  } finally { if (child) { child.kill(); await new Promise((r) => child!.once('exit', r)); } }
});


test('P1 branch: in-flight Git operation after snapshot keeps ref', async () => {
  const f = await fixture(); let child: ReturnType<typeof spawn> | undefined;
  const cleaner = racingCleaner(f, async (step) => {
    if (step !== 'beforeBranchDelete') return;
    child = spawn('git', ['-C', f.repo, 'hash-object', '--stdin'], { stdio: ['pipe', 'ignore', 'ignore'] });
    await new Promise<void>((resolve, reject) => { child!.once('spawn', resolve); child!.once('error', reject); });
    symlinkSync(`/proc/${child.pid}`, join(f.proc, String(child.pid)));
  });
  try {
    const result = await cleaner.remove(f.dir);
    assert.equal(result.removed, true);
    assert.equal(git(f.repo, 'branch', '--list', f.branch).includes(f.branch), true, 'in-flight Git operation must retain its branch');
    assert.match(result.reason!, /local branch kept/);
  } finally { if (child) { child.kill(); await new Promise((r) => child!.once('exit', r)); } }
});

test('P1 branch: failed create-only restore stays journaled and retries on fresh reconcile', async () => {
  const f = await fixture(), other = join(f.root, 'recovery-checkout');
  const hook = join(f.repo, '.git', 'hooks', 'reference-transaction');
  writeFileSync(hook, `#!/bin/sh
if [ "$1" = prepared ]; then
  while read old new ref; do
    if [ "$old" = 0000000000000000000000000000000000000000 ] && [ "$ref" = refs/heads/${f.branch} ]; then exit 1; fi
  done
fi
exit 0
`); chmodSync(hook, 0o755);
  const cleaner = racingCleaner(f, (step) => {
    if (step === 'beforeBranchDelete') git(f.repo, 'worktree', 'add', other, f.branch);
  });
  const result = await cleaner.remove(f.dir);
  assert.equal(result.removed, true);
  assert.equal(git(f.repo, 'branch', '--list', f.branch), '');
  assert.ok(result.reason?.includes(`could not verify or restore local branch ${f.branch} at ${f.head}`));
  assert.doesNotMatch(result.reason!, /branch kept/);
  assert.equal(readdirSync(join(f.home, 'worktree-cleanup')).filter((n) => n.endsWith('.json')).length, 1);
  const pending = await cleaner.list();
  assert.ok(pending.some((r) => r.reason?.includes(f.head)), 'failed retry must remain visible even though the original checkout is gone');
  rmSync(hook);
  const fresh = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc, now: () => f.now + 3600_000 });
  await fresh.reconcile();
  assert.ok(git(f.repo, 'branch', '--list', f.branch).includes(f.branch), 'pending restoration must recreate the ref');
  assert.equal(git(other, 'rev-parse', 'HEAD'), f.head);
  assert.equal(readdirSync(join(f.home, 'worktree-cleanup')).length, 0);
});

test('P1 branch: initializing real Git checkout before symbolic HEAD keeps ref', async (t) => {
  const f = await fixture(), other = join(f.root, 'initializing-checkout');
  const ready = join(f.root, 'hook-ready'), release = join(f.root, 'hook-release');
  const hook = join(f.repo, '.git', 'hooks', 'reference-transaction');
  writeFileSync(hook, `#!${process.execPath}
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
if (process.argv[2] === 'prepared' && input.includes(${JSON.stringify(`ref:refs/heads/${f.branch} HEAD`)})) {
  fs.writeFileSync(${JSON.stringify(ready)}, String(process.ppid));
  const timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) clearInterval(timer); }, 10);
}
`); chmodSync(hook, 0o755);
  let child: ReturnType<typeof spawn> | undefined, done: Promise<number | null> | undefined, supported = true;
  const cleaner = racingCleaner(f, async (step) => {
    if (step !== 'beforeBranchDelete') return;
    child = spawn('git', ['-C', f.repo, 'worktree', 'add', other, f.branch], { stdio: 'ignore' });
    done = new Promise((resolve, reject) => { child!.once('exit', resolve); child!.once('error', reject); });
    const deadline = Date.now() + 10_000;
    while (!existsSync(ready)) {
      if (child.exitCode !== null) { supported = false; return; }
      assert.ok(Date.now() < deadline, 'Git HEAD transaction hook did not become ready');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // No synthetic process is listed: this isolates the initializing-checkout guard.
    assert.match(git(f.repo, 'worktree', 'list', '--porcelain'), /locked initializing/);
  });
  try {
    const result = await cleaner.remove(f.dir);
    if (!supported) { t.skip('Git does not expose symbolic HEAD reference-transaction hooks'); return; }
    assert.equal(result.removed, true);
    assert.equal(git(f.repo, 'branch', '--list', f.branch).includes(f.branch), true, 'initializing checkout must retain its branch');
    assert.match(result.reason!, /local branch kept/);
  } finally {
    writeFileSync(release, 'continue');
    if (done) assert.equal(await done, 0);
  }
  assert.equal(git(other, 'rev-parse', 'HEAD'), f.head);
});

// SIGKILL bypasses catch/finally: these are process deaths, not recoverable exceptions.
for (const packed of [false, true]) test(`P1 crash journal: surviving ref deletion stays pending (${packed ? 'packed' : 'loose'} refs)`, async () => {
  const f = await fixture(), other = join(f.root, 'racing-checkout');
  if (packed) git(f.repo, 'pack-refs', '--all', '--prune');
  const ready = join(f.root, 'delete-ready'), release = join(f.root, 'delete-release'), committed = join(f.root, 'delete-committed');
  const hook = join(f.repo, '.git', 'hooks', 'reference-transaction');
  writeFileSync(hook, `#!${process.execPath}
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
if (input.includes(${JSON.stringify(`${f.head} ${'0'.repeat(40)} refs/heads/${f.branch}`)})) {
  if (process.argv[2] === 'prepared') {
    fs.writeFileSync(${JSON.stringify(ready)}, String(process.ppid));
    const timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) clearInterval(timer); }, 10);
  }
  if (process.argv[2] === 'committed') fs.writeFileSync(${JSON.stringify(committed)}, 'done');
}
`); chmodSync(hook, 0o755);
  const script = join(f.root, 'surviving-delete.ts');
  writeFileSync(script, `
import { WorktreeCleanup } from ${JSON.stringify(new URL('../src/worktree-cleanup.ts', import.meta.url).href)};
import { execFileSync } from 'node:child_process';
const f = ${JSON.stringify({ home: f.home, repo: f.repo, proc: f.proc, dir: f.dir, branch: f.branch, head: f.head, now: f.now, other })};
await new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc,
  forge: async () => ({ state: 'merged', headSha: f.head, mergedAt: new Date(f.now - ${CLEANUP_DELAY} - 1000).toISOString(), url: 'https://example.com/pr/1' }),
  step: (step) => { if (step === 'beforeBranchDelete') execFileSync('git', ['-C', f.repo, 'worktree', 'add', f.other, f.branch]); },
}).remove(f.dir);
`);
  const child = spawn(process.execPath, [script], { stdio: 'ignore' });
  const exited = new Promise<NodeJS.Signals | null>((resolve, reject) => { child.once('exit', (_, signal) => resolve(signal)); child.once('error', reject); });
  const waitFor = async (predicate: () => boolean, message: string) => {
    const deadline = Date.now() + 10_000;
    while (!predicate()) { assert.ok(Date.now() < deadline, message); await new Promise((r) => setTimeout(r, 10)); }
  };
  const journals = () => readdirSync(join(f.home, 'worktree-cleanup')).filter((name) => name.endsWith('.json'));
  let now = f.now;
  const fresh = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc, now: () => now });
  try {
    await waitFor(() => existsSync(ready), 'deletion did not reach its prepared hook');
    assert.ok(existsSync(join(f.repo, '.git', 'refs', 'heads', f.branch + '.lock')));
    child.kill('SIGKILL'); // Only Node dies; its Git child remains paused with the ref lock.
    assert.equal(await exited, 'SIGKILL');
    assert.equal(git(f.repo, 'rev-parse', f.branch), f.head, 'the locked deletion still exposes the old ref');
    await fresh.reconcile();
    assert.equal(journals().length, 1, 'a surviving writer must keep branch recovery journaled');
    const pending = (await fresh.list()).find((row) => row.branch === f.branch)!;
    assert.ok(pending.reason?.includes(f.branch));
    assert.ok(pending.reason?.includes(f.head), 'pending inventory must name the recovery SHA');
    const journal = JSON.parse(readFileSync(join(f.home, 'worktree-cleanup', journals()[0]), 'utf8'));
    assert.equal(journal.retries, 1); assert.ok(journal.retryAt > now);
    writeFileSync(release, 'continue');
    await waitFor(() => existsSync(committed) && git(f.repo, 'branch', '--list', f.branch) === '', 'surviving Git child did not finish deletion');
    assert.match(git(f.repo, 'worktree', 'list', '--porcelain'), /HEAD 0{40}/, 'racing checkout now has a missing ref');
    await fresh.reconcile();
    assert.equal(journals().length, 1, 'backoff must retain the journal until retry');
    now = journal.retryAt;
    await fresh.reconcile();
    assert.equal(git(f.repo, 'rev-parse', f.branch), f.head);
    assert.equal(git(other, 'rev-parse', 'HEAD'), f.head);
    assert.deepEqual(journals(), []);
  } finally {
    writeFileSync(release, 'continue');
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    if (existsSync(ready)) await waitFor(() => existsSync(committed), 'paused Git child did not exit its hook');
  }
});

function crashCleanup(f: Awaited<ReturnType<typeof fixture>>, at: string, occupied = false) {
  const script = join(f.root, 'crash.ts');
  writeFileSync(script, `
import { WorktreeCleanup, CLEANUP_DELAY } from ${JSON.stringify(new URL('../src/worktree-cleanup.ts', import.meta.url).href)};
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const f = ${JSON.stringify({ home: f.home, repo: f.repo, dir: f.dir, proc: f.proc, head: f.head, branch: f.branch, now: f.now, root: f.root })};
const cleaner = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc,
  forge: async () => ({ state: 'merged', headSha: f.head, mergedAt: new Date(f.now - CLEANUP_DELAY - 1000).toISOString(), url: 'https://example.com/pr/1' }),
  step: (step, dir) => {
    if (step === 'afterQuarantine' && ${JSON.stringify(at)} === 'afterRollbackRename') writeFileSync(join(dir, 'ignored'), 'late crash data');
    if (step === 'beforeBranchDelete' && ${JSON.stringify(at)} === 'afterBranchDelete') execFileSync('git', ['-C', f.repo, 'worktree', 'add', join(f.root, 'racing-checkout'), f.branch]);
    if (step === ${JSON.stringify(at)}) {
      if (${occupied} && step === 'afterQuarantine') { mkdirSync(f.dir); writeFileSync(join(f.dir, 'ignored'), 'replacement data'); }
      process.kill(process.pid, 'SIGKILL');
    }
  },
});
await cleaner.remove(f.dir);
throw new Error('crash point was not reached');
`);
  const child = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(child.signal, 'SIGKILL', child.stderr);
}

for (const at of ['afterQuarantine', 'afterRollbackRename', 'afterBranchDelete']) test(`P1 crash journal: ${at} recovers on a fresh instance`, async () => {
  const f = await fixture();
  crashCleanup(f, at);
  await f.cleaner.reconcile();
  if (at === 'afterBranchDelete') {
    assert.ok(git(f.repo, 'branch', '--list', f.branch).includes(f.branch), 'crashed deletion must recreate the checked-out branch');
    assert.equal(git(join(f.root, 'racing-checkout'), 'rev-parse', 'HEAD'), f.head);
    assert.equal(existsSync(f.dir), false);
  } else {
    assert.equal(existsSync(f.dir), true, 'original checkout must be recovered after process death');
    assert.equal(git(f.dir, 'rev-parse', '--show-toplevel'), f.dir);
    assert.ok(git(f.repo, 'worktree', 'list', '--porcelain').includes(f.dir));
    assert.doesNotMatch(git(f.repo, 'worktree', 'list', '--porcelain'), /aw-removing/);
    if (at === 'afterRollbackRename') assert.equal(readFileSync(join(f.dir, 'ignored'), 'utf8'), 'late crash data');
  }
  assert.equal(git(f.repo, 'rev-parse', f.branch), f.head);
  assert.equal(readdirSync(join(f.home, 'worktree-cleanup')).length, 0);
});

test('P1 crash journal: occupied original path retains quarantine and persists visible recovery across restart', async () => {
  const f = await fixture();
  crashCleanup(f, 'afterQuarantine', true);
  const rows = await f.cleaner.list();
  const pending = rows.find((r) => r.reason?.includes('Cleanup recovery pending'))!;
  assert.ok(pending); assert.match(pending.dir, /aw-removing/); assert.equal(pending.owned, true);
  assert.ok(pending.reason?.includes(f.dir)); assert.ok(pending.reason?.includes(f.head));
  assert.equal(readFileSync(join(pending.dir, 'file'), 'utf8'), 'changed');
  assert.equal(readFileSync(join(f.dir, 'ignored'), 'utf8'), 'replacement data');
  const fresh = racingCleaner(f, () => {});
  assert.deepEqual(await fresh.sweep(), []);
  assert.ok((await fresh.list()).some((r) => r.dir === pending.dir && r.reason?.includes('occupied')));
  assert.equal((await fresh.remove(pending.dir, true)).removed, false);
});

test('the real /proc, with other users\' processes in it, can prove a folder idle', async () => {
  // The first version answered "unknown" for every folder on every real machine: root's processes are never readable.
  const f = await fixture();
  assert.equal(await processUse(f.dir), false);
});
test('a process that refuses to be read blocks only a folder its command line names', { skip: process.getuid?.() === 0 }, async () => {
  const f = await fixture(), pid = join(f.proc, '123'); mkdirSync(pid);
  writeFileSync(join(pid, 'maps'), ''); chmodSync(join(pid, 'maps'), 0);
  assert.equal(await processUse(f.dir, f.proc), false);
  writeFileSync(join(pid, 'cmdline'), `server\0${join(f.dir, 'file')}\0`);
  assert.equal(await processUse(f.dir, f.proc), true);
});
test('a process that ended mid-scan, or a zombie without links, is not unknown', async () => {
  const f = await fixture(); mkdirSync(join(f.proc, '123'));
  assert.equal(await processUse(f.dir, f.proc), false);
});

const ignore = (f: Awaited<ReturnType<typeof fixture>>) => writeFileSync(join(f.repo, '.git', 'info', 'exclude'), 'vendor\nbuild\nnode_modules\n.env\n*.g.dart\nsecrets/\nlocal.properties\n');
test('ignored files that an install or build remakes, and an unchanged copied .env, do not keep a merged checkout', async () => {
  const f = await fixture(); ignore(f);
  for (const d of ['vendor', 'app/build']) { mkdirSync(join(f.dir, d), { recursive: true }); writeFileSync(join(f.dir, d, 'made'), 'x'); }
  writeFileSync(join(f.dir, 'db.g.dart'), 'x'); writeFileSync(join(f.dir, 'local.properties'), 'sdk.dir=/sdk\nflutter.sdk=/flutter\n');
  mkdirSync(join(f.repo, 'node_modules')); writeFileSync(join(f.repo, 'node_modules', 'dep'), 'x'); symlinkSync(join(f.repo, 'node_modules'), join(f.dir, 'node_modules'));
  for (const d of [f.repo, f.dir]) writeFileSync(join(d, '.env'), 'KEY=1');
  assert.deepEqual(await f.cleaner.remove(f.dir), { removed: true, reason: null });
  assert.ok(existsSync(join(f.repo, 'node_modules', 'dep')), 'a linked folder in the main checkout survives');
  assert.ok(existsSync(join(f.repo, '.env')));
});
for (const [name, make, kept] of [
  ['an edited .env', (f) => { writeFileSync(join(f.repo, '.env'), 'KEY=1'); writeFileSync(join(f.dir, '.env'), 'KEY=2'); }, '.env'],
  ['a .env the main checkout lacks', (f) => { writeFileSync(join(f.dir, '.env'), 'KEY=2'); }, '.env'],
  ['a local.properties with a key in it', (f) => { writeFileSync(join(f.dir, 'local.properties'), 'sdk.dir=/sdk\nMAPS_KEY=1\n'); }, 'local.properties'],
  ['a file (not a folder) called build', (f) => { writeFileSync(join(f.dir, 'build'), 'notes'); }, 'build'],
  ['an unknown ignored folder', (f) => { mkdirSync(join(f.dir, 'secrets')); writeFileSync(join(f.dir, 'secrets', 'key'), 'x'); }, 'secrets/'],
] as [string, (f: Awaited<ReturnType<typeof fixture>>) => void, string][]) test(`keeps ${name}, merged or ended`, async () => {
  const f = await fixture(); ignore(f); make(f); await record(f);
  const reason = `Ignored files that may not be rebuildable: ${kept}`;
  assert.deepEqual(await f.cleaner.remove(f.dir), { removed: false, reason });
  assert.deepEqual(await f.cleaner.removeEnded(f.dir, [0]), { dir: f.dir, removed: false, reason });
  assert.ok(existsSync(join(f.dir, kept)));
});

// An ended session: no merge needed, but the remote must hold the commits now.
const record = (f: Awaited<ReturnType<typeof fixture>>) => recordWorktree(f.home, { session: 'ended', repo: f.repo, dir: f.dir, branch: f.branch, baseSha: git(f.repo, 'rev-parse', 'main'), createdAt: f.now });
test('ended: a pushed, unmerged checkout goes, from a subfolder too; the remote branch stays', async () => {
  const f = await fixture(); f.change({ state: 'open' }); await record(f);
  assert.deepEqual(await f.cleaner.removeEnded(join(f.dir, 'sub'), [0]), { dir: f.dir, removed: true, reason: null });
  assert.equal(existsSync(f.dir), false); assert.equal(git(f.repo, 'branch', '--list', f.branch), '');
  assert.match(git(f.repo, 'ls-remote', '--heads', 'origin', f.branch), new RegExp(f.head));
});
test('ended: a checkout Agent Worlds did not make is left alone', async () => {
  const f = await fixture(); assert.equal(await f.cleaner.removeEnded(f.dir, [0]), null); assert.ok(existsSync(f.dir));
});
test('ended: an unpushed commit keeps it', async () => {
  const f = await fixture(); f.change({ state: 'open' }); await record(f);
  writeFileSync(join(f.dir, 'file'), 'local'); git(f.dir, 'commit', '-am', 'local');
  assert.deepEqual(await f.cleaner.removeEnded(f.dir, [0]), { dir: f.dir, removed: false, reason: 'Its last commits were not found on any remote' });
  f.change({ state: 'merged' }); // merged, but at the commit before this one
  assert.equal((await f.cleaner.removeEnded(f.dir, [0]))!.removed, false);
  f.offline(); assert.equal((await f.cleaner.removeEnded(f.dir, [0]))!.reason, 'Its last commits were not found on any remote');
  assert.ok(existsSync(f.dir));
});
test('ended: a stale tracking ref is no proof; the deleted remote branch keeps it, unless it merged', async () => {
  const f = await fixture(); f.change({ state: 'closed' }); await record(f);
  git(f.remote, 'update-ref', '-d', `refs/heads/${f.branch}`);
  assert.match(git(f.repo, 'rev-parse', `refs/remotes/origin/${f.branch}`), /^[a-f0-9]{40}$/);
  assert.equal((await f.cleaner.removeEnded(f.dir, [0]))!.removed, false); assert.ok(existsSync(f.dir));
  f.change({ state: 'merged', mergedAt: new Date(f.now).toISOString() }); // merged a moment ago: no three-day wait
  assert.equal((await f.cleaner.removeEnded(f.dir, [0]))!.removed, true);
});
test('ended: no commits of its own, on a default branch that moved on since the last fetch', async () => {
  const f = await fixture(); f.offline(); await record(f);
  git(f.dir, 'reset', '--hard', 'main'); git(f.repo, 'push', 'origin', '--delete', f.branch);
  const other = join(f.root, 'other'); git(f.root, 'clone', '-q', '-b', 'main', f.remote, other);
  git(other, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '--allow-empty', '-m', 'later'); git(other, 'push', '-q', 'origin', 'main');
  assert.equal((await f.cleaner.removeEnded(f.dir, [0]))!.removed, true);
});
test('ended: a branch the agent switched to is kept, its checkout goes', async () => {
  const f = await fixture(); await record(f);
  git(f.dir, 'switch', '-c', 'dev'); git(f.dir, 'push', '-u', 'origin', 'dev');
  const r = (await f.cleaner.removeEnded(f.dir, [0]))!;
  assert.equal(r.removed, true); assert.match(r.reason!, /local branch dev kept/);
  assert.equal(git(f.repo, 'rev-parse', 'refs/heads/dev'), f.head); assert.equal(existsSync(f.dir), false);
});
test('ended: waits for the agent to quit, and keeps the checkout while something still runs in it', async () => {
  const f = await fixture(); await record(f);
  mkdirSync(join(f.proc, '123')); symlinkSync(f.dir, join(f.proc, '123', 'cwd'));
  assert.equal((await f.cleaner.removeEnded(f.dir, [0, 0]))!.reason, 'In use by a session, run or process');
  // The agent quits right after the first try saw it.
  const remove = f.cleaner.remove.bind(f.cleaner); let tries = 0;
  f.cleaner.remove = async (...a) => { const r = await remove(...a); if (++tries === 1) rmSync(join(f.proc, '123'), { recursive: true }); return r; };
  assert.deepEqual(await f.cleaner.removeEnded(f.dir, [0, 0, 0]), { dir: f.dir, removed: true, reason: null });
  assert.equal(tries, 2, 'stops at the first answer that is not "in use"');
});

for (const pushed of [true, false]) test(`End session ${pushed ? 'deletes a pushed' : 'keeps an unpushed'} worktree and says so`, { timeout: 60_000 }, async () => {
  const { startServer } = await import('../src/server.ts');
  const { parseConfig } = await import('../src/config.ts');
  const { WebSocket } = await import('ws');
  const f = await fixture(), token = 'ended-test-token', ended: string[] = []; await record(f);
  if (!pushed) { writeFileSync(join(f.dir, 'file'), 'local'); git(f.dir, 'commit', '-am', 'local'); }
  const app = startServer({ ...parseConfig({ worlds: [{ id: 'test', repos: [f.repo] }] }), port: 0 }, token, {
    home: f.home, procRoot: f.proc, tmuxPanes: async () => new Map(), endedWaits: [0], endPane: async (p) => { ended.push(p); return null; },
    deps: { repoInfo: async () => ({ repo: f.repo, branch: f.branch, worktree: true }), tmuxSessionOf: async () => 'aw-test-ended' },
    cleanupForge: async () => null,
  });
  await app.listen();
  const port = (app.server.address() as { port: number }).port;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`, { headers: { 'x-aw-token': token } });
  try {
    const toast = new Promise<string>((ok, fail) => { ws.on('error', fail); ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'toast') ok(m.text); }); });
    await new Promise((ok, fail) => { ws.once('open', ok); ws.once('error', fail); });
    await app.store.handle({ session_id: 'ends', hook_event_name: 'SessionStart', cwd: f.dir }, '%121');
    const res = await fetch(`http://127.0.0.1:${port}/api/sessions/ends/end`, { method: 'POST', headers: { 'x-aw-token': token, 'content-type': 'application/json' }, body: '{"force":true}' });
    assert.equal(res.status, 200); assert.deepEqual(ended, ['%121']);
    assert.match(await toast, pushed ? /^Deleted the worktree aw-test/ : /^Kept the worktree aw-test: /);
    assert.equal(existsSync(f.dir), !pushed);
  } finally { ws.terminate(); await app.close(); }
});

test('ended: a remote branch rewritten without the commit, or an unreachable remote, keeps it', async () => {
  const f = await fixture(); f.change({ state: 'open' }); await record(f);
  git(f.remote, 'update-ref', `refs/heads/${f.branch}`, git(f.repo, 'rev-parse', 'main'));
  assert.equal((await f.cleaner.removeEnded(f.dir, [0]))!.removed, false);
  git(f.remote, 'update-ref', `refs/heads/${f.branch}`, f.head);
  git(f.repo, 'fetch', '-q', 'origin'); // or no tracking ref holds the commit, and the remote is never asked
  git(f.repo, 'remote', 'set-url', 'origin', join(f.root, 'absent.git'));
  assert.equal((await f.cleaner.removeEnded(f.dir, [0]))!.removed, false); assert.ok(existsSync(f.dir));
});
test('ended: one unreachable remote does not hide the one that holds the commit', async () => {
  const f = await fixture(); f.change({ state: 'open' }); await record(f);
  git(f.repo, 'remote', 'add', 'zfork', f.remote); git(f.repo, 'fetch', '-q', 'zfork'); git(f.repo, 'remote', 'set-url', 'origin', join(f.root, 'absent.git'));
  assert.equal((await f.cleaner.removeEnded(f.dir, [0]))!.removed, true);
});
test('ended in a subfolder: a conversation resumable at the top of the worktree keeps it and its Resume offer', async () => {
  const f = await fixture(); await record(f);
  const cleaner = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc, resumableDirs: () => f.recovery.list().map((r) => r.cwd), onRemoved: (d) => f.recovery.dropFolder(d) });
  assert.equal((await cleaner.removeEnded(join(f.dir, 'sub'), [0]))!.reason, 'Another conversation in it can still be resumed');
  assert.ok(existsSync(f.dir)); assert.equal(f.recovery.list().length, 1);
  f.recovery.delete('old-session');
  assert.equal((await cleaner.removeEnded(join(f.dir, 'sub'), [0]))!.removed, true);
});
test('a git process that refuses to be read, known by its name, keeps the local branch', { skip: process.getuid?.() === 0 }, async () => {
  const f = await fixture(), pid = join(f.proc, '123');
  const cleaner = racingCleaner(f, (step) => {
    if (step !== 'beforeBranchDelete') return;
    mkdirSync(pid); writeFileSync(join(pid, 'maps'), ''); chmodSync(join(pid, 'maps'), 0); writeFileSync(join(pid, 'comm'), 'git\n');
  });
  assert.equal((await cleaner.remove(f.dir)).removed, true);
  assert.equal(git(f.repo, 'rev-parse', f.branch), f.head);
});
test('sweep asks the forge about an unmerged checkout once a day, and again at once when its head moves', async () => {
  const f = await fixture(); let asks = 0, now = f.now;
  const cleaner = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc, now: () => now,
    forge: async () => { asks++; return { state: 'open', headSha: f.head, mergedAt: null, url: 'https://example.com/pr/1' }; } });
  await cleaner.sweep(); await cleaner.sweep(); assert.equal(asks, 1);
  now += 24 * 3600_000; await cleaner.sweep(); assert.equal(asks, 2);
  writeFileSync(join(f.dir, 'file'), 'more'); git(f.dir, 'commit', '-am', 'more'); await cleaner.sweep(); assert.equal(asks, 3);
  assert.equal((await cleaner.remove(f.dir)).removed, false); assert.equal(asks, 4, 'a click always asks');
});

// The hourly sweep, for checkouts whose session ended without a merge, or before ending one deleted it.
const DAY = 24 * 3600_000;
const later = (f: Awaited<ReturnType<typeof fixture>>, days: number, resumable: string[] = []) => new WorktreeCleanup({ home: f.home, repos: () => [f.repo],
  liveDirs: () => f.live, resumableDirs: () => resumable, procRoot: f.proc, now: () => Date.now() + days * DAY, forge: async () => null });
test('sweep: our own checkout idle for three days goes once a remote holds its commits, merged or not', async () => {
  const f = await fixture();
  assert.equal((await later(f, 2).sweep())[0].removed, false);
  assert.equal((await later(f, 4, [f.dir]).sweep())[0].removed, false, 'still offered for Resume');
  assert.deepEqual(await later(f, 4).sweep(), [{ dir: f.dir, removed: true, reason: null }]);
  assert.equal(existsSync(f.dir), false);
});
test('sweep: idle but unpushed, dirty or in use is kept', async () => {
  const f = await fixture();
  f.live.push(f.dir); assert.equal((await later(f, 9).sweep())[0].removed, false); f.live.length = 0;
  writeFileSync(join(f.dir, 'new-file'), 'x'); assert.equal((await later(f, 9).sweep())[0].reason, 'Uncommitted or untracked files'); rmSync(join(f.dir, 'new-file'));
  git(f.dir, 'commit', '--allow-empty', '-m', 'local'); assert.equal((await later(f, 9).sweep())[0].removed, false);
  assert.ok(existsSync(f.dir));
});
test('sweep: a click on a checkout we did not make still needs the merge', async () => {
  const f = await fixture(false); assert.equal((await later(f, 9).remove(f.dir, true)).removed, false);
});
test('sweep: the three days run from the last commit, not from when git last rewrote its log', async () => {
  const f = await fixture(), log = git(f.dir, 'rev-parse', '--path-format=absolute', '--git-path', 'logs/HEAD');
  const at = String(Math.floor((Date.now() + 8 * DAY) / 1000));
  execFileSync('git', ['-C', f.dir, 'commit', '--allow-empty', '-m', 'late'], { stdio: 'ignore', env: { ...process.env, GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at } }); git(f.dir, 'push');
  assert.equal((await later(f, 9).sweep())[0].removed, false);
  const soon = new Date(Date.now() + 12 * DAY); utimesSync(log, soon, soon); // what `git gc` does
  assert.equal((await later(f, 12).sweep())[0].removed, true);
});
test('sweep: a checkout without a HEAD log still goes after its merge', async () => {
  const f = await fixture(); rmSync(git(f.dir, 'rev-parse', '--path-format=absolute', '--git-path', 'logs/HEAD'));
  assert.equal((await f.cleaner.sweep())[0].removed, true);
});
for (const op of ['rebase', 'bisect']) test(`an unfinished ${op} keeps the checkout, ended or idle`, async () => {
  const f = await fixture(); await record(f);
  if (op === 'rebase') execFileSync('git', ['-C', f.dir, 'rebase', '-i', '--force-rebase', 'main'], { stdio: 'ignore', env: { ...process.env, GIT_SEQUENCE_EDITOR: "sed -i '1i break'" } });
  else git(f.dir, 'bisect', 'start');
  assert.equal(git(f.dir, 'status', '--porcelain'), '');
  assert.equal((await f.cleaner.removeEnded(f.dir, [0]))!.reason, 'A rebase, merge or bisect is not finished');
  assert.equal((await later(f, 9).sweep())[0].removed, false); assert.ok(existsSync(f.dir));
});
test('on no branch: commits left behind in its log keep it, ended or idle; without any it goes and its branch stays', async () => {
  const f = await fixture(); await record(f); git(f.dir, 'switch', '--detach');
  git(f.dir, 'commit', '--allow-empty', '-m', 'loose'); const loose = git(f.dir, 'rev-parse', 'HEAD'); git(f.dir, 'checkout', '-q', '--detach', f.head);
  assert.equal((await f.cleaner.removeEnded(f.dir, [0]))!.reason, 'Commits made on no branch');
  assert.equal((await later(f, 9).sweep())[0].reason, 'Commits made on no branch');
  git(f.repo, 'branch', 'kept', loose);
  assert.equal((await f.cleaner.removeEnded(f.dir, [0]))!.removed, true); assert.equal(existsSync(f.dir), false);
  assert.equal(git(f.repo, 'rev-parse', `refs/heads/${f.branch}`), f.head);
});
test('a checkout on no branch that Agent Worlds did not make is listed as kept', async () => {
  const f = await fixture(false); git(f.dir, 'switch', '--detach'); assert.equal((await f.cleaner.list())[0].reason, 'Detached HEAD');
});
test('crash after removing a checkout on no branch: the next start clears the record', async () => {
  const f = await fixture(), folder = join(f.home, 'worktree-cleanup'); mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'j1.json'), JSON.stringify({ id: 'j1', repo: f.repo, dir: join(f.root, 'gone'), quarantine: join(f.root, 'gone-q', 'checkout'), branch: '', head: f.head, phase: 'checkout' }));
  await f.cleaner.reconcile(); assert.deepEqual(readdirSync(folder), []);
});
test('run notes committed in the repo do not keep a checkout; changed or new ones do', async () => {
  const f = await fixture();
  mkdirSync(join(f.dir, '.aw')); writeFileSync(join(f.dir, '.aw', 'plan.md'), 'notes');
  git(f.dir, 'add', '-f', '.aw'); git(f.dir, 'commit', '-m', 'notes'); git(f.dir, 'push');
  writeFileSync(join(f.dir, '.aw', 'build'), 'new'); assert.equal((await later(f, 4).sweep())[0].reason, 'Run or handoff data in .aw/'); rmSync(join(f.dir, '.aw', 'build'));
  writeFileSync(join(f.dir, '.aw', 'plan.md'), 'edited'); assert.equal((await later(f, 4).sweep())[0].reason, 'Run or handoff data in .aw/'); git(f.dir, 'checkout', '.aw');
  assert.equal((await later(f, 4).sweep())[0].removed, true);
});
test('sweep: a recorded checkout the agent moved to another branch goes, that branch stays', async () => {
  const f = await fixture(); await record(f);
  git(f.dir, 'switch', '-c', 'feat'); git(f.dir, 'push', '-u', 'origin', 'feat');
  const [r] = await later(f, 4).sweep();
  assert.equal(r.removed, true); assert.equal(existsSync(f.dir), false); assert.equal(git(f.repo, 'rev-parse', 'refs/heads/feat'), f.head);
});
test('sweep: a recorded checkout on no branch goes only when a remote holds its commit', async () => {
  const f = await fixture(); await record(f); git(f.dir, 'switch', '--detach');
  git(f.dir, 'commit', '--allow-empty', '-m', 'loose'); assert.equal((await later(f, 4).sweep())[0].removed, false); assert.ok(existsSync(f.dir));
  git(f.dir, 'reset', '--hard', f.head); git(f.dir, 'reflog', 'expire', '--expire=all', '--expire-unreachable=all', 'HEAD');
  assert.equal((await later(f, 4).sweep())[0].removed, true); assert.equal(existsSync(f.dir), false);
  assert.equal(git(f.repo, 'rev-parse', `refs/heads/${f.branch}`), f.head); assert.deepEqual(readdirSync(join(f.home, 'worktree-cleanup')), []);
});
test('crash while removing a checkout on no branch: it comes back on the next start', { timeout: 60_000 }, async () => {
  const f = await fixture(); await record(f); git(f.dir, 'switch', '--detach');
  let moved = () => {}; const crashed = new Promise<void>((ok) => { moved = ok; });
  const crashing = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc, now: () => Date.now() + 4 * DAY, forge: async () => null,
    step: (s) => s === 'afterQuarantine' ? (moved(), new Promise(() => {})) : undefined });
  void crashing.sweep(); await crashed; assert.equal(existsSync(f.dir), false);
  await later(f, 4).reconcile();
  assert.ok(existsSync(f.dir)); assert.equal(git(f.dir, 'status', '--porcelain'), ''); assert.deepEqual(readdirSync(join(f.home, 'worktree-cleanup')), []);
});
test('disposableFiles lets only the named ignored files go, folders included', async () => {
  const f = await fixture(); writeFileSync(join(f.repo, '.git', 'info', 'exclude'), 'out/\nauth*.json\n');
  mkdirSync(join(f.dir, 'out', 'deep'), { recursive: true }); writeFileSync(join(f.dir, 'out', 'deep', 'a'), 'x'); writeFileSync(join(f.dir, 'auth-1.json'), 'x'); writeFileSync(join(f.dir, 'ignored'), 'secret');
  const cleaner = (disposable: string[]) => new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc, now: () => Date.now() + 4 * DAY, forge: async () => null, disposable: () => disposable });
  for (const g of ['out/*', 'out/?', 'out/deep/**']) assert.match((await cleaner([g, 'auth*.json']).sweep())[0].reason!, /: ignored$|: out\/$/, g);
  for (const g of ['out', 'ou*', 'out/**']) assert.match((await cleaner([g]).sweep())[0].reason!, /auth-1/, g);
  assert.match((await cleaner(['out/**', 'auth*.json']).sweep())[0].reason!, /: ignored$/);
  rmSync(join(f.dir, 'ignored')); assert.equal((await cleaner(['out/**', 'auth*.json']).sweep())[0].removed, true);
});
test('disposableFiles refuses a glob for everything', async () => {
  const { parseConfig } = await import('../src/config.ts');
  assert.deepEqual(parseConfig({ disposableFiles: ['ci-results/**', 'storage/auth*.json'] }).disposableFiles, ['ci-results/**', 'storage/auth*.json']);
  for (const bad of ['**', '*', '/etc/**', '../x', 'a/../**', './**', '.*', '+(*)', '@(a|*)/**', '{a,b}', '!a', '']) assert.throws(() => parseConfig({ disposableFiles: [bad] }), /disposableFiles/);
});
test('sweep asks an unreachable forge again on the next sweep, not a day later', async () => {
  const f = await fixture(); let asks = 0;
  const cleaner = new WorktreeCleanup({ home: f.home, repos: () => [f.repo], liveDirs: () => [], procRoot: f.proc, now: () => f.now, forge: async () => { asks++; throw new Error('offline'); } });
  await cleaner.sweep(); await cleaner.sweep(); assert.equal(asks, 2);
});
test('sweep waits only once for a remote that cannot be reached', async () => {
  const f = await fixture(), log = join(f.root, 'asked');
  git(f.repo, 'worktree', 'add', '-b', 'aw/two', join(`${f.repo}-worktrees`, 'aw-two'), f.head);
  git(f.repo, 'config', 'remote.origin.uploadpack', `echo x >> '${log}'; false`);
  assert.deepEqual((await later(f, 4).sweep()).map((r) => r.removed), [false, false]);
  assert.equal(readFileSync(log, 'utf8'), 'x\n');
});
