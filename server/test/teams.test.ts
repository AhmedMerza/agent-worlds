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

    await start('top2', '%1'); // /clear in the top lead
    await start('sub2', '%2'); // and in the sub-lead
    assert.deepEqual([get('top2').led, get('sub2').led, get('sub2').reportsTo], [true, true, 'top2']);

    await app.close();
    app = startServer(cfg, token, opts);
    await start('top2', '%1'); await start('sub2', '%2');
    await app.listen();
    assert.deepEqual([get('top2').led, get('sub2').reportsTo], [true, 'top2']);
    assert.equal(await put('sub2', { reportsTo: null }), 200);
    assert.equal(get('sub2').reportsTo, null);
  } finally { await app.close(); }
});
