import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { startServer } from '../src/server.ts';
import { parseConfig } from '../src/config.ts';
import { imageType, Merges, picturesOf, projectOf, Todos, Visits, WorkLog, type Change, type Run, type Seen } from '../src/updates.ts';
import { composeWith, readItems, type UpdateItem } from '../src/update-message.ts';
import { ev, tmp } from './fixtures.ts';

const HOUR = 3600_000, T = Date.parse('2026-12-27T10:00:00Z');
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(8)]);
const seen = (o: Partial<Seen>): Seen => ({ id: 's1', repo: '/r/a', repoName: 'a', branch: 'feat/x', label: null, task: 'Add x', state: 'working', parent: null, tmux: { session: 'aw-1' }, direct: null, ...o });
const change = (o: Partial<Change>): Change => ({ url: 'https://github.com/me/a/pull/1', project: 'github.com/me/a', number: 1, title: 'Add x', branch: 'feat/x', mergedAt: T, pictures: [], ...o });

test('projectOf: https, ssh, ports, sign-ins and local folders', () => {
  assert.equal(projectOf('http://git.example.com:8443/Group/sub/app.git'), 'git.example.com/group/sub/app');
  assert.equal(projectOf('https://user:pw@github.com/Me/App'), 'github.com/me/app');
  assert.equal(projectOf('git@github.com:Me/App.git'), 'github.com/me/app');
  assert.equal(projectOf('ssh://git@git.example.com:2222/g/app.git'), 'git.example.com/g/app');
  assert.equal(projectOf('/srv/git/app.git'), null);
  assert.equal(projectOf('file:///srv/git/app.git'), null);
});

test('picturesOf: only pictures of the project, never another site', () => {
  const body = '![before](https://raw.githubusercontent.com/me/a/abc/docs/b.png) <img alt="after" src="https://github.com/user-attachments/assets/12ab-34"> ![x](https://evil.example/x.png) ![up](https://raw.githubusercontent.com/me/a/abc/../../../../user)';
  assert.deepEqual(picturesOf(body, 'github.com').map((p) => p.alt), ['before', 'after']);
  const up = `/uploads/${'a'.repeat(32)}/shot.png`;
  assert.deepEqual(picturesOf(`![b](${up}) ![v](/uploads/${'a'.repeat(32)}/v.mp4) ![e](https://evil.example${up})`, 'git.example.com').map((p) => p.url), [up]);
});

