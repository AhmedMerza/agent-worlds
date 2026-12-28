import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import WebSocket from 'ws';
import { startServer } from '../src/server.ts';
import { parseConfig } from '../src/config.ts';
import { Captures, audioExt, chunks, extractWith, hintsFor, saveStream, type Capture, type CaptureView } from '../src/captures.ts';
import { cliFor, issueUrl, fileIssue } from '../src/issues.ts';
import { Todos } from '../src/updates.ts';
import { tmp } from './fixtures.ts';

const TOKEN = 'c'.repeat(64);
const H = { 'x-aw-token': TOKEN };
const J = { ...H, 'content-type': 'application/json' };

const todoList = () => new Todos(join(tmp(), 'todos.json'), { repos: () => ['/r', '/r2'], onChange: () => {}, onRemove: () => {} });

async function boot(opts: Record<string, unknown> = {}) {
  const repo = tmp(), other = tmp(), home = tmp();
  const cfg = { ...parseConfig({ worlds: [{ id: 'w', name: 'W', repos: [repo, other] }] }), port: 0 };
  const app = startServer(cfg, TOKEN, {
    home, procRoot: join(tmp(), 'none'),
    deps: { repoInfo: async (cwd: string) => ({ repo: cwd, branch: 'main', worktree: false, top: cwd }), branchOf: async () => 'main', tmuxSessionOf: async () => 'aw-x' },
    transcribe: async () => ({ text: 'Fix the login button. Also add dark mode to settings.', language: 'en', device: 'cuda' }),
    extract: async (_t: string, repos: string[]) => [{ title: 'Fix the login button', body: 'It does nothing on staging.', repo: repos[0], action: 'issue' }, { title: 'Add dark mode', body: '', repo: '/not/a/repo', action: 'issue' }],
    ...opts,
  });
  await app.listen();
  const port = (app.server.address() as { port: number }).port;
  return { app, home, repo, other, base: `http://127.0.0.1:${port}`, port };
}

const until = async (f: () => Promise<boolean>) => { for (let i = 0; i < 200; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };
const list = async (base: string) => ((await (await fetch(`${base}/api/captures`, { headers: H })).json()) as { captures: CaptureView[] }).captures;

test('capture: upload → transcribe → extract → review list; audio removed, transcript kept off the snapshot', async () => {
  const { app, base, repo, port, home } = await boot();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `aw_token=${TOKEN}`, origin: `http://127.0.0.1:${port}` } });
  const frames: any[] = [];
  ws.on('message', (d) => frames.push(JSON.parse(String(d))));
  await new Promise((r) => ws.once('open', r));
  try {
    const r = await fetch(`${base}/api/captures?name=note.m4a&fromRepo=${encodeURIComponent('/elsewhere')}`, { method: 'POST', headers: { ...H, 'content-type': 'audio/mp4' }, body: new Uint8Array(2048) });
    assert.equal(r.status, 200);
    const { capture } = await r.json() as { capture: CaptureView };
    assert.equal(capture.fromRepo, undefined, 'a fromRepo outside the worlds is ignored');
    await until(async () => (await list(base))[0]?.status === 'ready');
    const [c] = await list(base);
    assert.deepEqual(c.items.map((i) => [i.title, i.repo, i.status]), [['Fix the login button', repo, 'pending'], ['Add dark mode', null, 'pending']], 'an unknown repo from the extractor becomes null');
    assert.equal(c.hasTranscript, true);
    assert.equal((c as any).transcript, undefined);
    assert.equal((c as any).audioPath, undefined);
    const saved = JSON.parse(readFileSync(join(home, 'captures.json'), 'utf8')) as Capture[];
    assert.equal(saved[0].audioPath, undefined, 'audio deleted once ready');
    assert.match((await (await fetch(`${base}/api/captures/${c.id}/transcript`, { headers: H })).json() as { transcript: string }).transcript, /login button/);
    assert.ok(frames.some((f) => f.type === 'capture' && f.capture.status === 'ready' && f.capture.transcript === undefined), 'progress is broadcast without the transcript');
    assert.ok(frames.find((f) => f.type === 'snapshot').captures, 'snapshot carries captures');
  } finally { ws.close(); await app.close(); }
});

