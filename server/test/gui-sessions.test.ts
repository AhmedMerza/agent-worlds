import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { connect, createServer as createNetServer } from 'node:net';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { startServer } from '../src/server.ts';
import { parseConfig } from '../src/config.ts';
import { ev, tmp } from './fixtures.ts';

const TOKEN = 'h'.repeat(64);

async function boot(extra: Record<string, unknown> = {}, opts: Record<string, unknown> = {}) {
  const repo = tmp();
  const cfg = { ...parseConfig({ extraHosts: ['aw.example:8443'], worlds: [{ id: 'web', name: 'Web', repos: [repo] }], ...extra }), port: 0 };
  const app = startServer(cfg, TOKEN, {
    home: tmp(), procRoot: join(tmp(), 'none'),
    deps: { repoInfo: async (cwd: string) => ({ repo: cwd, branch: 'main', worktree: false, top: cwd }), branchOf: async () => 'main', tmuxSessionOf: async () => 'aw-x' },
    ...opts,
  });
  await app.listen();
  const port = (app.server.address() as { port: number }).port;
  return { app, port, repo, base: `http://127.0.0.1:${port}` };
}

/** GET /api/state with an explicit Host header. */
const getWithHost = (port: number, host: string) => new Promise<number>((ok, fail) => {
  const r = request({ host: '127.0.0.1', port, path: '/api/state', headers: { host, 'x-aw-token': TOKEN } }, (res) => { res.resume(); ok(res.statusCode!); });
  r.on('error', fail);
  r.end();
});

test('a GUI-started session shows at once as starting, then becomes the real session', async () => {
  const msgs: any[] = [];
  const { app, base, repo } = await boot({}, {
    createSession: async (o: any) => ({ tmuxSession: 'aw-repo-1', dir: o.repo, branch: null, pane: '%55' }),
  });
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { 'x-aw-token': TOKEN } });
  ws.on('message', (m) => msgs.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once('open', r));
  const H = { 'x-aw-token': TOKEN, 'content-type': 'application/json' };
  try {
    const r = await fetch(`${base}/api/sessions`, { method: 'POST', headers: H, body: JSON.stringify({ worldId: 'web', repo, task: 'fix the bug' }) });
    assert.equal(r.status, 201);
    let st = await (await fetch(`${base}/api/state`, { headers: H })).json() as any;
    assert.equal(st.sessions.length, 1);
    const s = st.sessions[0];
    assert.equal(s.id, 'starting:aw-repo-1');
    assert.equal(s.state, 'starting');
    assert.equal(s.task, 'fix the bug');
    assert.equal(s.worldId, 'web');
    assert.equal(s.repo, repo);
    assert.deepEqual(s.tmux, { session: 'aw-repo-1', pane: '%55' });
    assert.match(s.now, /trust this folder/);

    // first hook event from that pane (after the user trusted the folder)
    await fetch(`${base}/api/hook`, { method: 'POST', headers: { ...H, 'x-aw-pane': '%55' }, body: JSON.stringify({ ...ev.start, cwd: repo }) });
    st = await (await fetch(`${base}/api/state`, { headers: H })).json() as any;
    assert.deepEqual(st.sessions.map((x: any) => [x.id, x.state, x.task, x.tmux?.session]), [['sess-1', 'idle', 'fix the bug', 'aw-repo-1']]);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(msgs.some((m) => m.type === 'session-removed' && m.id === 'starting:aw-repo-1'));

    // a starting session whose tmux died is swept
    await app.store.addStarting({ tmuxSession: 'aw-repo-2', pane: '%56', dir: repo, task: null });
    assert.equal(app.store.list().length, 2);
    app.store.sweep(new Map([['%55', new Set(['aw-repo-1'])]]));
    assert.deepEqual(app.store.list().map((x: any) => x.id), ['sess-1']);

    // Claude's first hook arrives before addStarting (a fast start): no second 'starting' card
    await fetch(`${base}/api/hook`, { method: 'POST', headers: { ...H, 'x-aw-pane': '%57' }, body: JSON.stringify({ ...ev.start, session_id: 'sess-fast', cwd: repo }) });
    assert.equal(await app.store.addStarting({ tmuxSession: 'aw-repo-3', pane: '%57', dir: repo, task: 'quick one' }), 'sess-fast');
    assert.deepEqual(app.store.list().map((x: any) => [x.id, x.task]), [['sess-1', 'fix the bug'], ['sess-fast', 'quick one']]);

    // /clear (or /resume) in that pane gives Claude a new id: it replaces the old session, never a second card
    await fetch(`${base}/api/hook`, { method: 'POST', headers: { ...H, 'x-aw-pane': '%57' }, body: JSON.stringify({ ...ev.start, session_id: 'sess-cleared', cwd: repo }) });
    assert.deepEqual(app.store.list().map((x: any) => x.id), ['sess-1', 'sess-cleared']);
  } finally { ws.close(); await app.close(); }
});

