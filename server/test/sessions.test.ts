import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, chmodSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { riskOf, ruleFor, ruleText, addAllowRule, Stats } from '../src/rules.ts';
import { computeConflicts, issueOf } from '../src/conflicts.ts';
import { readTail, readHead, contextOf, firstPrompt, excerpt } from '../src/transcript.ts';
import { reviewOf, testLine, TEST_RE } from '../src/review.ts';
import { Store } from '../src/store.ts';
import { Insights, runClaude } from '../src/insights.ts';
import { parseConfig } from '../src/config.ts';
import { createSession, runErr } from '../src/sys.ts';
import { startServer } from '../src/server.ts';
import { WorktreeCleanup } from '../src/worktree-cleanup.ts';
import { ev, stubClaude, tmp } from './fixtures.ts';
import { createServer as createNetServer } from 'node:net';

const tick = () => new Promise((r) => setImmediate(r));
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' }).toString();
function gitRepo(): string {
  const d = tmp();
  git(d, 'init', '-q', '-b', 'main');
  git(d, 'config', 'user.email', 't@example.com');
  git(d, 'config', 'user.name', 'T');
  writeFileSync(join(d, 'a.txt'), 'one\ntwo\n');
  git(d, 'add', '.');
  git(d, 'commit', '-q', '-m', 'init');
  return d;
}

function setup(root: string, opts: { clients?: boolean; userSettingsPath?: string } = {}) {
  const emitted: any[] = [];
  const cfg = parseConfig({
    worlds: [{ id: 'web', name: 'Web', repos: [`${root}/repo-a`, `${root}/repo-b`] }],
    userSettingsPath: opts.userSettingsPath ?? join(root, 'user-settings.json'),
    claudeProjectsDir: realpathSync(tmpdir()),
  });
  const stats = new Stats(join(root, 'stats.json'));
  const store = new Store(cfg, {
    repoInfo: async (cwd) => {
      const m = cwd.match(/^\/work\/(repo-[ab])(\/.*)?$/);
      const repo = m ? `${root}/${m[1]}` : cwd;
      return { repo, branch: 'main', worktree: false, top: repo };
    },
    branchOf: async () => 'main',
    tmuxSessionOf: async () => null,
    clientsConnected: () => opts.clients ?? true,
    holdMs: 10_000,
    stats,
  }, (e) => emitted.push(e));
  return { store, emitted, cfg, stats };
}
const card = (store: Store, id = 'sess-1') => (store.list().find((s: any) => s.id === id) as any).card;