test('capture upload: refuses non-audio, empty and oversized bodies', async () => {
  const { app, base } = await boot();
  try {
    assert.equal((await fetch(`${base}/api/captures?name=x.sh`, { method: 'POST', headers: { ...H, 'content-type': 'text/plain' }, body: 'x' })).status, 415);
    assert.equal((await fetch(`${base}/api/captures?name=x.wav`, { method: 'POST', headers: H, body: new Uint8Array(0) })).status, 400);
    // Raw http: the declared size alone must be refused, before any body is read
    const status = await new Promise<number>((ok, fail) => {
      const r = request(`${base}/api/captures?name=x.wav`, { method: 'POST', headers: { ...H, 'content-length': String(501 * 1024 * 1024) } }, (res) => { ok(res.statusCode!); r.destroy(); });
      r.on('error', fail); r.flushHeaders();
    });
    assert.equal(status, 413);
    assert.equal((await fetch(`${base}/api/captures`, { method: 'POST', headers: H, body: 'x' })).status, 415, 'no name, no audio mime');
  } finally { await app.close(); }
});

test('filing: needs a project in the worlds, files once, a second press is refused, a CLI error keeps it pending', async () => {
  const filed: string[][] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let fail = false;
  const { app, base, repo, other } = await boot({
    fileIssue: async (r: string, t: string, b: string) => { filed.push([r, t, b]); await gate; if (fail) throw new Error('glab failed: 401'); return 'https://gitlab.example/g/p/-/issues/7'; },
  });
  try {
    await fetch(`${base}/api/captures?name=n.webm`, { method: 'POST', headers: H, body: 'abc' });
    await until(async () => (await list(base))[0]?.status === 'ready');
    const [c] = await list(base);
    const [a, b] = c.items;
    const file = (id: string) => fetch(`${base}/api/captures/${c.id}/items/${id}/file`, { method: 'POST', headers: H });
    const patch = (id: string, body: object) => fetch(`${base}/api/captures/${c.id}/items/${id}`, { method: 'PATCH', headers: J, body: JSON.stringify(body) });

    assert.equal((await file(b.id)).status, 400, 'no project picked');
    assert.equal((await patch(b.id, { repo: '/etc' })).status, 400, 'a repo outside the worlds is refused');
    assert.equal((await patch(b.id, { title: '' })).status, 400);
    assert.equal((await patch(b.id, { status: 'filed' })).status, 400, 'filed is set by filing only');

    const first = file(a.id);
    await until(async () => (await list(base))[0].items[0].status === 'filing');
    assert.equal((await file(a.id)).status, 409, 'second press while filing');
    assert.equal((await patch(a.id, { title: 'changed' })).status, 409, 'no edits while filing');
    release();
    assert.equal((await first).status, 200);
    assert.deepEqual(filed, [[repo, 'Fix the login button', 'It does nothing on staging.']]);
    const done = (await list(base))[0].items[0];
    assert.deepEqual([done.status, done.issueUrl], ['filed', 'https://gitlab.example/g/p/-/issues/7']);
    assert.equal((await file(a.id)).status, 409, 'already filed');

    fail = true;
    assert.equal((await patch(b.id, { repo: other, title: '-x leading dash' })).status, 200);
    assert.equal((await file(b.id)).status, 502);
    const kept = (await list(base))[0].items[1];
    assert.deepEqual([kept.status, kept.error], ['pending', 'glab failed: 401']);
    assert.equal((await patch(b.id, { status: 'dropped' })).status, 200);
  } finally { release(); await app.close(); }
});

