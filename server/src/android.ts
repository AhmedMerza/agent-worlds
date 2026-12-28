import { createHash, randomInt } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFile, spawn, type ChildProcess } from './child.ts';

/**
 * Android phones over adb, and their live screen through scrcpy's server (github.com/Genymobile/scrcpy): it runs from
 * the phone's temp folder while a screen is open (nothing is installed) and sends H.264, which the browser decodes.
 * The client half of scrcpy's protocol is here; it must match this exact server version.
 */
export const SCRCPY_VERSION = '5.1';
const SCRCPY_URL = `https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_VERSION}/scrcpy-server-v${SCRCPY_VERSION}`;
const SCRCPY_SHA256 = '7adb82c9634e015df3b34d7eef44a2a0fde4cd2a5d302a886e438e47f15c1739';

/** adb on PATH, in $ANDROID_HOME / $ANDROID_SDK_ROOT, or the Android Studio default SDK; else null. */
export function findAdb(env = process.env, home = homedir()): string | null {
  const dirs = [...(env.PATH ?? '').split(':'), ...[env.ANDROID_HOME, env.ANDROID_SDK_ROOT, join(home, 'Android', 'Sdk'), join(home, 'Library', 'Android', 'sdk')].filter(Boolean).map((d) => join(d!, 'platform-tools'))];
  for (const d of dirs) if (d && existsSync(join(d, 'adb'))) return join(d, 'adb');
  return null;
}

export type Phone = {
  serial: string;
  /** device = ready; unauthorized = the phone has not accepted this computer yet; offline = connected but not answering. */
  state: string;
  transport: 'usb' | 'wifi' | 'emulator';
  name: string;
  /** Maker and model: the phone's own name can be anything its owner (or a repair tool) typed. */
  model: string | null;
  android: string | null;
  battery: number | null;
  /** Tap and type from the browser: off until turned on for this phone. */
  control: boolean;
};

/** `adb devices -l` lines into serial, state, transport and adb's model name. */
export function parseDevices(out: string): { serial: string; state: string; transport: Phone['transport']; model: string | null }[] {
  const list = [];
  for (const line of out.split('\n')) {
    const m = /^(\S+)\s+(device|unauthorized|offline|authorizing|connecting|no permissions)\b(.*)$/.exec(line.trim());
    if (!m) continue;
    const [, serial, state, rest] = m;
    const transport = serial.startsWith('emulator-') ? 'emulator' : /usb:/.test(rest) ? 'usb' : 'wifi';
    list.push({ serial, state, transport: transport as Phone['transport'], model: /model:(\S+)/.exec(rest)?.[1].replace(/_/g, ' ') ?? null });
  }
  return list;
}

/** The phone's own name (Settings › About phone), else its maker and model. Read-only queries. */
export function parseInfo(out: string, model: string | null): { name: string; model: string | null; android: string | null; battery: number | null } {
  const [deviceName, market, maker, prodModel, release, battery] = out.split('\n').map((l) => l.trim());
  const ok = (s: string | undefined) => !!s && s !== 'null';
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const made = ok(market) ? market : [ok(maker) ? cap(maker) : '', ok(prodModel) ? prodModel : model ?? ''].join(' ').trim() || null;
  const name = ok(deviceName) ? deviceName : made ?? 'Android phone';
  const level = /level:\s*(\d+)/.exec(battery ?? '')?.[1];
  return { name, model: made, android: ok(release) ? release : null, battery: level ? Number(level) : null };
}

const INFO_CMD = 'settings get global device_name; getprop ro.product.marketname; getprop ro.product.manufacturer; getprop ro.product.model; getprop ro.build.version.release; dumpsys battery | grep -m1 level';

const run = (cmd: string, args: string[], timeout = 15_000) => new Promise<string>((ok, fail) => {
  execFile(cmd, args, { timeout, maxBuffer: 64 << 20 }, (err, stdout, stderr) => (err ? fail(new Error(`${String(stderr).trim() || err.message}`)) : ok(String(stdout))));
});