test('imageType: by content, and never SVG or HTML', () => {
  assert.equal(imageType(PNG), 'image/png');
  assert.equal(imageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(imageType(Buffer.from('<!doctype html>')), null);
});

test('WorkLog: keeps the hours a session worked, over a restart; workers and idle sessions leave none', () => {
  const file = join(tmp(), 'work.json');
  let now = T;
  const log = new WorkLog(file, () => now);
  log.see(seen({}));
  log.see(seen({ id: 'worker', parent: 's1' }));
  log.see(seen({ id: 'idle', state: 'idle' }));
  log.see(seen({ id: 'starting:aw-1' }));
  log.see(seen({ id: 'odd', task: '<task-notification>' }));
  now += 24 * HOUR;
  log.see(seen({ state: 'done' })); // open the next day, but it did nothing
  log.flush();
  const again = new WorkLog(file, () => now);
  assert.deepEqual(again.between(T - HOUR, T + HOUR).map((w) => [w.id, w.title]).sort(), [['odd', 'Work in a'], ['s1', 'Add x']]);
  assert.deepEqual(again.between(now - HOUR, now + HOUR), []);
  assert.deepEqual(new WorkLog(file, () => now + 400 * 24 * HOUR).between(0, now * 2), [], 'forgotten after a year');
});

function todosAt(file = join(tmp(), 'todos.json')) {
  const clock = { now: T };
  return { file, clock, todos: new Todos(file, { repos: () => ['/r/a', '/r/b'], onChange: () => {}, onRemove: () => {}, now: () => clock.now }) };
}
const projects = new Map([['/r/a', new Set(['github.com/me/a'])], ['/r/b', new Set(['github.com/me/b'])]]);

test('Todos: checked, saved, and read back', () => {
  const { todos, file } = todosAt();
  assert.match(todos.add({ title: '  ' }) as string, /title/);
  assert.match(todos.add({}) as string, /title/);
  assert.match(todos.add({ title: 'x', repo: '/elsewhere' }) as string, /repo/);
  const t = todos.add({ title: ' راجع الفاتورة ', repo: '/r/a' });
  assert.ok(typeof t !== 'string');
  assert.equal(t.title, 'راجع الفاتورة');
  todos.edit(t.id, { done: true });
  writeFileSync(file, JSON.stringify([...JSON.parse(readFileSync(file, 'utf8')), { id: 'broken' }, null]));
  assert.deepEqual(todosAt(file).todos.list().map((x) => [x.title, x.doneAt]), [['راجع الفاتورة', T]]);
});

test('Todos: a merge of its session\'s branch ticks it, and only that', () => {
  const start = () => { const x = todosAt(); const t = x.todos.add({ title: 'x', repo: '/r/a' }) as { id: string }; x.todos.begin(t.id, 'aw-1', '/r/a'); return { ...x, id: t.id }; };
  const a = start();
  a.todos.see(seen({}));
  a.todos.tick([change({ mergedAt: T - 1 })], projects);
  a.todos.tick([change({ project: 'github.com/me/b' })], projects);
  a.todos.tick([change({ branch: 'feat/other' })], projects);
  assert.equal(a.todos.get(a.id)!.doneAt, null, 'merged before it started, another project, another branch');
  a.todos.tick([change({ mergedAt: T + 5 })], projects);
  assert.equal(a.todos.get(a.id)!.doneAt, T + 5);
  a.todos.edit(a.id, { done: false });
  a.todos.tick([change({ mergedAt: T + 5 })], projects);
  assert.equal(a.todos.get(a.id)!.doneAt, null, 'unticked by hand stays unticked');

  const b = start();
  b.todos.see(seen({ branch: 'main' }));
  b.todos.see(seen({ id: 'after-clear', branch: 'feat/x' })); // /clear: same terminal, other work
  b.todos.tick([change({ mergedAt: T + 5 }), change({ branch: 'main', mergedAt: T + 5 })], projects);
  assert.equal(b.todos.get(b.id)!.doneAt, null);
});

/** gh, glab and git as this page calls them. */
function fakeRun(over: (cli: string, args: string[]) => Buffer | string | Error | undefined = () => undefined) {
  const calls: string[][] = [];
  const run: Run = async (cli, args) => {
    calls.push([cli, ...args]);
    const o = over(cli, args);
    if (o instanceof Error) throw o;
    if (o !== undefined) return Buffer.from(o as string);
    if (cli === 'git') return Buffer.from('origin\thttp://git.example.com:8443/g/app.git (fetch)\nhub\tgit@github.com:me/a.git (fetch)\n');
    if (cli === 'gh') return Buffer.from(JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [{ number: 1, title: 'Hub', url: 'https://github.com/me/a/pull/1', mergedAt: new Date(T).toISOString(), headRefName: 'feat/x', body: null, repository: { nameWithOwner: 'Me/A' } }] } } }));
    if (/uploads\//.test(args[1])) return PNG;
    const page = Number(args[1].match(/&page=(\d+)/)![1]);
    const n = page <= 2 ? 100 : page === 3 ? 7 : 0;
    return Buffer.from(JSON.stringify(Array.from({ length: n }, (_, i) => ({ iid: page * 1000 + i, title: 'Lab', web_url: `http://git.example.com:8443/g/app/-/merge_requests/${page * 1000 + i}`, references: { full: `g/app!${page * 1000 + i}` }, source_branch: 'b', merged_at: new Date(T).toISOString(), description: `![before](/uploads/${'b'.repeat(32)}/a.png)` }))));
  };
  return { run, calls };
}

test('Merges: both sites, every page, one question per minute, and only listed pictures', async () => {
  const { run, calls } = fakeRun();
  const m = new Merges(() => ['/r/a'], run);
  const r = await m.between(T - HOUR, T + HOUR);
  assert.equal(r.changes.length, 208);
  assert.deepEqual(r.errors, []);
  const before = calls.length;
  await m.between(T - HOUR, T + HOUR);
  assert.equal(calls.length, before, 'asked again within a minute: from memory');
  const pic = r.changes.find((c) => c.title === 'Lab')!.pictures[0];
  assert.equal((await m.picture(pic.url))?.type, 'image/png');
  assert.equal(await m.picture('https://evil.example/x.png'), null);
});

