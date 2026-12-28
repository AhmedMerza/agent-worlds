import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './fixtures.ts';
import { Jobs, goDuration, laneOf, parseCi, queuedCommand } from '../src/jobs.ts';

const MIN = 60_000;
/** A fake queue folder and /proc, with the clock and the process list in the test's hands. */
function fixture() {
  const root = tmp('aw-jobs-'), dir = join(root, 'slots'), proc = join(root, 'proc');
  mkdirSync(dir); mkdirSync(proc);
  const s = { now: 1_800_000_000_000, ps: '', containers: null as string | null };
  const hold = (pid: number, fds: Record<number, string>, pane = '') => {
    mkdirSync(join(proc, String(pid), 'fd'), { recursive: true });
    for (const [fd, name] of Object.entries(fds)) symlinkSync(join(dir, name), join(proc, String(pid), 'fd', fd));
    symlinkSync('/work/repo', join(proc, String(pid), 'cwd'));
    writeFileSync(join(proc, String(pid), 'environ'), `SECRET=x\0TMUX_PANE=${pane}\0`);
  };
  const jobs = new Jobs({ procRoot: proc, queueDir: dir, caps: { test: 8, batch: 3, owner: 1 }, now: () => s.now, ps: async () => s.ps, containers: async () => s.containers, load: () => 5 });
  return { dir, proc, s, hold, jobs };
}

test('lists running and waiting jobs with their lane, start, folder and session, and never their environment', async () => {
  const f = fixture();
  f.hold(10, { 9: 'slot2' }, '%7'); f.hold(20, { 8: 'queue.lock' }); f.hold(30, { 8: 'queue-batch.lock', 9: 'batch1' });
  f.s.ps = ['10 1 1200 0 bash /x/heavy --detached-run /r/one php artisan test tests/A.php', '11 10 600 50 php artisan test tests/A.php',
    '20 1 300 0 bash /x/heavy npm test -- a b', '21 20 299 0 flock 8', '30 1 60 0 bash /x/heavy ./build.sh', '40 1 60 0 bash /x/heavy --wait one', '50 1 9 1 vim /x/heavy'].join('\n');
  const i = await f.jobs.info();
  assert.deepEqual(i.queue!.lanes, [{ lane: 'test', used: 1, cap: 8, waiting: 1 }, { lane: 'batch', used: 0, cap: 3, waiting: 1 }]);
  const one = i.queue!.jobs.find((j) => j.id === '10')!;
  assert.deepEqual(one, { id: '10', lane: 'test', state: 'running', command: 'php artisan test tests/A.php', folder: '/work/repo', pane: '%7', since: f.s.now - 10 * MIN, quietSince: null });
  assert.equal(i.queue!.jobs.find((j) => j.id === '20')!.since, f.s.now - 5 * MIN);
  assert.ok(!JSON.stringify(i).includes('SECRET')); assert.equal(i.queue!.pausedSince, null); assert.equal(i.ci, null);
  writeFileSync(join(f.dir, 'PAUSE'), ''); assert.ok((await f.jobs.info()).queue!.pausedSince);
});

test('a job looks stuck after ten minutes with next to no CPU, and stops looking stuck when it works again', async () => {
  const f = fixture(); f.hold(10, { 9: 'slot1' });
  const look = async (min: number, cpu: number) => {
    f.s.now = 1_800_000_000_000 + min * MIN;
    f.s.ps = `10 1 ${min * 60} 0 bash /x/heavy flutter test\n11 10 ${min * 60} 0 dart\n12 11 ${min * 60} ${cpu} flutter_tester`;
    return (await f.jobs.info()).queue!.jobs[0].quietSince;
  };
  const at = (min: number) => 1_800_000_000_000 + min * MIN;
  assert.equal(await look(1, 40), null); assert.equal(await look(2, 80), null);
  assert.equal(await look(8, 81), null, 'quiet, but not for long yet');
  assert.equal(await look(13, 81), at(2));
  assert.equal(await look(14, 120), null);
});

test('after a server restart, a job that hardly used any CPU in its whole life looks stuck at once', async () => {
  const f = fixture(); f.hold(10, { 9: 'slot1' });
  f.s.ps = '10 1 42000 0 bash /x/heavy flutter test\n11 10 42000 3 dart';
  assert.equal((await f.jobs.info()).queue!.jobs[0].quietSince, f.s.now - 42_000_000);
});

test('no queue folder on this computer: no queue, and CI still listed', async () => {
  const jobs = new Jobs({ queueDir: '/nonexistent/aw', ps: async () => { throw new Error('not asked'); }, containers: async () => '' });
  const i = await jobs.info(); assert.equal(i.queue, null); assert.deepEqual(i.ci, []); await jobs.watch();
});

test('CI jobs: one row per job from its oldest container; links only to web addresses', () => {
  const row = (time: string, id: string, url: string) => `2026-12-28 ${time}.15199483 +0300 +03\t${id}\t1h30m0s\tmaster\t${url}\t151`;
  const out = [row('10:51:28', '7', 'http://git.example.com/pos/app/-/jobs/7'), row('10:50:00', '7', 'http://git.example.com/pos/app/-/jobs/7'), row('10:52:00', '8', 'javascript:alert(1)'), '', 'junk'].join('\n');
  assert.deepEqual(parseCi(out), [
    { id: '7', project: 'pos/app', ref: 'master', url: 'http://git.example.com/pos/app/-/jobs/7', since: Date.parse('2026-12-28T10:50:00+03:00'), limitMs: 90 * MIN },
    { id: '8', project: 'project 151', ref: 'master', url: null, since: Date.parse('2026-12-28T10:52:00+03:00'), limitMs: 90 * MIN },
  ]);
  assert.equal(goDuration('40m0s'), 40 * MIN); assert.equal(goDuration(''), null); assert.equal(goDuration('soon'), null);
});

test('reads the queue process, not lookalikes', () => {
  assert.equal(queuedCommand('/usr/bin/bash /home/me/bin/heavy npm test'), 'npm test');
  for (const a of ['grep heavy x', 'bash /x/heavy-things run', 'bash /x/heavy']) assert.equal(queuedCommand(a), null);
  assert.equal(laneOf('/s', '/other/queue.lock', null), null);
  assert.deepEqual(laneOf('/s', null, '/s/owner1'), { lane: 'owner', state: 'running' });
});