/** The phones adb can see, plus which may be controlled from the browser (<home>/phones.json). */
export class Phones {
  private file: string;
  private info = new Map<string, { at: number; v: ReturnType<typeof parseInfo> }>();
  private control: Record<string, boolean> = {};
  adb: () => string | null;
  constructor(home: string, adb: () => string | null) {
    this.file = join(home, 'phones.json');
    this.adb = adb;
    try { this.control = JSON.parse(readFileSync(this.file, 'utf8')).control ?? {}; } catch { /* none yet */ }
  }
  async list(): Promise<Phone[]> {
    const adb = this.adb();
    if (!adb) return [];
    const out = await run(adb, ['devices', '-l'], 5_000).catch(() => null);
    const devices = parseDevices(out ?? '');
    // A Wi-Fi address or emulator name can come back as another device: its control permission doesn't outlive it.
    // Only after a listing that worked: a failed adb call is not "the phone went away".
    const forget = out === null ? [] : Object.keys(this.control).filter((s) => !/^\w+$/.test(s) && !devices.some((d) => d.serial === s));
    if (forget.length) { for (const s of forget) delete this.control[s]; this.saveControl(); }
    return Promise.all(devices.map(async (d) => {
      let i = this.info.get(d.serial);
      if (d.state === 'device' && (!i || Date.now() - i.at > 60_000)) {
        const v = parseInfo(await run(adb, ['-s', d.serial, 'shell', INFO_CMD], 5_000).catch(() => ''), d.model);
        this.info.set(d.serial, (i = { at: Date.now(), v }));
      }
      return { serial: d.serial, state: d.state, transport: d.transport, ...(i?.v ?? { name: d.model ?? d.serial, model: d.model, android: null, battery: null }), control: !!this.control[d.serial] };
    }));
  }
  /** A serial adb lists right now as ready; anything else from a URL is refused. */
  async ready(serial: string): Promise<Phone | null> {
    return (await this.list()).find((p) => p.serial === serial && p.state === 'device') ?? null;
  }
  canControl(serial: string): boolean { return !!this.control[serial]; }
  setControl(serial: string, on: boolean): void {
    if (on) this.control[serial] = true; else delete this.control[serial];
    this.saveControl();
  }
  private saveControl(): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileSync(`${this.file}.tmp`, JSON.stringify({ control: this.control }) + '\n', { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
  private shots = new Map<string, Promise<Buffer>>();
  /** A full-size PNG of the screen (read-only: screencap). Calls while one is running share it. */
  screenshot(serial: string): Promise<Buffer> {
    const running = this.shots.get(serial);
    if (running) return running;
    const adb = this.adb()!;
    const p = new Promise<Buffer>((ok, fail) => execFile(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', timeout: 15_000, maxBuffer: 64 << 20 }, (err, out) => (err ? fail(err) : ok(out))));
    const shared = p.finally(() => this.shots.delete(serial));
    this.shots.set(serial, shared);
    return shared;
  }
}

/** scrcpy's server file in <home>/bin, downloaded once and checked against its published SHA-256. */
export async function scrcpyServer(home: string, url = SCRCPY_URL, sha256 = SCRCPY_SHA256): Promise<string> {
  const file = join(home, 'bin', `scrcpy-server-v${SCRCPY_VERSION}`);
  const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  if (existsSync(file) && hash(readFileSync(file)) === sha256) return file;
  const r = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`could not download scrcpy's server (${r.status})`);
  const data = Buffer.from(await r.arrayBuffer());
  if (hash(data) !== sha256) throw new Error('the downloaded scrcpy server does not match its published checksum');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.download`, data);
  renameSync(`${file}.download`, file);
  return file;
}

// ---- scrcpy wire format (v5.1) ----

export type VideoEvent =
  | { kind: 'meta'; name: string; codec: string }
  | { kind: 'size'; width: number; height: number }
  | { kind: 'packet'; config: boolean; key: boolean; data: Buffer };

/**
 * The video socket, in order: a dummy byte (forward tunnel), the device name (64 bytes), the codec id (u32), then
 * session packets (12 bytes, top bit set: a new size, e.g. after rotating) and media packets (12-byte header + data).
 */
export class VideoParser {
  private buf: Buffer = Buffer.alloc(0);
  private stage: 'dummy' | 'name' | 'codec' | 'stream' = 'dummy';
  private name = '';
  push(chunk: Buffer): VideoEvent[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out: VideoEvent[] = [];
    for (;;) {
      const b = this.buf;
      if (this.stage === 'dummy') { if (b.length < 1) break; this.buf = b.subarray(1); this.stage = 'name'; continue; }
      if (this.stage === 'name') { if (b.length < 64) break; this.name = b.subarray(0, 64).toString('utf8').replace(/\0.*$/s, ''); this.buf = b.subarray(64); this.stage = 'codec'; continue; }
      if (this.stage === 'codec') {
        if (b.length < 4) break;
        out.push({ kind: 'meta', name: this.name, codec: b.subarray(0, 4).toString('latin1').replace(/^\0+/, '') });
        this.buf = b.subarray(4); this.stage = 'stream'; continue;
      }
      if (b.length < 12) break;
      if (b[0] & 0x80) { out.push({ kind: 'size', width: b.readUInt32BE(4), height: b.readUInt32BE(8) }); this.buf = b.subarray(12); continue; }
      const size = b.readUInt32BE(8);
      if (b.length < 12 + size) break;
      out.push({ kind: 'packet', config: !!(b[0] & 0x40), key: !!(b[0] & 0x20), data: Buffer.from(b.subarray(12, 12 + size)) });
      this.buf = b.subarray(12 + size);
    }
    return out;
  }
}

/** Android's key and touch action codes. */
export const ACTION = { down: 0, up: 1, move: 2 } as const;
export const KEY = { home: 3, back: 4, appSwitch: 187, wakeup: 224, enter: 66, del: 67, forwardDel: 112, tab: 61, escape: 111, up: 19, down: 20, left: 21, right: 22 } as const;

/** Control messages, byte for byte as scrcpy's own serializer tests expect. */
export const control = {
  key(action: number, keycode: number): Buffer {
    const b = Buffer.alloc(14); b[0] = 0; b[1] = action; b.writeUInt32BE(keycode, 2); return b; // repeat and meta state 0
  },
  text(s: string): Buffer {
    // At most 300 bytes (scrcpy's limit), cut between characters, never inside one.
    const chars = [...s].slice(0, 300); // 300 characters are at least 300 bytes
    let t = Buffer.from(chars.join(''), 'utf8');
    while (t.length > 300) { chars.pop(); t = Buffer.from(chars.join(''), 'utf8'); }
    const b = Buffer.alloc(5 + t.length); b[0] = 1; b.writeUInt32BE(t.length, 1); t.copy(b, 5); return b;
  },
  /** A finger (scrcpy's generic finger pointer id) at x,y on a w×h frame. */
  touch(action: number, x: number, y: number, w: number, h: number): Buffer {
    const b = Buffer.alloc(32);
    b[0] = 2; b[1] = action;
    b.writeBigUInt64BE(0xfffffffffffffffen, 2);
    const clamp = (v: number, max: number) => Math.min(Math.max(0, Math.round(v)), Math.max(0, max - 1));
    b.writeInt32BE(clamp(x, w), 10); b.writeInt32BE(clamp(y, h), 14);
    b.writeUInt16BE(w, 18); b.writeUInt16BE(h, 20);
    b.writeUInt16BE(action === ACTION.up ? 0 : 0xffff, 22);
    return b; // action button and buttons 0: a touch, not a mouse
  },
  back(action: number): Buffer { return Buffer.from([4, action]); },
  rotate(): Buffer { return Buffer.from([11]); },
};

/** keyFrames: ask for a key frame every 2 s. Some phones' encoders crash when asked, see attachScreen. */
export type ScreenOptions = { maxSize: number; bitRate: number; control: boolean; keyFrames: boolean };

/** One live screen: pushes the server, opens the adb tunnel, runs it, and emits VideoEvents until stop(). */
export class Screen extends EventEmitter {
  private proc: ChildProcess | null = null;
  private video: Socket | null = null;
  private ctl: Socket | null = null;
  private port: string | null = null;
  private remoteJar: string | null = null;
  private started = false;
  /** A picture arrived: this phone's encoder works with these options. */
  pictured = false;
  private stopped = false;
  private log = '';
  private adb: string; private serial: string; private jar: string; private o: ScreenOptions;
  constructor(adb: string, serial: string, jar: string, o: ScreenOptions) { super(); this.adb = adb; this.serial = serial; this.jar = jar; this.o = o; }

  async start(): Promise<void> {
    const s = ['-s', this.serial];
    const scid = randomInt(0, 0x7fffffff).toString(16).padStart(8, '0');
    // Its own file per run: the server deletes its file when it exits, which must not hit a newer run's.
    const remoteJar = `/data/local/tmp/agent-worlds-scrcpy-${scid}.jar`;
    // stop() may come while any step below is waiting: each step checks, and cleanup() undoes what exists so far.
    this.remoteJar = remoteJar;
    await run(this.adb, [...s, 'push', this.jar, remoteJar], 30_000);
    if (this.stopped) return this.cleanup();
    this.port = (await run(this.adb, [...s, 'forward', 'tcp:0', `localabstract:scrcpy_${scid}`])).trim();
    if (this.stopped) return this.cleanup();
    const args = [
      `scid=${scid}`, 'log_level=info', 'tunnel_forward=true', 'audio=false', `control=${this.o.control}`,
      'video_codec=h264', `max_size=${this.o.maxSize}`, `video_bit_rate=${this.o.bitRate}`, 'max_fps=30',
      // A key frame every 2 s (scrcpy's own is 10), so a viewer that dropped frames on a slow link recovers quickly.
      ...(this.o.keyFrames ? ['video_codec_options=i-frame-interval:int=2'] : []),
      // Never change the phone's state: no screen-on at start, no clipboard sync; the pushed file is removed at exit.
      'power_on=false', 'clipboard_autosync=false', 'cleanup=true',
    ];
    this.proc = spawn(this.adb, [...s, 'shell', `CLASSPATH=${remoteJar} app_process / com.genymobile.scrcpy.Server ${SCRCPY_VERSION} ${args.join(' ')}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (b: Buffer) => { this.log = (this.log + b.toString()).slice(-2000); };
    this.proc.stdout!.on('data', keep); this.proc.stderr!.on('data', keep);
    this.proc.once('exit', () => this.end(this.lastError() ?? 'the phone stopped sending its screen'));

    const parser = new VideoParser();
    this.video = await this.firstSocket();
    this.started = true; // the phone's server is running: it removes its own file when it exits
    if (this.stopped) return this.cleanup();
    this.video.on('data', (b: Buffer) => { for (const e of parser.push(b)) { if (e.kind === 'packet' && !e.config) this.pictured = true; this.emit('video', e); } });
    this.video.once('close', () => this.end(this.lastError() ?? 'the screen connection closed'));
    this.video.on('error', () => {});
    this.video.resume();
    if (this.o.control) {
      this.ctl = await this.socket();
      if (this.stopped) return this.cleanup();
      this.ctl.on('data', () => {}); // device messages (clipboard), unused
      this.ctl.on('error', () => {});
    }
  }
  send(msg: Buffer): void { if (this.ctl && !this.ctl.destroyed) this.ctl.write(msg); }
  stop(): void { this.end(null); }

  private lastError(): string | null {
    const m = /ERROR: (.+)/.exec(this.log);
    return m ? m[1].trim() : null;
  }
  private end(reason: string | null): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cleanup();
    this.emit('end', reason);
  }
  /** Closes the sockets, ends the phone's server and removes the adb forward; safe to call again. */
  private cleanup(): void {
    this.video?.destroy(); this.ctl?.destroy();
    this.proc?.kill();
    const port = this.port;
    this.port = null;
    if (port) run(this.adb, ['-s', this.serial, 'forward', '--remove', `tcp:${port}`]).catch(() => {});
    // Stopped before the phone's server took over its file: remove it ourselves, so nothing is left on the phone.
    if (this.remoteJar && !this.started) run(this.adb, ['-s', this.serial, 'shell', 'rm', '-f', this.remoteJar]).catch(() => {});
    this.remoteJar = null;
  }
  private socket(): Promise<Socket> {
    return new Promise((ok, fail) => { const c = connect(Number(this.port), '127.0.0.1', () => ok(c)); c.once('error', fail); });
  }
  /** The server takes a moment to start listening; until then adb accepts and drops the connection without a byte. */
  private async firstSocket(): Promise<Socket> {
    for (let i = 0; i < 200 && !this.stopped; i++) {
      const c = await this.socket().catch(() => null);
      const first = c && await new Promise<Buffer | null>((ok) => {
        c.once('data', ok); c.once('close', () => ok(null)); c.once('error', () => ok(null));
      });
      if (c && first) { c.pause(); c.unshift(first); return c; } // paused: start() resumes it once it listens
      c?.destroy();
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(this.lastError() ?? 'the phone did not start sending its screen');
  }
}
