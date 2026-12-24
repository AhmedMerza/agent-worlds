import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer } from '../src/server.ts';
import { parseConfig } from '../src/config.ts';
import { ev, tmp } from './fixtures.ts';

test('leads stay leads after their workers end; reports-to is kept across /clear and a restart, and never makes a lead a worker', async () => {
  const root = tmp();
  writeFileSync(join(root, 'parents.json'), JSON.stringify({ 'old-worker': 'sub' })); // from before leads.json
  const cfg = { ...parseConfig({}), port: 0 };
  const token = 'i'.repeat(64);
  const opts = { home: root, deps: { repoInfo: async (cwd: string) => ({ repo: cwd, branch: 'main', worktree: false, top: cwd }), branchOf: async () => 'main', tmuxSessionOf: async () => 'aw-x' } };
  let app = startServer(cfg, token, opts);
  const start = (id: string, pane: string) => app.store.handle({ ...ev.start, session_id: id, cwd: root }, pane);
  const get = (id: string) => app.store.sessions.get(id)!;
  const put = async (id: string, body: unknown) => (await fetch(`http://127.0.0.1:${(app.server.address() as any).port}/api/sessions/${id}/reports-to`, { method: 'POST', headers: { 'x-aw-token': token, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
  const restart = async (...sessions: [string, string][]) => {
    await app.close();
    app = startServer(cfg, token, opts);
    for (const [id, pane] of sessions) await start(id, pane);
    await app.listen();
  };
  try {
    await start('top', '%1'); await start('sub', '%2'); await start('plain', '%3');
    await app.listen();
    assert.deepEqual([get('top').led, get('sub').led], [false, true], 'a lead from before is still one');

    const w = await app.store.addStarting({ tmuxSession: 'w', pane: '%9', dir: root, task: 'x', parent: 'top' });
    assert.equal(get('top').led, true);
    assert.equal(await put('sub', { reportsTo: encodeURIComponent(w) }), 404);
    assert.equal(await put(encodeURIComponent(w), { reportsTo: 'top' }), 400, 'a worker stays with its own lead');
    assert.equal(await put('sub', { reportsTo: w }), 400, 'nor can one have leads under it');

    assert.equal(await put('sub', { reportsTo: 'top' }), 200);
    assert.equal(get('sub').parent, null, 'a parent would get it ended when its turn is done');
    assert.equal(await put('top', { reportsTo: 'sub' }), 400, 'no circles');
    assert.equal(await put('sub', { reportsTo: 'sub' }), 400);
    assert.equal(await put('sub', {}), 400);
    assert.equal(await put('sub', { reportsTo: 'nobody' }), 404);

    // Straight after a restart, with nothing else saved in between
    await restart(['top', '%1'], ['sub', '%2']);
    assert.deepEqual([get('top').led, get('sub').reportsTo], [true, 'top'], 'saved when it was set');
    await start('third', '%4');
    assert.equal(await put('third', { reportsTo: 'sub' }), 200);
    assert.equal(await put('top', { reportsTo: 'third' }), 400, 'no longer circles either');

    await start('top2', '%1'); // /clear in the top lead
    await start('sub2', '%2'); // and in the sub-lead
    assert.deepEqual([get('top2').led, get('sub2').led, get('sub2').reportsTo], [true, true, 'top2']);

    await restart(['top2', '%1']);
    await start('top3', '%1'); // /clear before the sub-lead has reported in
    await start('sub2', '%2');
    assert.deepEqual([get('top3').led, get('sub2').reportsTo], [true, 'top3']);
    assert.equal(await put('sub2', { reportsTo: null }), 200);
    assert.equal(get('sub2').reportsTo, null);
    await restart(['top3', '%1'], ['sub2', '%2']);
    assert.equal(get('sub2').reportsTo, null, 'taken off for good');

    assert.equal(await put('sub2', { reportsTo: 'top3' }), 200);
    await restart(['top3', '%1']);
    await start('sub2', '%1'); // /resume of a lead that was under the one in this terminal
    assert.equal(get('sub2').reportsTo, null, 'not under itself');
    await restart(['sub2', '%1'], ['mid', '%5'], ['low', '%6']);
    assert.equal(get('sub2').reportsTo, null);

    assert.equal(await put('mid', { reportsTo: 'sub2' }), 200);
    assert.equal(await put('low', { reportsTo: 'mid' }), 200);
    await restart(['sub2', '%1'], ['mid', '%5']);
    await start('low', '%1'); // the same, two levels down
    assert.deepEqual([get('low').reportsTo, get('mid').reportsTo], [null, 'low'], 'no circle');

    await restart(['low', '%1']); // mid has ended
    await app.store.addStarting({ tmuxSession: 'w2', pane: '%8', dir: root, task: 'x', parent: 'low' });
    await start('mid', '%8'); // /resume of a lead in a worker's terminal
    assert.deepEqual([get('mid').parent, get('mid').reportsTo], ['low', null], 'a worker has only the lead that started it');
  } finally { await app.close(); }
});