test('a first hook during starting-card setup wins without leaving a duplicate placeholder', async () => {
  let entered!: () => void, release!: () => void, calls = 0;
  const blocked = new Promise<void>((r) => { entered = r; });
  const resume = new Promise<void>((r) => { release = r; });
  const { app, repo } = await boot({}, { deps: {
    repoInfo: async (cwd: string) => { if (++calls === 1) { entered(); await resume; } return { repo: cwd, branch: 'main', worktree: false, top: cwd }; },
    branchOf: async () => 'main', tmuxSessionOf: async () => 'aw-race',
  } });
  try {
    const adding = app.store.addStarting({ tmuxSession: 'aw-race', pane: '%58', dir: repo, task: 'fast worker', parent: 'lead' });
    await blocked;
    await app.store.handle({ ...ev.start, session_id: 'sess-race', cwd: repo }, '%58');
    release();
    assert.equal(await adding, 'sess-race');
    assert.deepEqual(app.store.list().map((s: any) => [s.id, s.task, s.parent]), [['sess-race', 'fast worker', 'lead']]);
  } finally { await app.close(); }
});

test('/api/agents says which CLIs take a starting task and wait on their permission hook', async () => {
  const { app, base } = await boot();
  try {
    const { agents } = await (await fetch(`${base}/api/agents`, { headers: { 'x-aw-token': TOKEN } })).json() as { agents: { id: string; decides: boolean; task: boolean }[] };
    const flags = Object.fromEntries(agents.map((a) => [a.id, [a.decides, a.task]]));
    assert.deepEqual(flags, { claude: [true, true], codex: [false, true], qwen: [false, true], kimi: [false, true], gemini: [true, true], agy: [true, true] });
  } finally { await app.close(); }
});

test('a pasted file is saved privately and its path returned to type', async () => {
  const { app, base, repo } = await boot();
  const H = { 'x-aw-token': TOKEN };
  try {
    await app.store.handle({ ...ev.start, cwd: repo }, null);
    const r = await fetch(`${base}/api/sessions/sess-1/upload?name=${encodeURIComponent('shot.PNG')}`, { method: 'POST', headers: H, body: new Uint8Array([137, 80, 78, 71]) });
    assert.equal(r.status, 200);
    const { path } = await r.json() as { path: string };
    assert.match(path, /\/uploads\/\d+-[0-9a-f]{8}\.png$/);
    const { readFileSync, statSync } = await import('node:fs');
    assert.deepEqual([...readFileSync(path)], [137, 80, 78, 71]);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    // a hostile name never reaches the path; unknown sessions are refused
    const bad = await (await fetch(`${base}/api/sessions/sess-1/upload?name=${encodeURIComponent('../../x.sh; rm -rf ~')}`, { method: 'POST', headers: H, body: 'x' })).json() as { path: string };
    assert.match(bad.path, /\/uploads\/\d+-[0-9a-f]{8}$/);
    assert.equal((await fetch(`${base}/api/sessions/nope/upload`, { method: 'POST', headers: H, body: 'x' })).status, 404);
  } finally { await app.close(); }
});

