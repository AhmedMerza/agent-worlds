import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { parseConfig } from '../src/config.ts';
import { startServer } from '../src/server.ts';
import { AccessLog } from '../src/remote.ts';
import { VideoParser, control, parseDevices, parseInfo, scrcpyServer, ACTION, SCRCPY_VERSION } from '../src/android.ts';
import { tmp } from './fixtures.ts';

const TOKEN = 'd'.repeat(64);

test('control messages match scrcpy 5.1 byte for byte', () => {
  // Expected bytes from scrcpy's app/tests/test_control_msg_serialize.c (v5.1).
  assert.deepEqual([...control.key(ACTION.up, 66)], [0, 1, 0, 0, 0, 0x42, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...control.text('hello, world!')], [1, 0, 0, 0, 0x0d, ...Buffer.from('hello, world!')]);
  assert.equal(control.text('x'.repeat(400)).length, 5 + 300, 'scrcpy refuses text over 300 bytes');
  const ar = control.text('ب'.repeat(200)); // 2 bytes each: cut at 150 characters, not inside one
  assert.equal(ar.readUInt32BE(1), 300);
  assert.equal(ar.subarray(5).toString('utf8'), 'ب'.repeat(150));
  assert.equal(control.text('👍'.repeat(100)).subarray(5).toString('utf8'), '👍'.repeat(75));
  assert.deepEqual([...control.back(ACTION.up)], [4, 1]);
  assert.deepEqual([...control.rotate()], [11]);
  assert.deepEqual([...control.touch(ACTION.down, 100, 200, 1080, 1920)], [
    2, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe, // generic finger pointer id
    0, 0, 0, 0x64, 0, 0, 0, 0xc8, 0x04, 0x38, 0x07, 0x80, 0xff, 0xff, // 100,200 on 1080×1920, full pressure
    0, 0, 0, 0, 0, 0, 0, 0, // no mouse buttons
  ]);
  assert.deepEqual([...control.touch(ACTION.up, 1, 1, 2, 2)].slice(22, 24), [0, 0], 'no pressure on lift');
});

/** What the phone's server sends: dummy byte, 64-byte name, codec, a session packet, a config and a key frame. */
function phoneStream(name: string): Buffer {
  const meta = Buffer.alloc(64); meta.write(name);
  const session = Buffer.alloc(12); session[0] = 0x80; session.writeUInt32BE(1080, 4); session.writeUInt32BE(2400, 8);
  const pkt = (flags: number, data: Buffer) => { const h = Buffer.alloc(12); h[0] = flags; h.writeUInt32BE(data.length, 8); return Buffer.concat([h, data]); };
  return Buffer.concat([Buffer.from([0]), meta, Buffer.from('h264'), session, pkt(0x40, Buffer.from([0, 0, 0, 1, 0x67])), pkt(0x20, Buffer.from([0, 0, 0, 1, 0x65, 9]))]);
}

test('VideoParser: same events however the stream is split', () => {
  const bytes = phoneStream('Galaxy A16');
  const whole = new VideoParser().push(bytes);
  assert.deepEqual(whole.map((e) => e.kind), ['meta', 'size', 'packet', 'packet']);
  assert.deepEqual(whole[0], { kind: 'meta', name: 'Galaxy A16', codec: 'h264' });
  assert.deepEqual(whole[1], { kind: 'size', width: 1080, height: 2400 });
  assert.deepEqual([whole[2], whole[3]].map((e) => e.kind === 'packet' && [e.config, e.key, e.data.length]), [[true, false, 5], [false, true, 6]]);
  for (let cut = 1; cut < bytes.length; cut++) {
    const p = new VideoParser();
    assert.deepEqual([...p.push(bytes.subarray(0, cut)), ...p.push(bytes.subarray(cut))], whole, `split at ${cut}`);
  }
});