test('Merges: a period that includes today asks again for today only', async () => {
  const { run, calls } = fakeRun((cli) => (cli === 'gh' ? undefined : cli === 'glab' ? '[]' : undefined));
  const m = new Merges(() => ['/r/a'], run), midnight = new Date().setHours(0, 0, 0, 0);
  const asked = () => calls.filter((c) => c[0] === 'gh').length;
  await m.between(midnight - 72 * HOUR, midnight + 24 * HOUR);
  assert.equal(asked(), 2, 'the days that are over, and today');
  const real = Date.now;
  try {
    Date.now = () => real() + 2 * 60_000;
    await m.between(midnight - 72 * HOUR, midnight + 24 * HOUR);
    assert.equal(asked(), 3, 'two minutes later: today only');
  } finally { Date.now = real; }
});

test('Merges: one site failing is said, the other still shows, and it is asked again', async () => {
  let down = true;
  const { run } = fakeRun((cli) => (cli === 'glab' && down ? Object.assign(new Error('Command failed'), { stderr: 'HTTP 401\nmore' }) : undefined));
  const m = new Merges(() => ['/r/a'], run);
  const r = await m.between(T - HOUR, T + HOUR);
  assert.deepEqual([r.changes.length, r.errors], [1, [{ host: 'git.example.com', error: 'HTTP 401' }]]);
  down = false;
  assert.equal((await m.between(T - HOUR, T + HOUR)).changes.length, 208);
});

test('server: a merge ticks its to-do also when another period is looked at', async () => {
  const TOKEN = 'e'.repeat(64), H = { 'x-aw-token': TOKEN }, repo = tmp(), home = tmp(), now = Date.now();
  writeFileSync(join(home, 'todos.json'), JSON.stringify([{ id: 't1', title: 'x', note: '', repo, createdAt: now - 60 * HOUR, doneAt: null, start: { at: now - 50 * HOUR, terminal: 'aw-1', sessionId: 's1', branches: ['feat/x'] } }]));
  const mergedAt = now - 30 * HOUR; // yesterday; the page asks for the last hour only
  const { run } = fakeRun((cli) => (cli === 'glab' ? '[]' : cli === 'gh'
    ? JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [{ number: 1, title: 'Hub', url: 'https://github.com/me/a/pull/1', mergedAt: new Date(mergedAt).toISOString(), headRefName: 'feat/x', body: null, repository: { nameWithOwner: 'me/a' } }] } } }) : undefined));
  const app = startServer({ ...parseConfig({ worlds: [{ id: 'w', name: 'W', repos: [repo] }] }), port: 0 }, TOKEN, { home, procRoot: join(tmp(), 'none'), updatesRun: run });
  await app.listen();
  try {
    const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const r = await (await fetch(`${base}/api/updates?from=${now - HOUR}&to=${now + HOUR}`, { headers: H })).json() as any;
    assert.deepEqual(r.changes, []);
    let t: any;
    for (let i = 0; i < 50 && !t?.doneAt; i++) { await new Promise((ok) => setTimeout(ok, 20)); t = ((await (await fetch(`${base}/api/state`, { headers: H })).json()) as any).todos[0]; }
    assert.deepEqual([t.doneAt, t.doneBy], [mergedAt, 'https://github.com/me/a/pull/1']);
  } finally { await app.close(); }
});