test('an attached photo or video is served back, by byte range too; nothing else from the folder is', async () => {
  const { app, base, repo } = await boot();
  const H = { 'x-aw-token': TOKEN };
  try {
    await app.store.handle({ ...ev.start, cwd: repo }, null);
    const up = async (name: string) => (await (await fetch(`${base}/api/sessions/sess-1/upload?name=${name}`, { method: 'POST', headers: H, body: '0123456789' })).json() as { path: string }).path.split('/').at(-1);
    const url = `${base}/api/uploads/${await up('clip.MP4')}`;
    const all = await fetch(url, { headers: H });
    assert.deepEqual([all.status, all.headers.get('content-type'), await all.text()], [200, 'video/mp4', '0123456789']);
    const range = async (r: string) => { const x = await fetch(url, { headers: { ...H, range: r } }); return [x.status, x.headers.get('content-range'), await x.text()]; };
    assert.deepEqual(await range('bytes=2-4'), [206, 'bytes 2-4/10', '234']);
    assert.deepEqual(await range('bytes=7-'), [206, 'bytes 7-9/10', '789']);
    assert.deepEqual(await range('bytes=-3'), [206, 'bytes 7-9/10', '789']);
    assert.deepEqual(await range('bytes=20-'), [416, 'bytes */10', '']);
    assert.equal((await fetch(url)).status, 401, 'signed-in browsers only');
    assert.equal((await fetch(`${base}/api/uploads/${await up('page.html')}`, { headers: H })).status, 404, 'a page would run as ours');
    assert.equal((await fetch(`${base}/api/uploads/${await up('x.svg')}`, { headers: H })).status, 404);
    assert.equal((await fetch(`${base}/api/uploads/..%2Ftoken.png`, { headers: H })).status, 404);
    assert.equal((await fetch(`${base}/api/uploads/1766900000000-00000000.png`, { headers: H })).status, 404, 'deleted meanwhile');
  } finally { await app.close(); }
});

test('a phone video over 10 MB is taken; an empty file is not', async () => {
  const { app, base, repo } = await boot();
  const post = (body: Uint8Array<ArrayBuffer> | string) => fetch(`${base}/api/sessions/sess-1/upload?name=v.mp4`, { method: 'POST', headers: { 'x-aw-token': TOKEN }, body });
  try {
    await app.store.handle({ ...ev.start, cwd: repo }, null);
    const r = await post(new Uint8Array(12 * 1024 * 1024));
    assert.equal(r.status, 200);
    const { statSync } = await import('node:fs');
    assert.equal(statSync((await r.json() as { path: string }).path).size, 12 * 1024 * 1024);
    assert.equal((await post('')).status, 400);
  } finally { await app.close(); }
});

test('permission card target says what kind of thing is asked about', async () => {
  const { app } = await boot({}, { deps: { repoInfo: async (cwd: string) => ({ repo: cwd, branch: null, worktree: false, top: cwd }), branchOf: async () => null, tmuxSessionOf: async () => null, clientsConnected: () => false } });
  try {
    const card = async (tool: string, tool_input: Record<string, unknown>) => {
      await app.store.handle({ ...ev.permBash, session_id: tool, tool_name: tool, tool_input }, null);
      return (app.store.list().find((s: any) => s.id === tool) as any).card;
    };
    assert.deepEqual((await card('Bash', { command: 'npm test' })).target, { type: 'command', value: 'npm test' });
    const w = await card('Write', { file_path: '/w/a.ts', content: 'x' });
    assert.deepEqual(w.target, { type: 'file', value: '/w/a.ts' });
    assert.equal(w.command, '/w/a.ts', 'command kept for compatibility');
    assert.deepEqual((await card('WebFetch', { url: 'https://example.com', prompt: 'x' })).target, { type: 'url', value: 'https://example.com' });
    assert.deepEqual((await card('Glob', { pattern: '**/*.ts' })).target, { type: 'other', value: '**/*.ts' });
    assert.deepEqual((await card('mcp__x__y', {})).target, { type: 'other', value: 'mcp__x__y' });
  } finally { await app.close(); }
});