test('parseDevices and parseInfo: USB, Wi-Fi, emulator, unauthorized; the phone\'s own name first', () => {
  const list = parseDevices('List of devices attached\nR5GL120Q1FW            device usb:1-8 product:a16 model:SM_A165F device:a16 transport_id:3\n192.168.1.9:5555 device product:x model:Pixel_9 transport_id:4\nemulator-5554\tdevice product:sdk model:sdk_gphone64 transport_id:5\nABC unauthorized usb:1-2 transport_id:6\n\n');
  assert.deepEqual(list.map((d) => [d.serial, d.state, d.transport, d.model]), [
    ['R5GL120Q1FW', 'device', 'usb', 'SM A165F'], ['192.168.1.9:5555', 'device', 'wifi', 'Pixel 9'], ['emulator-5554', 'device', 'emulator', 'sdk gphone64'], ['ABC', 'unauthorized', 'usb', null],
  ]);
  assert.deepEqual(parseInfo('Galaxy A16\n\nsamsung\nSM-A165F\n15\n  level: 82\n', 'SM A165F'), { name: 'Galaxy A16', model: 'Samsung SM-A165F', android: '15', battery: 82 });
  assert.deepEqual(parseInfo('null\n\nsamsung\nSM-A165F\n15\n', null), { name: 'Samsung SM-A165F', model: 'Samsung SM-A165F', android: '15', battery: null });
  assert.equal(parseInfo('', 'Pixel 9').name, 'Pixel 9');
  assert.equal(parseInfo('Repair shop\nRedmi Note 12\nxiaomi\n23021RAA2Y\n13\n', null).model, 'Redmi Note 12', 'the marketing name when the phone has one');
  assert.equal(parseInfo('', null).model, null);
});

test('AccessLog: each browser has its own secret; signing one out leaves the others', () => {
  const log = new AccessLog(join(tmp(), 'access.json'));
  const from = { ip: '1.2.3.4', route: 'fixed link' as const, via: 'password', agent: 'Mac' };
  const T = Date.now() - 60_000;
  const mac = log.signIn('mac', from, T), phone = log.signIn('phone', { ...from, agent: 'Phone' }, T + 1000);
  log.touch('mac', { ip: '9.9.9.9', route: 'network' }, T + 30_000);
  assert.deepEqual(log.devices().map((d) => d.device), ['phone', 'mac'], 'newest sign-in first, however recently each was seen');
  assert.deepEqual(((d) => [d.ip, d.route, d.last])(log.devices().find((d) => d.device === 'mac')!), ['9.9.9.9', 'network', T + 30_000], 'a visit from somewhere else updates where it came from');
  log.touch('mac', { ip: '9.9.9.9', route: 'network' }, T + 50_000);
  assert.equal(log.devices().find((d) => d.device === 'mac')!.last, T + 30_000, 'same place within a minute: no write');
  assert.ok(log.valid('mac', mac) && log.valid('phone', phone));
  assert.equal(log.valid('mac', phone), false, 'one browser\'s secret does not open another');
  assert.equal(log.valid('mac', mac, T + 367 * 86_400_000), false, 'unused for over a year: expired, even with the right secret');
  assert.equal(log.legacyOk('mac'), false, 'with its own secret, the shared token no longer counts for it');
  assert.equal(log.signOut('phone'), true);
  assert.equal(log.valid('phone', phone), false);
  assert.ok(log.valid('mac', mac));
  assert.deepEqual(log.devices().map((d) => d.device), ['mac']);
  assert.equal(log.signOut('phone'), false, 'already out');
  // a browser from before (shared token): listed from the log, and signing it out blocks its old cookie
  log.add({ at: 1, device: 'old', ip: '5.6.7.8', route: 'network', via: 'QR code', ok: true, agent: 'Tablet' });
  assert.ok(log.legacyOk('old'));
  assert.ok(log.devices().some((d) => d.device === 'old'));
  assert.equal(log.signOut('old'), true);
  assert.equal(log.legacyOk('old'), false);
  // kept across restarts
  const again = new AccessLog((log as any).file);
  assert.ok(again.valid('mac', mac));
  assert.equal(again.legacyOk('old'), false);
  assert.ok(!readFileSync((log as any).file, 'utf8').includes(mac), 'only a hash is stored');
});