test('worktreesDir: the worktree goes there and the cleanup finds it; a missing folder makes nothing', async () => {
  const repo = gitRepo(), root = realpathSync(tmp()), home = tmp(), made: string[] = [];
  const start = (worktreesDir: string) => createSession({ repo, task: 'move me', worktree: true, worktreesDir, home, setup: { enabled: false }, claudeBin: stubClaude(tmp(), 'sleep 30'), prefix: 'awtest-' });
  await assert.rejects(start(join(root, 'unmounted')), /Is its disk mounted\?/);
  assert.equal(git(repo, 'branch', '--list', 'aw/*').trim(), ''); assert.equal(existsSync(join(root, 'unmounted')), false);
  const r = await start(root); made.push(r.tmuxSession);
  try {
    assert.equal(r.dir, join(root, `${repo}-worktrees`, r.branch!.replace(/\//g, '-')));
    assert.equal(git(r.dir, 'branch', '--show-current').trim(), r.branch);
    const rows = await new WorktreeCleanup({ home, repos: () => [repo], liveDirs: () => [] }).list();
    assert.deepEqual(rows.map((x) => [x.dir, x.owned]), [[r.dir, true]]);
  } finally { for (const t of made) try { execFileSync('tmux', ['kill-session', '-t', '=' + t]); } catch { /* already gone */ } }
  assert.equal(parseConfig({ worktreesDir: root }).worktreesDir, root);
  assert.throws(() => parseConfig({ worktreesDir: 'wt' }), /absolute/);
});

test('createSession: an agent that exits at once still leaves its pane id, so the sweep can clear its card', async () => {
  const dir = tmp(), bin = join(dir, 'gone');
  writeFileSync(bin, '#!/bin/sh\nexit 0\n'); chmodSync(bin, 0o755);
  // Another session keeps the tmux server up, as in real use.
  const keep = `awtest-keep-${process.pid}`;
  execFileSync('tmux', ['new-session', '-d', '-s', keep, 'sleep 60']);
  try {
    for (let i = 0; i < 10; i++) assert.match((await createSession({ repo: dir, worktree: false, claudeBin: bin, prefix: 'awtest-' })).pane ?? 'none', /^%\d+$/);
  } finally { execFileSync('tmux', ['kill-session', '-t', '=' + keep]); }
});

test('createSession: worktree on a new branch, tmux session in it', async () => {
  const repo = gitRepo();
  const bin = stubClaude(tmp(), 'sleep 30');
  const r = await createSession({ repo, task: 'Fix the login bug!', worktree: true, claudeBin: bin, prefix: 'awtest-' });
  try {
    assert.match(r.branch!, /^aw\/fix-the-login-bug-[0-9a-f]{4}$/);
    assert.equal(r.dir, join(`${repo}-worktrees`, r.branch!.replace(/\//g, '-')));
    assert.equal(git(r.dir, 'branch', '--show-current').trim(), r.branch);
    assert.match(r.tmuxSession, /^awtest-awtest-[a-z0-9]+-[0-9a-f]{4}$/);
    // tmux answers before the new pane's process has changed into its folder, so right away this can name the tmux server's
    const at = () => execFileSync('tmux', ['display-message', '-p', '-t', '=' + r.tmuxSession + ':', '#{pane_current_path}']).toString().trim();
    for (let i = 0; i < 40 && at() !== r.dir; i++) await new Promise((ok) => setTimeout(ok, 50));
    assert.equal(at(), r.dir);
  } finally {
    try { execFileSync('tmux', ['kill-session', '-t', '=' + r.tmuxSession]); } catch { /* already gone */ }
  }
  await assert.rejects(createSession({ repo, task: '', worktree: true, branch: 'bad..name', prefix: 'awtest-' }), /invalid branch/);
  await assert.rejects(createSession({ repo, task: '', worktree: true, branch: r.branch!, prefix: 'awtest-' }), /could not create branch .*already exists/);
  assert.ok(existsSync(r.dir) && git(repo, 'worktree', 'list').includes(r.dir), 'a checkout the user already had is kept');
  git(repo, 'branch', 'keep-me');
  await assert.rejects(createSession({ repo, task: '', worktree: true, branch: 'keep-me', prefix: 'awtest-' }), /already exists/);
  assert.equal(git(repo, 'branch', '--list', 'keep-me').trim(), 'keep-me', 'a branch the user already had is kept');
});

test('createSession: a worktree add that fails after making its branch leaves no branch or worktree behind', async () => {
  const repo = gitRepo();
  git(repo, 'config', 'core.hooksPath', '.git/hooks'); // a global hooksPath must not skip the failing hook
  writeFileSync(join(repo, '.git/hooks/post-checkout'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(repo, '.git/hooks/post-checkout'), 0o755);
  await assert.rejects(createSession({ repo, task: '', worktree: true, branch: 'aw/doomed', claudeBin: stubClaude(tmp(), 'sleep 30'), prefix: 'awtest-' }), /worktree add failed/);
  assert.equal(git(repo, 'branch', '--list', 'aw/doomed').trim(), '');
  assert.ok(!git(repo, 'worktree', 'list').includes('aw-doomed'));
  assert.ok(!existsSync(join(`${repo}-worktrees`, 'aw-doomed')));
});

test('createSession: a failed add never removes another checkout that shares its folder name', async () => {
  const repo = gitRepo();
  const other = join(`${repo}-worktrees`, 'aw-foo');
  git(repo, 'worktree', 'add', '-q', '-b', 'aw-foo', other);
  writeFileSync(join(other, 'unsaved.txt'), 'work in progress');
  await assert.rejects(createSession({ repo, task: '', worktree: true, branch: 'aw/foo', prefix: 'awtest-' }), /worktree add failed/);
  assert.equal(readFileSync(join(other, 'unsaved.txt'), 'utf8'), 'work in progress');
  assert.equal(git(repo, 'branch', '--list', 'aw/foo').trim(), '');
});

test('runErr: a timeout says so and drops git progress lines', async () => {
  const err = await runErr('sh', ['-c', 'printf "Preparing worktree\\nUpdating files: 20%% (1/5)\\rUpdating files: 40%% (2/5)\\r" >&2; sleep 5'], 300);
  assert.equal(err, 'timed out after 0.3s');
  assert.equal(await runErr('sh', ['-c', 'echo "fatal: bad thing" >&2; exit 1']), 'fatal: bad thing');
});

test('POST /api/sessions validates, PWA files are public, multiple listen addresses', async () => {
  const root = tmp();
  const dist = tmp();
  writeFileSync(join(dist, 'index.html'), 'app');
  writeFileSync(join(dist, 'manifest.webmanifest'), '{"name":"x"}');
  writeFileSync(join(dist, 'icon-192.png'), 'png');
  const calls: any[] = [];
  // a free port (the fixed test slot may be busy with another run)
  const port = await new Promise<number>((ok) => { const s = createNetServer().listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => ok(p)); }); });
  const cfg = { ...parseConfig({ listen: ['127.0.0.1', '127.0.0.2'], worlds: [{ id: 'web', name: 'Web', repos: [`${root}/repo-a`] }], worktreesDir: root }), port };
  const app = startServer(cfg, 'k'.repeat(64), {
    webDist: dist, home: root,
    createSession: async (o) => { calls.push(o); if (o.branch === 'boom') throw new Error('git worktree add failed: nope'); return { tmuxSession: 'aw-x-1', dir: o.repo, branch: null }; },
  });
  await app.listen();
  try {
    const H = { 'x-aw-token': 'k'.repeat(64), 'content-type': 'application/json' };
    const post = (b: unknown) => fetch(`http://127.0.0.1:${port}/api/sessions`, { method: 'POST', headers: H, body: JSON.stringify(b) });
    assert.equal((await post({ worldId: 'nope', repo: `${root}/repo-a` })).status, 400);
    assert.equal((await post({ worldId: 'web', repo: '/etc' })).status, 400);
    assert.equal((await post({ worldId: 'web', repo: `${root}/repo-a`, task: 5 })).status, 400);
    assert.equal((await post({ worldId: 'web', repo: `${root}/repo-a`, branch: 'x', worktree: false })).status, 400);
    const ok = await post({ worldId: 'web', repo: `${root}/repo-a`, task: 'do it', worktree: true });
    assert.equal(ok.status, 201);
    assert.deepEqual(await ok.json(), { tmuxSession: 'aw-x-1' });
    assert.deepEqual({ ...calls[0], spawnDirect: undefined }, { spawnDirect: undefined, agent: 'claude', repo: `${root}/repo-a`, task: 'do it', worktree: true, worktreesDir: cfg.worktreesDir, branch: undefined, claudeBin: 'claude', home: root, prefix: undefined });
    const bad = await post({ worldId: 'web', repo: `${root}/repo-a`, worktree: true, branch: 'boom' });
    assert.equal(bad.status, 422);
    assert.match((await bad.json()).error, /worktree add failed/);
    const st = await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: H })).json() as any;
    assert.deepEqual(st.worlds[0].repos, [`${root}/repo-a`]);

    const m = await fetch(`http://127.0.0.1:${port}/manifest.webmanifest`);
    assert.equal(m.status, 200);
    assert.equal(m.headers.get('content-type'), 'application/manifest+json');
    assert.equal((await fetch(`http://127.0.0.1:${port}/icon-192.png`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/icon-512.png`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/index.html`)).status, 401, 'the app itself stays authed');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/state`)).status, 401);

    assert.equal((await fetch(`http://127.0.0.2:${port}/api/state`, { headers: H })).status, 200, 'second listen address works');
    assert.equal((await fetch(`http://127.0.0.2:${port}/api/state`, { headers: { ...H, origin: `http://127.0.0.2:${port}` } })).status, 200, 'its origin is allowed');

    // catch-up endpoint
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/sessions/nope/catchup`, { method: 'POST', headers: H })).status, 404);
  } finally { await app.close(); }
});

test('config: listen, userSettingsPath, claudeBin', () => {
  assert.deepEqual(parseConfig({}).listen, ['127.0.0.1']);
  const c = parseConfig({ listen: ['127.0.0.1', '100.64.0.5'], userSettingsPath: '~/x/settings.json', claudeBin: '/opt/claude' });
  assert.equal(c.host, '127.0.0.1');
  assert.match(c.userSettingsPath, /^\/.*\/x\/settings\.json$/);
  assert.equal(c.claudeBin, '/opt/claude');
  assert.throws(() => parseConfig({ listen: [] }), /listen/);
  assert.throws(() => parseConfig({ claudeBin: 5 }), /claudeBin/);
  assert.equal(parseConfig({}).contextLimit, 1_000_000);
  assert.equal(parseConfig({ contextLimit: 200_000 }).contextLimit, 200_000);
  assert.throws(() => parseConfig({ contextLimit: 'big' }), /contextLimit/);
});