test('restart: an unfinished capture runs again, a crash loop stops, a cut-off filing becomes check', async () => {
  const home = tmp(), file = join(home, 'captures.json'), audio = join(home, 'a.wav'), looped = join(home, 'b.wav');
  writeFileSync(audio, 'x'); writeFileSync(looped, 'x');
  const base = { createdAt: Date.now(), items: [] };
  writeFileSync(file, JSON.stringify([
    { ...base, id: 'again', status: 'transcribing', attempts: 1, audioPath: audio },
    { ...base, id: 'loop', status: 'transcribing', attempts: 2, audioPath: looped },
    { ...base, id: 'cut', status: 'ready', attempts: 0, items: [{ id: 'i', title: 't', body: '', repo: '/r', status: 'filing' }] },
    { ...base, id: 'old', createdAt: 0, status: 'ready', attempts: 0, items: [{ id: 'i', title: 't', body: '', repo: '/r', status: 'filed' }] },
    { id: 'junk' },
  ]));
  let runs = 0;
  const caps = new Captures(file, join(home, 'captures'), {
    transcribe: async () => { runs++; return { text: 'hello' }; }, extract: async () => [], fileIssue: async () => '',
    repos: () => ['/r'], onChange: () => {}, todos: todoList(),
  });
  await caps.idle();
  assert.equal(runs, 1, 'only the capture under the attempt cap runs');
  assert.equal(caps.all.get('again')!.status, 'ready');
  assert.deepEqual(caps.all.get('again')!.items, [], 'nothing found is ready with no items, not an error');
  assert.equal(caps.all.get('loop')!.status, 'failed');
  assert.equal(caps.all.get('cut')!.items[0].status, 'check');
  assert.ok(!caps.all.has('old') && !caps.all.has('junk'), 'old finished captures and malformed rows are dropped');
  assert.ok(existsSync(looped) && !existsSync(audio), 'a failed capture keeps its audio, a ready one drops it');
  assert.equal(typeof caps.retry('loop'), 'object');
  await caps.idle();
  assert.equal(caps.all.get('loop')!.status, 'ready');
});

test('transcription failure: capture failed with the reason, audio kept for retry', async () => {
  const { app, base } = await boot({ transcribe: async () => { throw new Error('cannot run python'); } });
  try {
    await fetch(`${base}/api/captures?name=n.ogg`, { method: 'POST', headers: H, body: 'abc' });
    await until(async () => (await list(base))[0]?.status === 'failed');
    const [c] = await list(base);
    assert.match(c.error!, /cannot run python/);
    assert.equal((await fetch(`${base}/api/captures/${c.id}`, { method: 'DELETE', headers: H })).status, 200);
    assert.deepEqual(await list(base), []);
  } finally { await app.close(); }
});

test('audioExt: name first, then mime; Safari mp4 and Android amr accepted, scripts refused', () => {
  assert.equal(audioExt('Voice 012.M4A', null), 'm4a');
  assert.equal(audioExt(null, 'audio/webm;codecs=opus'), 'webm');
  assert.equal(audioExt('blob', 'audio/mp4'), 'mp4');
  assert.equal(audioExt('rec.amr', 'application/octet-stream'), 'amr');
  assert.equal(audioExt(null, 'audio/mpeg'), 'mp3');
  assert.equal(audioExt('x.sh', 'text/plain'), null);
});

test('cliFor and issueUrl: github remotes use gh; the address is read out of glab chatter', () => {
  assert.equal(cliFor('git@github.com:AhmedMerza/agent-worlds.git\n'), 'gh');
  assert.equal(cliFor('https://github.com/a/b.git'), 'gh');
  assert.equal(cliFor('git@gitlab.com:x/y.git'), 'glab');
  assert.equal(cliFor('https://git.company.example/github.com/y.git'), 'glab', 'github.com in a path is not GitHub');
  assert.equal(issueUrl('Creating issue in g/p\n#7 Fix it (just now)\n https://gitlab.com/g/p/-/issues/7\n'), 'https://gitlab.com/g/p/-/issues/7');
  assert.equal(issueUrl('https://github.com/a/b/issues/12\n'), 'https://github.com/a/b/issues/12');
  assert.throws(() => issueUrl('error: 401'), /no issue address/);
});