/** A fake adb (shell script) and a fake phone-side server on a local port: records what the server ran and received. */
async function fakePhone(home: string, crashesOnInterval = false) {
  const sockets: Socket[] = [];
  const received: Buffer[] = [];
  const tcp = createServer((s) => {
    sockets.push(s);
    if (crashesOnInterval) {
      const lines = readFileSync(log, 'utf8').split('\n');
      const runs = lines.filter((l) => l.includes('CLASSPATH='));
      if (runs.length < lines.filter((l) => l.includes(' forward tcp:0 ')).length) return void s.destroy(); // not listening yet
      // A crashing encoder: the phone answers with its name and codec, then dies before any picture.
      return void (runs.at(-1)!.includes('i-frame-interval') ? s.end(phoneStream('Pixel Test').subarray(0, 69)) : s.write(phoneStream('Pixel Test')));
    }
    if (sockets.length === 1) s.write(phoneStream('Pixel Test'));
    else s.on('data', (b: Buffer) => received.push(b));
  });
  await new Promise<void>((ok) => tcp.listen(0, '127.0.0.1', ok));
  const port = (tcp.address() as { port: number }).port;
  const adb = join(home, 'adb');
  const log = join(home, 'adb.log');
  writeFileSync(adb, `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in
  "devices -l") printf 'List of devices attached\\nemulator-5554 device product:sdk model:Pixel_Test transport_id:1\\n' ;;
  *" shell settings get"*) printf 'Pixel Test\\n\\nGoogle\\nPixel\\n16\\n  level: 50\\n' ;;
  *" forward tcp:0 "*) echo ${port} ;;
  *" exec-out screencap -p") printf 'PNGDATA' ;;
${crashesOnInterval ? `  *" shell CLASSPATH="*i-frame-interval*) sleep 0.3; exit 134 ;;\n` : ''}  *" shell CLASSPATH="*) exec sleep 30 ;;
esac
`);
  chmodSync(adb, 0o755);
  writeFileSync(join(home, 'jar'), 'fake');
  return { adb, jar: join(home, 'jar'), log, sockets, received, close: () => { for (const s of sockets) s.destroy(); tcp.close(); } };
}

const open = (url: string, headers: Record<string, string>) => new Promise<{ ws: WebSocket; msgs: (string | Buffer)[]; closed: Promise<number> }>((ok, fail) => {
  const ws = new WebSocket(url, { headers });
  const msgs: (string | Buffer)[] = [];
  const closed = new Promise<number>((done) => ws.on('close', (code) => done(code)));
  ws.on('message', (m, binary) => msgs.push(binary ? (m as Buffer) : String(m)));
  ws.once('open', () => ok({ ws, msgs, closed }));
  ws.once('unexpected-response', (_r, res) => fail(new Error(`HTTP ${res.statusCode}`)));
  ws.once('error', fail);
});
const until = async (cond: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(cond(), what);
};