test('server: to-dos over HTTP, the work log fed by hooks, both kept over a restart', async () => {
  const TOKEN = 'd'.repeat(64), J = { 'x-aw-token': TOKEN, 'content-type': 'application/json' };
  const repo = tmp(), home = tmp();
  const boot = async () => {
    const app = startServer({ ...parseConfig({ worlds: [{ id: 'w', name: 'W', repos: [repo] }] }), port: 0 }, TOKEN, {
      home, procRoot: join(tmp(), 'none'), updatesRun: fakeRun((cli) => (cli === 'git' ? '' : undefined)).run,
      deps: { repoInfo: async () => ({ repo, branch: 'feat/x', worktree: false, top: repo }), branchOf: async () => 'feat/x', tmuxSessionOf: async () => 'aw-x' },
    });
    await app.listen();
    const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const call = async (method: string, path: string, body?: unknown) => { const r = await fetch(base + path, { method, headers: J, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => null) as any }; };
    return { app, call };
  };
  const a = await boot();
  const now = Date.now(), period = `/api/updates?from=${now - HOUR}&to=${now + HOUR}`;
  try {
    const made = await a.call('POST', '/api/todos', { title: 'Check the backup', repo });
    assert.equal(made.status, 201);
    assert.equal((await a.call('POST', '/api/todos', { title: '' })).status, 400);
    assert.equal((await a.call('PATCH', '/api/todos/none', { done: true })).status, 404);
    assert.equal((await a.call('POST', '/api/sessions', { worldId: 'w', repo, todo: 'gone' })).status, 400);
    assert.equal((await a.call('GET', '/api/updates?from=5&to=1')).status, 400);
    assert.equal((await a.call('GET', '/api/updates/picture?url=http://evil.example/x.png')).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${(a.app.server.address() as { port: number }).port}${period}`)).status, 401);
    assert.deepEqual((await a.call('POST', '/api/visit', {})).data, { away: null });
    assert.equal((await a.call('POST', '/api/visit', { seen: 'x' })).status, 400);
    assert.equal((await a.call('POST', '/api/visit', { shown: 1.5 })).status, 400);
    const hooked = await a.call('POST', '/api/hook', { ...ev.prompt, cwd: repo });
    assert.ok(hooked.status < 300, `the hook was taken: ${hooked.status}`);
    assert.deepEqual((await a.call('GET', period)).data.work.map((w: any) => w.title), ['Run touch hello.txt']);
  } finally { await a.app.close(); }
  const b = await boot();
  try {
    assert.deepEqual((await b.call('GET', '/api/state')).data.todos.map((t: any) => t.title), ['Check the backup']);
    assert.equal((await b.call('GET', period)).data.work.length, 1, 'the session is gone, its work is not');
  } finally { await b.app.close(); }
});

test('a file that cannot be read is set aside, never written over', () => {
  for (const text of ['[{"id":"a"},]', '{}', JSON.stringify([{ id: 'half' }])]) {
    const { todos, file } = todosAt((() => { const f = join(tmp(), 'todos.json'); writeFileSync(f, text); return f; })());
    todos.add({ title: 'new' });
    const aside = readdirSync(dirname(file)).filter((f) => f.includes('.bad-'));
    assert.equal(aside.length, 1);
    assert.equal(readFileSync(join(dirname(file), aside[0]), 'utf8'), text);
  }
});

test('Todos: the branch the folder was already on does not tick it; one made there or in another folder does', () => {
  const x = todosAt(), t = x.todos.add({ title: 'x', repo: '/r/a' }) as { id: string };
  x.todos.begin(t.id, 'aw-1', '/r/a', 'feat/old');
  x.todos.see(seen({ branch: 'feat/old' }));
  assert.equal(x.todos.since(), null);
  x.todos.see(seen({ branch: 'feat/new', workBranch: 'fix/elsewhere' }));
  x.todos.tick([change({ branch: 'feat/old', mergedAt: T + 5 })], projects);
  assert.equal(x.todos.get(t.id)!.doneAt, null);
  x.todos.edit(t.id, { repo: null }); // its project changed: the session still works in the first one
  x.todos.tick([change({ branch: 'fix/elsewhere', mergedAt: T + 6 })], projects);
  assert.equal(x.todos.get(t.id)!.doneAt, T + 6);
});

test('Todos: ticked by hand and put back, the earlier merge does not tick it, a later one does', () => {
  const x = todosAt(), t = x.todos.add({ title: 'x', repo: '/r/a' }) as { id: string };
  x.todos.begin(t.id, 'aw-1', '/r/a'); x.todos.see(seen({}));
  x.clock.now = T + 100;
  x.todos.edit(t.id, { done: true }); x.todos.edit(t.id, { done: false });
  x.todos.tick([change({ mergedAt: T + 50 })], projects);
  assert.equal(x.todos.get(t.id)!.doneAt, null);
  x.todos.tick([change({ mergedAt: T + 200 })], projects);
  assert.equal(x.todos.get(t.id)!.doneAt, T + 200);
});

test('Todos: ticked ones do not fill the list', () => {
  const { file } = todosAt();
  writeFileSync(file, JSON.stringify(Array.from({ length: 1000 }, (_, i) => ({ id: `d${i}`, title: 'x', note: '', repo: null, createdAt: T, doneAt: T }))));
  assert.notEqual(typeof todosAt(file).todos.add({ title: 'one more' }), 'string');
});

test('WorkLog: a worker\'s branch counts for its lead', () => {
  const log = new WorkLog(join(tmp(), 'work.json'), () => T);
  log.see(seen({}));
  log.see(seen({ id: 'worker', parent: 's1', branch: 'feat/part' }));
  assert.deepEqual(log.between(T - HOUR, T + HOUR).map((w) => [w.id, w.branches]), [['s1', ['feat/x', 'feat/part']]]);
});

test('Merges: a picture on a branch with a slash in its name is found', async () => {
  const url = 'https://github.com/me/a/blob/pr-assets/page/after.png?raw=true';
  const { run, calls } = fakeRun((cli, args) => (cli === 'git' ? 'origin\tgit@github.com:me/a.git (fetch)\n' : args[1] === '-H'
    ? (args[3] === 'repos/me/a/contents/after.png?ref=pr-assets/page' ? PNG as unknown as string : Object.assign(new Error('Command failed'), { stderr: 'gh: No commit found (HTTP 404)' }))
    : JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [{ number: 1, title: 'x', url: 'https://github.com/me/a/pull/1', mergedAt: new Date(T).toISOString(), headRefName: 'b', body: `![after](${url})`, repository: { nameWithOwner: 'me/a' } }] } } })));
  const m = new Merges(() => ['/r/a'], run);
  await m.between(T - HOUR, T + HOUR);
  assert.equal((await m.picture(url))?.type, 'image/png');
  assert.equal(calls.filter((c) => c[2] === '-H').length, 2);
});

test('Merges: over 1,000 on GitHub are asked in halves; an ssh name is looked up; other sites are not asked', async () => {
  const { run, calls } = fakeRun((cli, args) => {
    if (cli === 'git') return 'origin\tgit@github.com-work:me/a.git (fetch)\nmirror\thttps://bitbucket.org/me/a.git (fetch)\n';
    if (cli === 'ssh') return 'user git\nhostname ssh.github.com\n';
    if (cli !== 'gh') return new Error('not asked');
    const [, from, to] = args.join(' ').match(/merged:(\S+)\.\.(\S+)/)!, whole = Date.parse(to) - Date.parse(from) > 9 * HOUR;
    return JSON.stringify({ data: { search: { issueCount: whole ? 1200 : 1, pageInfo: { hasNextPage: false }, nodes: [{ number: 1, title: 'x', url: `https://github.com/me/a/pull/${from}`, mergedAt: from, headRefName: 'b', body: '', repository: { nameWithOwner: 'me/a' } }] } } });
  });
  const m = new Merges(() => ['/r/a'], run), r = await m.between(T - 10 * HOUR, T);
  assert.deepEqual([r.changes.length, r.errors], [2, []]);
  assert.deepEqual([...(await m.where()).projects.get('/r/a')!], ['github.com/me/a']);
  assert.ok(!calls.some((c) => c[0] === 'glab'));
});