test('extract: long transcripts go in pieces, projects by number, an out-of-range number is no project', async () => {
  const calls: string[] = [];
  const run = async (_b: string, _s: string, _sc: string, input: string) => { calls.push(input); return { items: [{ title: 'T', body: 'B', project: calls.length === 1 ? 1 : 9 }] }; };
  const text = 'Do the thing now. '.repeat(3000);
  assert.ok(chunks(text).every((c) => c.length <= 30_000) && chunks(text).join(' ').length >= text.trim().length - chunks(text).length);
  const items = await extractWith('claude', run)(text, ['/a/one', '/b/two'], '/b/two');
  assert.equal(calls.length, chunks(text).length);
  assert.match(calls[0], /0: a\/one\n1: b\/two/);
  assert.match(calls[0], /working in project 1/);
  assert.deepEqual(items[0], { title: 'T', body: 'B', repo: '/b/two', action: 'list' }, 'no action, or one we do not know, only goes on the list');
  assert.equal(items[1].repo, null);
});

test('fileIssue files in upstream when the repo has one, not in the fork origin points at', async () => {
  const repo = tmp(), bin = tmp(), log = join(bin, 'args');
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'http://gitlab.example/me/app.git']);
  execFileSync('git', ['-C', repo, 'remote', 'add', 'upstream', 'http://gitlab.example/team/app.git']);
  writeFileSync(join(bin, 'glab'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\necho 'https://gitlab.example/team/app/-/issues/3'\n`);
  chmodSync(join(bin, 'glab'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    assert.equal(await fileIssue(repo, '-x title', 'body'), 'https://gitlab.example/team/app/-/issues/3');
    assert.ok(readFileSync(log, 'utf8').split('\n').includes('--repo=http://gitlab.example/team/app.git'));
    execFileSync('git', ['-C', repo, 'remote', 'remove', 'upstream']);
    await fileIssue(repo, 't', 'b');
    assert.ok(readFileSync(log, 'utf8').split('\n').includes('--repo=http://gitlab.example/me/app.git'), 'origin when there is no upstream');
    // glab 1.85 prints a work_items address; and a reply with no address at all still counts as filed (exit 0 = created)
    writeFileSync(join(bin, 'glab'), `#!/bin/sh\necho ' - Creating issue in team/app' >&2\necho 'http://gitlab.example/team/app/-/work_items/4'\n`);
    assert.equal(await fileIssue(repo, 't', 'b'), 'http://gitlab.example/team/app/-/work_items/4');
    writeFileSync(join(bin, 'glab'), `#!/bin/sh\necho 'created'\n`);
    assert.equal(await fileIssue(repo, 't', 'b'), '');
  } finally { process.env.PATH = path; }
});

const deps = (over: Partial<ConstructorParameters<typeof Captures>[2]> = {}): ConstructorParameters<typeof Captures>[2] => ({
  todos: todoList(),
  transcribe: async () => ({ text: 'do x' }), extract: async () => [{ title: 'x', body: '', repo: '/r', action: 'issue' as const }],
  fileIssue: async () => 'https://g/p/-/issues/1', repos: () => ['/r'], onChange: () => {}, ...over,
});

test('saveStream: over the cap leaves no file; a write error fails the upload, not the server', async () => {
  const dir = tmp(), f = join(dir, 'a.wav');
  async function* body(n: number) { for (let i = 0; i < n; i++) yield Buffer.from('xxxx'); }
  assert.equal(await saveStream(body(3), f, 10), 'too-big');
  assert.ok(!existsSync(f), 'the partial file is removed');
  assert.equal(await saveStream(body(2), f, 10), 8);
  mkdirSync(join(dir, 'busy.wav')); // a directory where the file should go: the write stream errors
  await assert.rejects(saveStream(body(2), join(dir, 'busy.wav'), 10));
});

test('delete: refused while transcribing or while an item is filing', async () => {
  const home = tmp(), audio = join(home, 'a.wav');
  writeFileSync(audio, 'x');
  let go!: () => void, filed!: () => void;
  const transcribed = new Promise<void>((r) => { go = r; }), done = new Promise<void>((r) => { filed = r; });
  const caps = new Captures(join(home, 'captures.json'), join(home, 'captures'), deps({
    transcribe: async () => { await transcribed; return { text: 'do x' }; },
    fileIssue: async () => { await done; return 'https://g/p/-/issues/1'; },
  }));
  const c = caps.add(audio);
  assert.equal(caps.remove(c.id), 'still processing');
  go(); await caps.idle();
  const filing = caps.fileItem(c.id, caps.all.get(c.id)!.items[0].id);
  assert.equal(caps.remove(c.id), 'an item is being filed');
  filed(); await filing;
  assert.equal(caps.remove(c.id), null);
  assert.ok(!caps.all.has(c.id));
});

