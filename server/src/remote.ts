import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from './child.ts';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** The login password for use away from this computer. Only an scrypt hash is stored (mode 0600). */
export class Password {
  private file: string;
  constructor(file: string) { this.file = file; }
  isSet(): boolean { return existsSync(this.file); }
  set(pw: string): void {
    const salt = randomBytes(16);
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileSync(this.file, JSON.stringify({ salt: salt.toString('hex'), hash: scryptSync(pw, salt, 32).toString('hex') }) + '\n', { mode: 0o600 });
  }
  clear(): void { rmSync(this.file, { force: true }); }
  check(pw: string): boolean {
    try {
      const { salt, hash } = JSON.parse(readFileSync(this.file, 'utf8'));
      return timingSafeEqual(scryptSync(pw, Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
    } catch { return false; }
  }
}

/**
 * Wrong-password brake for a login page that may be on the public internet. It counts failures for everyone
 * together (a tunnel hides the caller's address): 5 within 15 minutes locks logins for 15 minutes.
 */
export class LoginLimiter {
  private fails: number[] = [];
  private lockedUntil = 0;
  private now: () => number;
  constructor(now = Date.now) { this.now = now; }
  /** Milliseconds until logins open again, 0 when open. */
  locked(): number { return Math.max(0, this.lockedUntil - this.now()); }
  fail(): void {
    const t = this.now();
    this.fails = [...this.fails.filter((x) => t - x < 15 * 60_000), t];
    if (this.fails.length >= 5) { this.lockedUntil = t + 15 * 60_000; this.fails = []; }
  }
  ok(): void { this.fails = []; }
}

/** cloudflared on PATH or in ~/.local/bin, else null. */
export function findCloudflared(): string | null {
  for (const dir of [...(process.env.PATH ?? '').split(':'), join(homedir(), '.local', 'bin')]) {
    if (dir && existsSync(join(dir, 'cloudflared'))) return join(dir, 'cloudflared');
  }
  return null;
}

/** A Cloudflare quick tunnel (https://….trycloudflare.com) to this server. No account; the address changes each start. */
export class Tunnel {
  url: string | null = null;
  private child: ChildProcess | null = null;
  async start(bin: string, port: number, timeoutMs = 30_000): Promise<string> {
    if (this.url) return this.url;
    this.stop();
    const child = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    child.on('exit', () => { if (this.child === child) { this.child = null; this.url = null; } });
    return new Promise((ok, fail) => {
      let seen = '';
      const timer = setTimeout(() => { this.stop(); fail(new Error('cloudflared gave no address within 30 s')); }, timeoutMs);
      const read = (b: Buffer) => {
        seen = (seen + b.toString()).slice(-8192);
        const m = seen.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        if (m) { clearTimeout(timer); this.url = m[0]; ok(m[0]); }
      };
      child.stdout!.on('data', read);
      child.stderr!.on('data', read);
      child.once('error', (e) => { clearTimeout(timer); this.child = null; fail(e); });
      child.once('exit', (code) => { if (!this.url) { clearTimeout(timer); fail(new Error(`cloudflared exited (${code})`)); } });
    });
  }
  stop(): void { this.child?.kill(); this.child = null; this.url = null; }
  host(): string | null { return this.url ? new URL(this.url).host : null; }
}

/** A sign-in or failed try; `out` marks a browser signed out from the Devices page (ip and route are of who did it). */
export type AccessEntry = { at: number; device: string | null; ip: string; route: 'fixed link' | 'public link' | 'network' | 'this computer'; via: string; ok: boolean; agent: string; out?: true };

/** legacy: signed in before browsers had their own secret, so it still holds the shared token (see signOut). */
export type Browser = { device: string; first: number; last: number; ip: string; route: AccessEntry['route']; via: string; agent: string; legacy?: true };
/** A browser's sign-in: only a hash of its secret is kept. */
type BrowserSession = Browser & { hash: string };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** A sign-in cookie's lifetime (Max-Age), plus a day. */
const YEAR = 366 * 86_400_000;

/**
 * Who signed in (or tried), from where and how, kept in <home>/access.json (newest 500 tries), and each signed-in
 * browser's own secret, so one browser can be signed out without the others.
 */
export class AccessLog {
  private file: string;
  entries: AccessEntry[] = [];
  /** Last visit of browsers that signed in before each had its own secret (they still hold the shared token). */
  // Keyed by a browser's id from its cookie: objects with no prototype, so no id (`__proto__`) can reach anything else.
  seen: Record<string, number> = Object.create(null);
  sessions: Record<string, BrowserSession> = Object.create(null);
  /** Browsers signed out from the Devices page: their old shared-token cookie no longer lets them in. */
  out: Record<string, number> = Object.create(null);
  private dirty: NodeJS.Timeout | null = null;
  constructor(file: string) {
    this.file = file;
    try {
      const d = JSON.parse(readFileSync(file, 'utf8'));
      const bare = <T>(o: unknown) => Object.assign(Object.create(null), o) as Record<string, T>;
      this.entries = d.entries ?? []; this.seen = bare(d.seen); this.sessions = bare(d.sessions); this.out = bare(d.out);
    } catch { /* first run */ }
  }
  add(e: AccessEntry): void {
    this.entries = [e, ...this.entries].slice(0, 500);
    this.save(true);
  }
  /** Sign a browser in under its own secret, for its cookie; a new sign-in replaces its old secret. */
  signIn(device: string, from: Omit<Browser, 'device' | 'first' | 'last'>, at = Date.now()): string {
    const secret = randomBytes(24).toString('base64url');
    this.sessions[device] = { device, first: this.sessions[device]?.first ?? this.firstSeen(device) ?? at, last: at, ...from, hash: sha(secret) };
    for (const [d, s] of Object.entries(this.sessions)) if (at - s.last > YEAR) delete this.sessions[d];
    delete this.out[device];
    delete this.seen[device];
    this.save(true);
    return secret;
  }
  /** The browser's own secret is the one it signed in with. */
  valid(device: string | null, secret: string | null, at = Date.now()): boolean {
    const s = device ? this.sessions[device] : undefined;
    // Unused for longer than its cookie lives (a year): no longer valid, even if the cookie was copied.
    return !!s && !!secret && at - s.last < YEAR && timingSafeEqual(Buffer.from(s.hash), Buffer.from(sha(secret)));
  }
  /** A browser holding the shared token from before: allowed unless it was signed out (or since got its own secret). */
  legacyOk(device: string | null): boolean { return !device || (!this.sessions[device] && !this.out[device]); }
  /** A signed-in browser made a request: its last visit and current address, saved at most once a minute. */
  touch(device: string, from?: { ip: string; route: AccessEntry['route'] }, at = Date.now()): void {
    const s = this.sessions[device];
    if (at - (s?.last ?? this.seen[device] ?? 0) < 60_000 && (!s || !from || (s.ip === from.ip && s.route === from.route))) return;
    if (s) Object.assign(s, { last: at }, from); else this.seen[device] = at;
    this.save(false);
  }
  /** Its cookie stops working at once; returns whether it was signed in. */
  signOut(device: string, at = Date.now()): boolean {
    const was = !!this.sessions[device] || (this.legacyOk(device) && this.legacy().some((b) => b.device === device));
    if (!was) return false;
    delete this.sessions[device]; delete this.seen[device];
    this.out[device] = at;
    // A cookie lives a year at most: older sign-outs no longer need remembering.
    for (const [d, t] of Object.entries(this.out)) if (at - t > YEAR) delete this.out[d];
    this.save(true);
    return true;
  }
  /** Writes a pending save now (at shutdown). */
  flush(): void { if (this.dirty) { clearTimeout(this.dirty); this.dirty = null; this.save(true); } }
  private firstSeen(device: string): number | undefined {
    let first: number | undefined;
    for (const e of this.entries) if (e.ok && e.device === device) first = e.at;
    return first;
  }
  private save(now: boolean): void {
    const write = () => {
      this.dirty = null;
      try {
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
        // Written aside, then renamed: a crash mid-write must not lose every browser's sign-in.
        writeFileSync(`${this.file}.tmp`, JSON.stringify({ entries: this.entries, seen: this.seen, sessions: this.sessions, out: this.out }) + '\n', { mode: 0o600 });
        renameSync(`${this.file}.tmp`, this.file);
      } catch (e) { console.error('[agent-worlds] cannot save access log', (e as Error).message); }
    };
    if (now) { if (this.dirty) clearTimeout(this.dirty); write(); }
    else this.dirty ??= setTimeout(write, 5_000).unref();
  }
  /** Browsers from before per-browser secrets, rebuilt from the sign-in log. */
  private legacy(): Browser[] {
    const by = new Map<string, Browser>();
    for (const e of [...this.entries].reverse()) {
      if (!e.ok || !e.device || this.sessions[e.device] || this.out[e.device]) continue;
      const d = by.get(e.device);
      by.set(e.device, { device: e.device, first: d?.first ?? e.at, last: Math.max(this.seen[e.device] ?? 0, e.at), ip: e.ip, route: e.route, via: e.via, agent: e.agent, legacy: true });
    }
    return [...by.values()];
  }
  /** Every browser signed in now, newest sign-in first: an order that doesn't shift while someone picks one to sign out. */
  devices(): Browser[] {
    return [...Object.values(this.sessions).map(({ hash: _, ...b }) => b), ...this.legacy()].sort((a, b) => b.first - a.first);
  }
}

const RELEASES = 'https://github.com/cloudflare/cloudflared/releases/latest/download';
/** The official release file for this system, or null when there is none to install automatically. */
export function cloudflaredAsset(platform = process.platform, arch = process.arch): string | null {
  const a = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : null;
  if (!a) return null;
  if (platform === 'linux') return `cloudflared-linux-${a}`;
  if (platform === 'darwin') return `cloudflared-darwin-${a}.tgz`;
  return null;
}

/** Download cloudflared from Cloudflare's GitHub releases into `dir` (no admin rights), check it runs, return its path. */
export async function installCloudflared(dir = join(homedir(), '.local', 'bin'), base = RELEASES, asset = cloudflaredAsset()): Promise<string> {
  if (!asset) throw new Error(`no automatic install for ${process.platform}/${process.arch}; download it from Cloudflare`);
  const r = await fetch(`${base}/${asset}`, { signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`download failed (${r.status})`);
  const data = Buffer.from(await r.arrayBuffer());
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, 'cloudflared');
  const tmp = `${bin}.${process.pid}.download`;
  writeFileSync(tmp, data, { mode: 0o755 });
  if (asset.endsWith('.tgz')) {
    await run('tar', ['-xzf', tmp, '-C', dir]);
    rmSync(tmp, { force: true });
  } else renameSync(tmp, bin);
  chmodSync(bin, 0o755);
  await run(bin, ['--version']);
  return bin;
}

const run = (cmd: string, args: string[]) => new Promise<void>((ok, fail) => {
  execFile(cmd, args, { timeout: 30_000 }, (err) => (err ? fail(new Error(`${cmd} ${args[0]} failed: ${err.message}`)) : ok()));
});

/** tailscale on PATH (or the macOS app's CLI), else null. */
export function findTailscale(): string | null {
  for (const dir of (process.env.PATH ?? '').split(':')) if (dir && existsSync(join(dir, 'tailscale'))) return join(dir, 'tailscale');
  const mac = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
  return existsSync(mac) ? mac : null;
}

/** Runs a command; resolves with its output and exit code, never rejects (Tailscale explains itself in its output). */
const capture = (cmd: string, args: string[], timeout = 20_000) => new Promise<{ code: number; out: string }>((ok) => {
  execFile(cmd, args, { timeout }, (err, stdout, stderr) => ok({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout ?? ''}${stderr ?? ''}` }));
});

/**
 * Tailscale Funnel: a fixed https://<machine>.<tailnet>.ts.net address to this server, open to the internet.
 * tailscaled keeps it (`--bg`), so it outlives a restart of this server or the computer, until turned off.
 * Calls run one at a time, so a slow status read never overwrites what a later start or stop found.
 */
export class Funnel {
  /** This machine's Tailscale name, e.g. aidev.tail1234.ts.net; null when Tailscale is missing or logged out. */
  name: string | null = null;
  /** Set while the funnel's root on :443 points at this server. */
  host: string | null = null;
  /** The admin page to visit when the tailnet does not allow Funnel yet. */
  enableUrl: string | null = null;
  private bin: () => string | null;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(bin: () => string | null) { this.bin = bin; }
  url(): string | null { return this.host ? `https://${this.host}` : null; }
  private one<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Re-reads Tailscale. Throws, keeping what was known, when Tailscale can't be asked (daemon down, timeout). */
  refresh(port: number): Promise<void> { return this.one(() => this.read(port).then(() => {})); }

  /** The :443 web config for this machine, after updating name and host. */
  private async read(port: number): Promise<Record<string, any>> {
    const bin = this.bin();
    if (!bin) { this.name = this.host = null; return {}; }
    const [st, fs] = await Promise.all([capture(bin, ['status', '--json']), capture(bin, ['funnel', 'status', '--json'])]);
    let status: any, cfg: any;
    try { status = JSON.parse(st.out); cfg = JSON.parse(fs.out) ?? {}; }
    catch { throw new Error(`cannot read Tailscale's status: ${(st.code ? st.out : fs.out).trim().split('\n')[0] || 'no answer'}`); }
    const name = String(status.Self?.DNSName ?? '').replace(/\.$/, '') || null; // none while logged out
    const handlers: Record<string, any> = cfg.Web?.[`${name}:443`]?.Handlers ?? {};
    this.name = name;
    this.host = name && cfg.AllowFunnel?.[`${name}:443`] && handlers['/']?.Proxy === `http://127.0.0.1:${port}` ? name : null;
    return handlers;
  }

  start(port: number): Promise<string> {
    return this.one(async () => {
      const bin = this.bin();
      if (!bin) throw new Error('Tailscale is not installed on this computer');
      const root = (await this.read(port))['/'];
      if (this.host) return this.url()!;
      if (root && root.Proxy !== `http://127.0.0.1:${port}`) throw new Error(`Tailscale already serves something else at https://${this.name}/ (${root.Proxy ?? 'not this server'}); turn that off first`);
      const r = await capture(bin, ['funnel', '--bg', `http://127.0.0.1:${port}`]);
      await this.read(port);
      if (this.host) { this.enableUrl = null; return this.url()!; }
      const enable = r.out.match(/https:\/\/login\.tailscale\.com\/\S+/);
      if (enable) { this.enableUrl = enable[0]; throw new Error('Funnel is not allowed on your Tailscale network yet'); }
      throw new Error(r.out.trim().split('\n').slice(0, 4).join(' ') || `tailscale funnel failed (${r.code})`);
    });
  }

  /** Turns the funnel off only when its root is this server and nothing else shares :443 (that is someone else's). */
  stop(port: number): Promise<void> {
    return this.one(async () => {
      const bin = this.bin();
      if (!bin) return;
      const handlers = await this.read(port);
      if (!this.host) return;
      if (Object.keys(handlers).length > 1) throw new Error(`other services share https://${this.name}; turn off this server's part with the tailscale command`);
      const r = await capture(bin, ['funnel', '--https=443', 'off']);
      await this.read(port);
      if (this.host) throw new Error(r.out.trim() || 'tailscale funnel off failed');
    });
  }
}
