import { inTurn } from '../src/sys.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { headerValue, listCommands } from '../src/commands.ts';
import { enterDelay } from '../src/sys.ts';
import { restoreUploads } from '../src/transcript.ts';
import { tmp } from './fixtures.ts';

const put = (f: string, text: string) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const md = (head: string) => `---\n${head}\n---\n\nbody\ndescription: not this\n`;

test('headerValue: plain, quoted, folded and missing values', () => {
  assert.equal(headerValue(md('name: a\ndescription: Does a: thing'), 'description'), 'Does a: thing');
  assert.equal(headerValue(md('description: "Quoted, here"\nname: a'), 'description'), 'Quoted, here');
  assert.equal(headerValue(md('description: >-\n  Two\n  lines\nname: a'), 'description'), 'Two lines');
  assert.equal(headerValue(md('name: a'), 'description'), null);
  assert.equal(headerValue('no header\ndescription: x', 'description'), null);
});

test('Claude: project, built-in, your own and enabled plugins; hidden skills left out; no name twice', async () => {
  const user = tmp(), repo = join(user, 'repo'), claude = join(user, '.claude'), plug = join(user, 'plug'), off = join(user, 'off');
  mkdirSync(join(repo, '.git'), { recursive: true });
  put(join(repo, '.claude', 'commands', 'deploy.md'), md('description: Ship it'));
  put(join(repo, 'sub', '.claude', 'skills', 'deep', 'SKILL.md'), md('description: In a subfolder'));
  put(join(claude, 'skills', 'claim', 'SKILL.md'), md(`description: ${'x'.repeat(500)}`));
  put(join(claude, 'commands', 'claim.md'), md('description: again'));
  put(join(claude, 'skills', 'hidden', 'SKILL.md'), md('user-invocable: false'));
  put(join(plug, 'skills', 'go', 'SKILL.md'), md('description: From a plugin'));
  put(join(off, 'skills', 'no', 'SKILL.md'), md('description: Disabled'));
  put(join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'kit@shop': true, 'off@shop': false } }));
  put(join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'kit@shop': [{ installPath: plug }], 'off@shop': [{ installPath: off }] } }));
  const got = await listCommands('claude', join(repo, 'sub'), { claude, codex: join(user, '.codex'), user });
  const at = (n: string) => got.find((c) => c.name === n);
  assert.deepEqual(got.filter((c) => c.from !== 'built-in').map((c) => [c.name, c.from]), [['/deep', 'project'], ['/deploy', 'project'], ['/claim', 'yours'], ['/kit:go', 'plugin']]);
  assert.equal(at('/deploy')!.description, 'Ship it');
  assert.equal(at('/claim')!.description.length, 200);
  assert.equal(at('/model')!.terminal, true);
  assert.equal(at('/compact')!.terminal, undefined);
  assert.ok(!at('/exit') && !at('/logout'), 'nothing that ends the session');
});

test('Codex: skills are typed as $name; an agent whose commands are unknown gets none', async () => {
  const user = tmp(), codex = join(user, '.codex');
  put(join(codex, 'skills', 'folder', 'SKILL.md'), md('name: claim\ndescription: Take an issue'));
  put(join(codex, 'skills', '.system', 'imagegen', 'SKILL.md'), md('name: imagegen\ndescription: Draw'));
  const homes = { claude: join(user, '.claude'), codex, user };
  assert.ok((await listCommands('codex', user, homes)).some((c) => c.name === '$imagegen' && c.from === 'built-in'), 'the skills Codex ships with');
  assert.deepEqual((await listCommands('codex', user, homes)).filter((c) => c.from === 'yours'), [{ name: '$claim', description: 'Take an issue', from: 'yours' }]);
  assert.deepEqual(await listCommands('kimi', user, homes), []);
});

const up = (n: number, ext = 'jpg') => `/home/me/.config/agent-worlds/uploads/176690000000${n}-0a1b2c3d.${ext}`;

test('Enter waits longer for each attached file, which Codex loads first', () => {
  assert.equal(enterDelay('hi'), 300);
  assert.equal(enterDelay(`hi\n${up(1)}\n${up(2)}\n${up(3)}`), 2100);
});

test('Codex: "[Image #n]" becomes the photo that was sent; unknown ones stay', () => {
  const you = (text: string) => ({ who: 'you' as const, text });
  const sent = [`look\n${up(1)}`, `look\n${up(2)}`, `both\n${up(3)}\n${up(4, 'mp4')}`];
  assert.deepEqual(restoreUploads([you('look\n[Image #1]'), you('look\n[Image #1]'), you('look\n[Image #2] '), you(`both\n[Image #3] \n${up(4, 'mp4')}`), you('other [Image #4]')], sent).map((t) => t.text),
    ['look\n[Image #1]', sent[0], sent[1], sent[2], 'other [Image #4]']);
});

test('two messages to one terminal are typed one after the other', async () => {
  const log: string[] = [];
  const type = (t: string, ms: number) => async () => { log.push(t); await new Promise((r) => setTimeout(r, ms)); log.push('Enter'); if (t === 'bad') throw new Error('gone'); return t; };
  const [a, bad, c, other] = await Promise.allSettled([inTurn('%1', type('a', 30)), inTurn('%1', type('bad', 1)), inTurn('%1', type('c', 1)), inTurn('%2', async () => { log.push('other'); return 'other'; })]);
  assert.deepEqual(log.filter((x) => x !== 'other'), ['a', 'Enter', 'bad', 'Enter', 'c', 'Enter'], 'also after one that failed');
  assert.ok(log.indexOf('other') < log.indexOf('Enter'), 'another terminal does not wait');
  assert.deepEqual([a.status, bad.status, c.status, other.status], ['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
});