test('a broken captures.json never stops the server: unreadable or wrong-shaped content loads as nothing', () => {
  const badItem = [{ id: 'a', createdAt: 1, status: 'ready', items: [{ id: 'i', title: 1, body: '', repo: null, status: 'pending' }] }];
  for (const bad of ['{not json', '{}', 'null', JSON.stringify(badItem)]) {
    const home = tmp(), file = join(home, 'captures.json');
    writeFileSync(file, bad);
    assert.equal(new Captures(file, join(home, 'captures'), deps()).all.size, 0, bad);
  }
});

test('a CLI stopped mid-filing marks the item check, never pending, so it is not filed twice', async () => {
  const home = tmp(), audio = join(home, 'a.wav');
  writeFileSync(audio, 'x');
  let calls = 0;
  const caps = new Captures(join(home, 'captures.json'), join(home, 'captures'), deps({
    fileIssue: async () => { calls++; throw Object.assign(new Error('glab was stopped after 60 s'), { maybeFiled: true }); },
  }));
  const c = caps.add(audio);
  await caps.idle();
  const id = caps.all.get(c.id)!.items[0].id;
  assert.equal((await caps.fileItem(c.id, id)).status, 502);
  assert.equal(caps.all.get(c.id)!.items[0].status, 'check');
  assert.equal((await caps.fileItem(c.id, id)).status, 409);
  assert.equal(calls, 1);
});


/** A finished capture of one item per action, with the list it went to. */
async function heard(actions: ('list' | 'start' | 'issue')[], over: Parameters<typeof deps>[0] = {}) {
  const home = tmp(), audio = join(home, 'a.wav'), todos = todoList(), file = join(home, 'captures.json');
  writeFileSync(audio, 'x');
  const caps = new Captures(file, join(home, 'captures'), deps({ todos, extract: async () => actions.map((action) => ({ title: action, body: 'why', repo: '/r', action })), ...over }));
  const { id } = caps.add(audio);
  await caps.idle();
  const items = () => caps.all.get(id)!.items;
  return { caps, id, todos, file, items };
}

test('what was said goes on the to-do list; only an issue waits for you, and nothing starts by itself', async () => {
  const filed: string[] = [];
  const { todos, items, file } = await heard(['list', 'start', 'issue'], { fileIssue: async (_r, t) => { filed.push(t); return ''; } });
  assert.deepEqual(items().map((i) => [i.action, i.status]), [['list', 'listed'], ['start', 'listed'], ['issue', 'pending']]);
  assert.deepEqual(todos.list().map((t) => [t.title, t.note, t.repo, t.start]), [['list', 'why', '/r', undefined], ['start', 'why', '/r', undefined]]);
  assert.deepEqual(filed, []);
  // A restart keeps the link and adds nothing twice
  const again = new Captures(file, file + '-dir', deps({ todos }));
  assert.equal([...again.all.values()][0].items[1].status, 'listed');
  assert.equal(todos.list().length, 2);
});

test('taking an item off the list removes the to-do and keeps the text you changed there; Undo puts it back', async () => {
  const { caps, id, todos, items } = await heard(['list']);
  todos.edit(items()[0].todoId!, { title: 'better words', repo: '/r2' });
  assert.equal(caps.edit(id, items()[0].id, { title: 'x' }), 'it is on the to-do list: edit it there');
  assert.equal(typeof caps.edit(id, items()[0].id, { status: 'dropped' }), 'object');
  assert.deepEqual([todos.list().length, items()[0].title, items()[0].repo, items()[0].status], [0, 'better words', '/r2', 'dropped']);
  caps.edit(id, items()[0].id, { status: 'listed' });
  assert.deepEqual(todos.list().map((t) => t.title), ['better words']);
  todos.begin(items()[0].todoId!, 'aw-1', '/r');
  assert.match(caps.edit(id, items()[0].id, { status: 'dropped' }) as string, /session was started/);
  assert.equal(todos.list().length, 1, 'work in progress is not dropped from here');
});