const items: UpdateItem[] = [{ group: 'done', project: 'a', title: 'Add x' }, { group: 'done', project: 'b', title: 'Fix y' }, { group: 'next', project: '', title: 'Check z' }];
const reply = (parts: unknown[]) => async () => ({ parts });

test('update message: a project or section nobody picked is dropped, and a picked section can not go missing', async () => {
  const good = [{ section: 'finished', project: 1, points: [' Y  works ', ''] }, { section: 'next', project: 2, points: ['Check z'] }];
  const m = await composeWith('claude', reply([...good, { section: 'finished', project: 9, points: ['made up'] }, { section: 'in progress', project: 0, points: ['made up'] }, { section: 'finished', project: 1, points: ['More'] }]))(items, 'en');
  assert.deepEqual(m, { done: [{ project: 'b', points: ['Y works', 'More'] }], doing: [], next: [{ project: '', points: ['Check z'] }] });
  await assert.rejects(composeWith('claude', reply(good.slice(0, 1)))(items, 'en'), /left out what is next/);
});

test('update message: the request is checked', () => {
  assert.equal(typeof readItems({ lang: 'fr', items }), 'string');
  assert.equal(typeof readItems({ lang: 'en', items: [] }), 'string');
  assert.equal(typeof readItems({ lang: 'en', items: [null] }), 'string');
  assert.equal(typeof readItems({ lang: 'en', items: [{ group: 'secret', project: '', title: 'x' }] }), 'string');
  assert.equal(typeof readItems({ lang: 'en', items: Array(501).fill(items[0]) }), 'string');
  assert.deepEqual(readItems({ lang: 'ar', items: [{ ...items[0], title: ' two\nlines ' }] }), { lang: 'ar', items: [{ ...items[0], title: 'two lines' }] });
});