test('Devices: browsers sign out one by one, their open sockets close, old shared-token cookies move over', async () => {
  const home = tmp();
  const app = startServer({ ...parseConfig({}), port: 0 }, TOKEN, { home, procRoot: join(home, 'none'), phoneAddresses: () => [], adb: null });
  await app.listen();
  const port = (app.server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const signIn = async () => {
    const r = await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual' });
    return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  };
  const get = (path: string, cookie: string) => fetch(base + path, { headers: { cookie } });
  try {
    const a = await signIn(), b = await signIn();
    assert.notEqual(a, b);
    const list = await (await get('/api/devices', a)).json();
    assert.equal(list.browsers.length, 2);
    assert.equal(list.adb, false);
    assert.equal(list.password, false, 'the page can say whether a password is set');
    const [bDev] = /aw_dev=([^;]+)/.exec(b)!.slice(1);
    const sock = await open(`ws://127.0.0.1:${port}/ws`, { cookie: b, origin: base });

    const out = await fetch(`${base}/api/devices/sign-out`, { method: 'POST', headers: { cookie: a, 'content-type': 'application/json' }, body: JSON.stringify({ device: bDev }) });
    assert.equal(out.status, 200);
    assert.equal(await sock.closed, 4001, 'its live socket is closed at once');
    const after = await (await get('/api/devices', a)).json();
    assert.deepEqual([after.entries[0].out, after.entries[0].device], [true, bDev], 'the sign-out is in the history');
    assert.equal((await get('/api/state', b)).status, 401, 'signed out');
    assert.equal((await get('/api/state', a)).status, 200, 'the other browser stays in');

    // a cookie holding the shared token (signed in before this change) still works, and the page load moves it over
    const legacy = await get('/', `aw_token=${TOKEN}; aw_dev=oldBrowser01`);
    const moved = legacy.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    assert.match(moved, /^aw_token=[\w-]{32}; aw_dev=oldBrowser01$/);
    assert.equal((await get('/api/state', moved)).status, 200);
    assert.equal((await get('/api/state', `aw_token=${TOKEN}; aw_dev=oldBrowser01`)).status, 401, 'now that it has its own, the shared token is no longer its key');
    // signing yourself out clears your cookies
    const self = await fetch(`${base}/api/devices/sign-out`, { method: 'POST', headers: { cookie: a, 'content-type': 'application/json' }, body: JSON.stringify({ device: /aw_dev=([^;]+)/.exec(a)![1] }) });
    assert.ok(self.headers.getSetCookie().some((c) => /^aw_token=; Max-Age=0/.test(c)));
    // a crafted device id is not used as a key: no session is found, and sign-out refuses it
    const proto = (await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual', headers: { cookie: 'aw_dev=__proto__' } })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    assert.equal((await get('/api/state', proto)).status, 200, 'an id like __proto__ is just a key');
    assert.equal((await get('/api/state', `aw_token=${TOKEN}; aw_dev=constructor`)).status, 200, 'and one with no session is a browser from before');
    const c = await signIn();
    const signOut = (headers: Record<string, string>, device: string) => fetch(`${base}/api/devices/sign-out`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ device }) });
    assert.equal((await signOut({ 'x-aw-token': TOKEN }, '__proto__')).status, 403, 'agents (shared token) cannot sign browsers out');
    assert.equal((await signOut({ cookie: c }, '__proto__')).status, 200);
    assert.equal((await get('/api/state', proto)).status, 401);
    assert.equal((await signOut({ cookie: c }, 'a b')).status, 400);
    assert.equal((await signOut({ cookie: c }, 'neverSignedIn1')).status, 404);
    // the move-over happens on the page only: assets load in parallel and must not each mint a secret
    assert.equal((await get('/assets/x.js', `aw_token=${TOKEN}; aw_dev=parallelOne1`)).headers.getSetCookie().length, 0);
    // a malformed cookie is no cookie, on a socket upgrade too (it used to crash the server)
    await assert.rejects(open(`ws://127.0.0.1:${port}/ws`, { cookie: 'aw_dev=%; aw_token=%', origin: base }), /HTTP 401/);
    assert.equal((await get('/api/state', c)).status, 200, 'still running');
    // agents and the CLI keep using the shared token header
    assert.equal((await fetch(`${base}/api/state`, { headers: { 'x-aw-token': TOKEN } })).status, 200);
  } finally { await app.close(); }
});

