import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.ts';
import { workerLabel } from '../src/store.ts';
import { parseConfig } from '../src/config.ts';
import { ev, tmp } from './fixtures.ts';

const TOKEN = 'e'.repeat(64);
let n = 0;
let app: ReturnType<typeof startServer>;
let base = '';

before(async () => {
  const cfg = { ...parseConfig({ worlds: [{ id: 'web', name: 'Web', repos: ['/work/lead-repo', '/work/repo-b'], leadSpawn: true, maxSpawned: 5 }] }), port: 0 };
  app = startServer(cfg, TOKEN, {
    home: tmp('aw-spawnlabel-home-'), spawnIdMs: 1000,
    deps: { repoInfo: async (cwd: string) => ({ repo: cwd, branch: 'main', worktree: false }), branchOf: async () => 'main', tmuxSessionOf: async () => 'awtest-fake' },
    createSession: (async (o: any) => ({ tmuxSession: `awtest-sl-${++n}`, dir: o.repo, branch: null, pane: `%${20 + n}` })) as any,
    typeInto: async () => true,
    endPane: async () => null,
  });
  await app.listen();
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
});
after(() => app.close());

const H = { 'x-aw-token': TOKEN, 'content-type': 'application/json' };
const hook = (id: string, pane: string, cwd: string) => fetch(`${base}/api/hook`, { method: 'POST', headers: { ...H, 'x-aw-pane': pane }, body: JSON.stringify({ ...ev.start, session_id: id, cwd }) });
const tool = async (pane: string, args: object) => {
  const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...H, 'x-aw-pane': pane }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'aw_spawn', arguments: args } }) });
  return ((await r.json()) as any).result;
};
const label = async (id: string) => ((await (await fetch(`${base}/api/state`, { headers: H })).json()) as any).sessions.find((x: any) => x.id === id)?.label;
const spawnAs = async (args: object, id: string, pane: string, cwd: string) => {
  const p = tool('%1', args);
  const sessions = async () => ((await (await fetch(`${base}/api/state`, { headers: H })).json()) as any).sessions;
  for (let i = 0; i < 200 && !(await sessions()).some((x: any) => x.id === `starting:awtest-sl-${n}` && x.parent); i++) await new Promise((r) => setTimeout(r, 25));
  await hook(id, pane, cwd); // its agent is up: the card gets its real id
  return p;
};
const LEAD = 'aaaa1111-0000';

test('a spawned worker is labelled with its lead, repo and optional item; long ones are cut to 40', async () => {
  await hook(LEAD, '%1', '/work/lead-repo');
  // lead has no label: its repo name is the tag
  const rw1 = await spawnAs({ folder: 'repo-b', task: 'x', agent: 'claude' }, 'w1111111-0000', '%21', '/work/repo-b');
  assert.equal(await label('w1111111-0000'), '↳ lead-repo · repo-b', 'label survives the starting card becoming the real session');

  // explicit label appended; lead's own label wins over its repo name
  assert.equal((await (await fetch(`${base}/api/sessions/${LEAD}/label`, { method: 'POST', headers: H, body: JSON.stringify({ label: 'POS lead' }) })).status), 200);
  await spawnAs({ folder: 'repo-b', task: 'x', agent: 'claude', label: 'issue 12' }, 'w2222222-0000', '%22', '/work/repo-b');
  assert.equal(await label('w2222222-0000'), '↳ POS lead · repo-b · issue 12');

  await spawnAs({ folder: 'repo-b', task: 'x', agent: 'claude', label: 'y'.repeat(80) }, 'w3333333-0000', '%23', '/work/repo-b');
  assert.equal((await label('w3333333-0000')).length, 40);
});

test('workerLabel cuts to 40 and skips a blank item', () => {
  assert.equal(workerLabel('a', 'b', '  '), '↳ a · b');
  assert.equal(workerLabel('a'.repeat(50), 'b').length, 40);
});

test('the repo survives a long lead label; the lead tag shrinks first', () => {
  const l = workerLabel('POS ★ TOP LEAD — talk to this one', 'flutter-pos');
  assert.ok(l.endsWith(' · flutter-pos'), l);
  assert.ok(Array.from(l).length <= 40, l);
  const w = workerLabel('POS ★ TOP LEAD — talk to this one', 'flutter-pos', 'issue 12 checkout');
  assert.ok(w.includes(' · flutter-pos'), w);
  assert.ok(Array.from(w).length <= 40, w);
});

test('workerLabel never splits an emoji', () => {
  const l = workerLabel('😀'.repeat(60), 'repo');
  assert.ok(Array.from(l).length <= 40 && l.endsWith(' · repo'));
  assert.doesNotMatch(l, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
});