test('server: the update message over HTTP; a Claude that fails is said, not hidden', async () => {
  const TOKEN = 'f'.repeat(64), H = { 'x-aw-token': TOKEN, 'content-type': 'application/json' };
  let fail = false, asked: AbortSignal | undefined, hang = false;
  const app = startServer({ ...parseConfig({ worlds: [{ id: 'w', name: 'W', repos: [tmp()] }] }), port: 0 }, TOKEN, { home: tmp(), procRoot: join(tmp(), 'none'),
    compose: async (i, lang, stop) => { asked = stop; if (hang) await new Promise((ok) => stop!.addEventListener('abort', ok)); if (fail) throw new Error('secret path'); return { done: [{ project: lang, points: i.map((x) => x.title) }], doing: [], next: [] }; } });
  await app.listen();
  try {
    const post = (body: unknown, headers: Record<string, string> = H, signal?: AbortSignal) => fetch(`http://127.0.0.1:${(app.server.address() as { port: number }).port}/api/updates/message`, { method: 'POST', headers, body: JSON.stringify(body), signal });
    assert.deepEqual(await (await post({ lang: 'ar', items: items.slice(0, 1) })).json(), { message: { done: [{ project: 'ar', points: ['Add x'] }], doing: [], next: [] } });
    assert.equal(asked!.aborted, false, 'a finished answer stops nothing');
    hang = true;
    const leave = new AbortController(), left = post({ lang: 'en', items }, H, leave.signal);
    asked = undefined;
    while (!asked) await new Promise((ok) => setTimeout(ok, 5));
    leave.abort();
    await assert.rejects(left);
    for (let n = 0; n < 400 && !(asked as AbortSignal).aborted; n++) await new Promise((ok) => setTimeout(ok, 5));
    assert.equal((asked as AbortSignal).aborted, true, 'leaving stops Claude');
    hang = false;
    assert.equal((await post({ lang: 'en', items: [] })).status, 400);
    assert.equal((await post({ lang: 'en', items }, { 'content-type': 'application/json' })).status, 401);
    fail = true;
    const r = await post({ lang: 'en', items });
    assert.deepEqual([r.status, await r.json()], [502, { error: 'Claude did not answer' }]);
  } finally { await app.close(); }
});

test('update message: a stop ends the Claude that is writing', async () => {
  const bin = join(tmp(), 'claude'), stop = new AbortController(), t0 = Date.now();
  writeFileSync(bin, '#!/bin/sh\nexec sleep 20\n', { mode: 0o755 });
  const r = composeWith(bin)([{ group: 'done', project: 'a', title: 'x' }], 'en', stop.signal);
  setTimeout(() => stop.abort(), 100);
  await assert.rejects(r, /SIGKILL/);
  assert.ok(Date.now() - t0 < 10_000);
});

test('Visits: away after 6 hours, the same on every device and after a restart, until it was seen', () => {
  const file = join(tmp(), 'visits.json');
  let now = T;
  const boot = () => new Visits(file, () => now);
  let v = boot();
  assert.equal(v.visit(), null, 'the first visit ever');
  now += 6 * HOUR - 1; assert.equal(v.visit(), null);
  const left = now;
  now += 6 * HOUR; const away = { from: left, to: now, seen: false };
  assert.deepEqual(v.visit(), away);
  now += 60_000; v = boot();
  assert.deepEqual(v.visit(), away, 'another device, after a restart');
  assert.deepEqual(v.visit(left), away, 'another time was seen, not this one');
  now += 8 * HOUR;
  const longer = { from: left, to: now, seen: false };
  assert.deepEqual(v.visit(), longer, 'never looked at: it goes on');
  assert.deepEqual(v.visit(away.to), longer, 'an old page saw only a part');
  assert.deepEqual(v.visit(longer.to), { ...longer, seen: true });
  assert.deepEqual(boot().visit(), { ...longer, seen: true }, 'still there to look at again');
  now += 7 * HOUR; const next = v.visit()!;
  v.visit(undefined, next.to);
  now += 60_000; v.visit();
  now += 7 * HOUR;
  assert.deepEqual(v.visit(), { from: now - 7 * HOUR, to: now, seen: false }, 'its page was open: the time you were here since is not away');
  v.visit(now);
  now += 90 * 24 * HOUR;
  assert.deepEqual(v.visit(), { from: now - 30 * 24 * HOUR, to: now, seen: false }, 'a month at most');
  writeFileSync(file, '{"last":');
  assert.equal(boot().visit(), null, 'a damaged file starts again');
});