test('Devices: sign out all other browsers changes the shared key; this browser stays in, agents read the new key', async () => {
  const home = tmp();
  writeFileSync(join(home, 'token'), TOKEN + '\n');
  const app = startServer({ ...parseConfig({}), port: 0 }, TOKEN, { home, procRoot: join(home, 'none'), phoneAddresses: () => [{ address: '127.0.0.1', iface: 'lo', kind: 'lan' }], adb: null });
  await app.listen();
  const port = (app.server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const signIn = async () => (await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual' })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const state = (headers: Record<string, string>) => fetch(`${base}/api/state`, { headers }).then((r) => r.status);
  const others = (headers: Record<string, string>) => fetch(`${base}/api/devices/sign-out-others`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' });
  try {
    const me = await signIn(), other = await signIn();
    const old = `aw_token=${TOKEN}; aw_dev=oldBrowser01`; // signed in before browsers had their own secret
    const otherSock = await open(`ws://127.0.0.1:${port}/ws`, { cookie: other, origin: base });
    const oldSock = await open(`ws://127.0.0.1:${port}/ws`, { cookie: old, origin: base });
    const mySock = await open(`ws://127.0.0.1:${port}/ws`, { cookie: me, origin: base });
    const agentSock = await open(`ws://127.0.0.1:${port}/ws`, { 'x-aw-token': TOKEN, origin: base });
    const qr: string = (await (await fetch(`${base}/api/phone/pair`, { method: 'POST', headers: { cookie: me, 'content-type': 'application/json' }, body: JSON.stringify({ address: '127.0.0.1' }) })).json()).url;

    assert.equal((await others({ 'x-aw-token': TOKEN })).status, 403, 'agents cannot do it');
    const r = await others({ cookie: me });
    assert.equal(r.status, 200);
    assert.deepEqual([await otherSock.closed, await oldSock.closed, await agentSock.closed], [4001, 4001, 4001], 'their open pages close, and so does a socket on the old agent key');
    const key = readFileSync(join(home, 'token'), 'utf8').trim();
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.notEqual(key, TOKEN, 'a new shared key is on disk, where aw-hook and aw-mcp read it');
    assert.equal(await state({ cookie: me }), 200, 'this browser stays in');
    assert.equal(mySock.ws.readyState, WebSocket.OPEN, 'and its own page stays open');
    assert.equal(await state({ cookie: other }), 401);
    assert.equal(await state({ cookie: old }), 401, 'a cookie holding the old key no longer works');
    assert.equal(await state({ cookie: 'aw_token=' + TOKEN }), 401, 'not even without a browser id');
    assert.equal((await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual' })).status, 401, 'old links stop working');
    assert.equal((await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual', headers: { cookie: old } })).status, 401, 'also for a browser that still holds the old key');
    const kept = await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual', headers: { cookie: me } });
    assert.deepEqual([kept.status, kept.headers.get('location')], [302, '/'], 'a bookmarked old link still opens the browser that stayed in');
    assert.equal(await state({ 'x-aw-token': TOKEN }), 401);
    assert.equal(await state({ 'x-aw-token': key }), 200, 'agents keep working with the new key');
    assert.equal((await fetch(`${base}${new URL(qr).pathname}`, { redirect: 'manual' })).status, 401, 'an unused QR code stops working');
    const list = await (await fetch(`${base}/api/devices`, { headers: { cookie: me } })).json();
    assert.equal(list.browsers.length, 1);
    assert.equal(list.entries.filter((e: { out?: boolean }) => e.out).length, 1, "the listed browser's sign-out is in the history");
    mySock.ws.close();
  } finally { await app.close(); }
});

test('Devices: a browser still on the old key that signs the others out gets its own secret and stays in', async () => {
  const home = tmp();
  const app = startServer({ ...parseConfig({}), port: 0 }, TOKEN, { home, procRoot: join(home, 'none'), phoneAddresses: () => [], adb: null });
  await app.listen();
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  try {
    const old = `aw_token=${TOKEN}; aw_dev=oldBrowser01`;
    const sock = await open(`${base.replace('http', 'ws')}/ws`, { cookie: old, origin: base });
    const r = await fetch(`${base}/api/devices/sign-out-others`, { method: 'POST', headers: { cookie: old, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 200);
    const mine = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    assert.match(mine, /^aw_token=[\w-]{32}; aw_dev=oldBrowser01$/);
    assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: mine } })).status, 200);
    assert.notEqual(readFileSync(join(home, 'token'), 'utf8').trim(), TOKEN, 'the key changed');
    assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: old } })).status, 401, 'its old cookie no longer works');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(sock.ws.readyState, WebSocket.OPEN, 'its own page stays open');
    sock.ws.close();
  } finally { await app.close(); }
});

test('Devices: if the new key cannot be written, nobody is signed out and the old key still works', async () => {
  const home = tmp();
  writeFileSync(join(home, 'token'), TOKEN + '\n');
  mkdirSync(join(home, 'token.tmp')); // writing the key aside now fails
  const app = startServer({ ...parseConfig({}), port: 0 }, TOKEN, { home, procRoot: join(home, 'none'), phoneAddresses: () => [], adb: null });
  await app.listen();
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const signIn = async () => (await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual' })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  try {
    const me = await signIn(), other = await signIn();
    const r = await fetch(`${base}/api/devices/sign-out-others`, { method: 'POST', headers: { cookie: me, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 500);
    assert.match((await r.json()).error, /cannot write a new key/);
    assert.equal(readFileSync(join(home, 'token'), 'utf8').trim(), TOKEN);
    assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: other } })).status, 200, 'the other browser is still in');
    assert.equal((await fetch(`${base}/api/state`, { headers: { 'x-aw-token': TOKEN } })).status, 200, 'agents keep the old key');
  } finally { await app.close(); }
});