test('an issue made from a to-do has its current text and takes it off the list; a failure leaves it there', async () => {
  const filed: string[] = [];
  let fail: object | null = {};
  const { caps, id, todos, items } = await heard(['list', 'list'], { fileIssue: async (_r, t) => { if (fail) throw Object.assign(new Error('401'), fail); filed.push(t); return 'https://g/p/-/issues/1'; } });
  const [a, b] = items();
  todos.edit(a.todoId!, { title: 'edited' });
  assert.equal((await caps.fileItem(id, a.id)).status, 502);
  assert.deepEqual([a.status, a.error, todos.list().length], ['listed', '401', 2]);
  fail = null;
  assert.equal((await caps.fileItem(id, a.id)).status, 200);
  assert.deepEqual([filed, a.status, todos.list().length], [['edited'], 'filed', 1]);
  // It may have been filed: once you say it was not, it is on the list as before, not there twice
  fail = { maybeFiled: true };
  await caps.fileItem(id, b.id);
  assert.equal(b.status, 'check');
  caps.edit(id, b.id, { status: 'pending' });
  assert.deepEqual([b.status, todos.list().length], ['listed', 1]);
  todos.edit(b.todoId!, { done: true });
  assert.equal((await caps.fileItem(id, b.id)).status, 409, 'a done one is not filed');
});

test('a list that is full leaves the item waiting with the reason, never lost', async () => {
  const { items } = await heard(['list'], { todos: { add: () => 'the list is full (1000)', get: () => undefined, remove: () => false } });
  assert.deepEqual([items()[0].status, items()[0].error], ['pending', 'the list is full (1000)']);
});

test('hints: each project name once, the command words always, and never too long to be read', () => {
  assert.equal(hintsFor(['/a/one', '/b/one', '/b/two/']), 'one, two, سوي إيشو, ابدأ, issue, session');
  const many = hintsFor(Array.from({ length: 200 }, (_, i) => `/r/some-project-${i}`));
  assert.ok(many.length < 500 && many.endsWith('session'));
});

test('a to-do you started on or changed while its issue is being filed stays on the list', async () => {
  let go!: () => void;
  const gate = new Promise<void>((r) => { go = r; });
  const { caps, id, todos, items } = await heard(['list', 'list', 'list'], { fileIssue: async () => { await gate; return 'https://g/p/-/issues/1'; } });
  const [a, b, c] = items(), ids = [a, b, c].map((i) => i.todoId!);
  const all = [a, b, c].map((i) => caps.fileItem(id, i.id));
  todos.begin(ids[0], 'aw-1', '/r');
  todos.edit(ids[1], { title: 'changed meanwhile' });
  go(); await Promise.all(all);
  assert.deepEqual(todos.list().map((t) => t.id), [ids[0], ids[1]]);
  assert.deepEqual([a.status, b.status, c.status], ['filed', 'filed', 'filed']);
});

test('"It was filed" keeps a to-do whose session was started', async () => {
  const { caps, id, todos, items } = await heard(['list'], { fileIssue: async () => { throw Object.assign(new Error('stopped'), { maybeFiled: true }); } });
  const [i] = items();
  await caps.fileItem(id, i.id);
  todos.begin(i.todoId!, 'aw-1', '/r');
  caps.edit(id, i.id, { status: 'dropped' });
  assert.deepEqual([i.status, i.todoId, todos.list().length], ['dropped', undefined, 1]);
});

test('details too long for a to-do are filed in full', async () => {
  const long = 'x'.repeat(15_000), filed: number[] = [];
  const { caps, id, items } = await heard(['list'], { extract: async () => [{ title: 't', body: long, repo: '/r', action: 'list' }], fileIssue: async (_r, _t, b) => { filed.push(b.length); return ''; } });
  await caps.fileItem(id, items()[0].id);
  assert.deepEqual(filed, [15_000]);
});