test('Devices: phones, screenshot, and a live screen whose control is off until turned on for that phone', async () => {
  const home = tmp();
  const phone = await fakePhone(home);
  const app = startServer({ ...parseConfig({}), port: 0 }, TOKEN, { home, procRoot: join(home, 'none'), phoneAddresses: () => [], adb: phone.adb, scrcpyServer: phone.jar });
  await app.listen();
  const port = (app.server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const H = { 'x-aw-token': TOKEN, 'content-type': 'application/json' };
  const post = (path: string, b: unknown) => fetch(base + path, { method: 'POST', headers: H, body: JSON.stringify(b) });
  const WH = { 'x-aw-token': TOKEN, origin: base };
  const browserCookie = (await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual' })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const asBrowser = (path: string, b: unknown) => fetch(base + path, { method: 'POST', headers: { cookie: browserCookie, 'content-type': 'application/json' }, body: JSON.stringify(b) });
  try {
    const list = await (await fetch(`${base}/api/devices`, { headers: H })).json();
    assert.deepEqual(list.phones, [{ serial: 'emulator-5554', state: 'device', transport: 'emulator', name: 'Pixel Test', model: 'Google Pixel', android: '16', battery: 50, control: false }]);
    assert.equal(await (await fetch(`${base}/api/devices/screenshot?serial=emulator-5554`, { headers: H })).text(), 'PNGDATA');
    assert.equal((await fetch(`${base}/api/devices/screenshot?serial=R5GL120Q1FW`, { headers: H })).status, 404, 'only phones adb lists');
    await assert.rejects(open(`ws://127.0.0.1:${port}/screen?serial=nope`, WH), /HTTP 404/);

    // view only: no control channel is opened, and input is ignored
    const view = await open(`ws://127.0.0.1:${port}/screen?serial=emulator-5554`, WH);
    await until(() => view.msgs.length >= 4, 'meta, size, config and key frame arrive');
    assert.deepEqual(JSON.parse(view.msgs[0] as string), { type: 'meta', name: 'Pixel Test', codec: 'h264', control: false, remote: false });
    assert.deepEqual(JSON.parse(view.msgs[1] as string), { type: 'size', width: 1080, height: 2400 });
    assert.deepEqual([(view.msgs[2] as Buffer)[0], (view.msgs[3] as Buffer)[0]], [1, 2], 'config flag, then key flag');
    view.ws.send(JSON.stringify({ t: 'touch', a: 0, x: 10, y: 10 }));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(phone.sockets.length, 1, 'only the video socket');
    const ran = readFileSync(phone.log, 'utf8');
    assert.match(ran, /control=false/);
    assert.match(ran, /power_on=false/, 'opening the screen does not wake the phone');
    assert.doesNotMatch(ran, /\b(install|uninstall|reboot|pm clear)\b/);

    // turning control on reopens the view with a control channel; a tap reaches the phone
    assert.equal((await post('/api/devices/phone-control', { serial: 'emulator-5554', on: true })).status, 403, 'an agent (shared token) cannot switch on input to a phone');
    assert.equal((await asBrowser('/api/devices/phone-control', { serial: 'emulator-5554', on: true })).status, 200);
    assert.equal(await view.closed, 4003);
    phone.sockets.length = 0;
    // an agent (shared token) may watch, but gets no control channel even with control on
    const agentView = await open(`ws://127.0.0.1:${port}/screen?serial=emulator-5554`, WH);
    await until(() => agentView.msgs.length >= 1, 'agent view meta');
    assert.equal(JSON.parse(agentView.msgs[0] as string).control, false);
    assert.equal(phone.sockets.length, 1, 'no control socket for an agent');
    phone.sockets.length = 0;
    const live = await open(`ws://127.0.0.1:${port}/screen?serial=emulator-5554`, { cookie: browserCookie, origin: base });
    assert.equal(await agentView.closed, 4002);
    await until(() => phone.sockets.length === 2 && live.msgs.length >= 2, 'video and control sockets');
    live.ws.send(JSON.stringify({ t: 'touch', a: 0, x: 540, y: 1200 }));
    live.ws.send(JSON.stringify({ t: 'key', k: 'home' }));
    live.ws.send(JSON.stringify({ t: 'key', k: 'constructor' })); // not a key: ignored
    live.ws.send(JSON.stringify({ t: 'touch', a: 1, x: 1e12, y: -5 })); // out of range: clamped, not a crash
    await until(() => Buffer.concat(phone.received).length >= 32 + 28 + 32, 'touch, key and clamped touch bytes');
    const got = Buffer.concat(phone.received);
    assert.deepEqual(got.subarray(0, 32), control.touch(0, 540, 1200, 1080, 2400));
    assert.deepEqual(got.subarray(32, 60), Buffer.concat([control.key(0, 3), control.key(1, 3)]));
    assert.deepEqual([got.readInt32BE(60 + 10), got.readInt32BE(60 + 14)], [1079, 0]);
    assert.equal(JSON.parse(readFileSync(join(home, 'phones.json'), 'utf8')).control['emulator-5554'], true, 'remembered');
    const pushed = readFileSync(phone.log, 'utf8').match(/push \S+ (\S+)/g)!;
    assert.equal(new Set(pushed).size, pushed.length, 'each run pushes its own file, so one run\'s cleanup cannot delete the next one\'s');
    assert.equal(pushed.length, 3);
    // a second window takes the phone over; the first is told why, and its run is cleaned up
    const second = await open(`ws://127.0.0.1:${port}/screen?serial=emulator-5554`, { cookie: browserCookie, origin: base });
    assert.equal(await live.closed, 4002);
    await until(() => (readFileSync(phone.log, 'utf8').match(/forward --remove/g) ?? []).length >= 3, 'all three earlier runs removed their adb forward');
    second.ws.close();
    await until(() => (readFileSync(phone.log, 'utf8').match(/forward --remove/g) ?? []).length >= 4, 'and the last one too');
  } finally { phone.close(); await app.close(); }
});

test('Devices: a phone whose encoder crashes on the key frame interval is retried without it, and remembered', async () => {
  const home = tmp();
  const phone = await fakePhone(home, true);
  const app = startServer({ ...parseConfig({}), port: 0 }, TOKEN, { home, procRoot: join(home, 'none'), phoneAddresses: () => [], adb: phone.adb, scrcpyServer: phone.jar });
  await app.listen();
  const port = (app.server.address() as { port: number }).port;
  const runs = () => readFileSync(phone.log, 'utf8').split('\n').filter((l) => l.includes('CLASSPATH=')).map((l) => l.includes('i-frame-interval'));
  const picture = (m: string | Buffer) => typeof m !== 'string' && m[0] === 2;
  try {
    for (const expected of [[true, false], [true, false, false]]) {
      const view = await open(`ws://127.0.0.1:${port}/screen?serial=emulator-5554`, { 'x-aw-token': TOKEN, origin: `http://127.0.0.1:${port}` });
      await until(() => view.msgs.some(picture), 'a picture arrives');
      assert.ok(!view.msgs.some((m) => typeof m === 'string' && JSON.parse(m).type === 'error'), 'no error shown');
      assert.deepEqual(runs(), expected, 'asked once, then never again for this phone');
      view.ws.close(); await view.closed;
    }
  } finally { phone.close(); await app.close(); }
});

test('control.text cuts a huge paste in linear time', () => {
  const t0 = performance.now();
  const b = control.text('ب'.repeat(60_000));
  assert.ok(performance.now() - t0 < 200, 'well under a second for 64 KB');
  assert.equal(b.readUInt32BE(1), 300);
});

test('scrcpyServer: refuses a download whose checksum differs, keeps and reuses one that matches', async () => {
  const home = tmp();
  const body = Buffer.from('server-bytes');
  let hits = 0;
  const srv = (await import('node:http')).createServer((_q, r) => { hits++; r.end(body); });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/s`;
  const good = (await import('node:crypto')).createHash('sha256').update(body).digest('hex');
  try {
    await assert.rejects(scrcpyServer(home, url, 'f'.repeat(64)), /checksum/);
    assert.equal(existsSync(join(home, 'bin', `scrcpy-server-v${SCRCPY_VERSION}`)), false, 'nothing kept');
    const file = await scrcpyServer(home, url, good);
    assert.equal(readFileSync(file, 'utf8'), 'server-bytes');
    await scrcpyServer(home, url, good);
    assert.equal(hits, 2, 'the kept file is reused');
  } finally { srv.close(); }
});
