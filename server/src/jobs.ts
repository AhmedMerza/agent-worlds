import { readFile, readlink, stat } from 'node:fs/promises';
import { cpus, loadavg } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from './child.ts';
import { PANE_RE } from './sys.ts';

const run = promisify(execFile);
/** Running this long without real work before a job is said to look stuck. */
const QUIET_MS = 10 * 60_000;
/** Below this share of one core between two looks, a job is doing nothing but keeping its process alive. */
const BUSY_SHARE = 0.01;
/** Looks closer together than this say nothing about CPU use: ps counts whole seconds. */
const SAMPLE_MS = 60_000;

export type Proc = { pid: number; ppid: number; ageMs: number; cpuS: number; args: string };
export type Lane = 'test' | 'batch' | 'owner';
export type LocalJob = {
  id: string; lane: Lane; state: 'running' | 'waiting'; command: string; folder: string | null; pane: string | null;
  /** Start of the run, or of the wait. */ since: number;
  /** Since when it has done next to no work, once that is long enough to look stuck. */ quietSince: number | null;
};
export type CiJob = { id: string; project: string; ref: string; url: string | null; since: number; limitMs: number | null };
export type JobsInfo = {
  at: number; load: number; cpus: number;
  /** null: no shared job queue on this machine. */
  queue: { pausedSince: number | null; lanes: { lane: Lane; used: number; cap: number; waiting: number }[]; jobs: LocalJob[] } | null;
  /** null: no container tool, or it did not answer. */
  ci: CiJob[] | null;
};

export function parsePs(out: string): Proc[] {
  return out.split('\n').flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    return m ? [{ pid: +m[1], ppid: +m[2], ageMs: +m[3] * 1000, cpuS: +m[4], args: m[5] }] : [];
  });
}

/** The command a `heavy` queue process was given, or null for any other process. */
export function queuedCommand(args: string): string | null {
  const m = /^(?:\S*\/)?(?:ba)?sh \S*\/heavy (.+)$/.exec(args);
  return m ? m[1].replace(/^--detached-run \S+ /, '') : null;
}

const LANE: Record<string, Lane> = { queue: 'test', slot: 'test', 'queue-batch': 'batch', batch: 'batch', 'queue-owner': 'owner', owner: 'owner' };
/** The queue holds fd 8 on its lane's lock while it waits, and fd 9 on a slot while it runs. */
export function laneOf(dir: string, fd8: string | null, fd9: string | null): { lane: Lane; state: LocalJob['state'] } | null {
  const name = (p: string | null) => (p && dirname(p) === dir ? basename(p) : null);
  const q = name(fd8)?.replace(/\.lock$/, ''), s = name(fd9)?.replace(/\d+$/, '');
  // Both open: the head of the queue trying slots.
  if (q && LANE[q]) return { lane: LANE[q], state: 'waiting' };
  return s && LANE[s] ? { lane: LANE[s], state: 'running' } : null;
}

/** "1h30m0s" as GitLab Runner writes a job's time limit. */
export function goDuration(s: string): number | null {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s);
  return s && m ? ((+(m[1] ?? 0) * 60 + +(m[2] ?? 0)) * 60 + +(m[3] ?? 0)) * 1000 : null;
}

const L = 'com.gitlab.gitlab-runner';
const CI_FORMAT = ['{{.CreatedAt}}', ...['job.id', 'job.timeout', 'job.ref', 'job.url', 'project.id'].map((k) => `{{.Label "${L}.${k}"}}`)].join('\t');
/** One row per CI job: a job's helper containers share its id, the oldest says when it began. */
export function parseCi(out: string): CiJob[] {
  const jobs = new Map<string, CiJob>();
  for (const line of out.split('\n')) {
    const [created, id, limit = '', ref = '', url = '', project = ''] = line.split('\t');
    const t = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.\d+)? ([+-]\d\d)(\d\d)/.exec(created ?? '');
    if (!t || !id) continue;
    const since = Date.parse(`${t[1]}T${t[2]}${t[3]}:${t[4]}`);
    const web = /^https?:\/\//.test(url) ? url : null;
    const path = web ? new URL(web).pathname.split('/-/')[0].slice(1) : '';
    const was = jobs.get(id);
    jobs.set(id, { id, project: path || `project ${project}`, ref, url: web, since: was ? Math.min(was.since, since) : since, limitMs: goDuration(limit) });
  }
  return [...jobs.values()].sort((a, b) => a.since - b.since);
}

type JobsOptions = {
  procRoot?: string; now?: () => number; queueDir?: string; caps?: Record<Lane, number>;
  ps?: () => Promise<string>; containers?: () => Promise<string | null>; load?: () => number;
};

/** What runs on this machine now: jobs in the shared `heavy` queue, and GitLab CI jobs in containers. Read-only. */
export class Jobs {
  private o: JobsOptions;
  private seen = new Map<string, { at: number; cpuS: number; quietSince: number | null }>();
  private tool: string | null = null;
  private pending: Promise<JobsInfo> | null = null;
  constructor(o: JobsOptions = {}) { this.o = o; }
  private dir() { return this.o.queueDir ?? process.env.HEAVY_DIR ?? '/tmp/heavy-slots'; }
  private caps() { return this.o.caps ?? { test: Number(process.env.HEAVY_SLOTS) || 8, batch: Number(process.env.HEAVY_BATCH_SLOTS) || 3, owner: 1 }; }

  /** Several open pages share one look. */
  info(): Promise<JobsInfo> {
    return (this.pending ??= this.look().finally(() => { this.pending = null; }));
  }
  /** Called every minute, page open or not, or a job that went quiet hours ago would count from the moment you look. */
  async watch(): Promise<void> { if (await this.hasQueue()) await this.local(this.o.now?.() ?? Date.now()); }

  private async look(): Promise<JobsInfo> {
    const at = this.o.now?.() ?? Date.now();
    const [queue, ci] = await Promise.all([this.hasQueue().then((ok) => (ok ? this.queue(at) : null)), this.ci()]);
    return { at, load: this.o.load?.() ?? loadavg()[0], cpus: cpus().length, queue, ci };
  }
  private hasQueue() { return stat(this.dir()).then((s) => s.isDirectory(), () => false); }

  private async queue(at: number): Promise<JobsInfo['queue']> {
    const [jobs, pausedSince] = await Promise.all([this.local(at), stat(join(this.dir(), 'PAUSE')).then((s) => s.mtimeMs, () => null)]);
    const caps = this.caps();
    const lanes = (['test', 'batch', 'owner'] as const).map((lane) => {
      const mine = jobs.filter((j) => j.lane === lane), used = mine.filter((j) => j.state === 'running').length;
      return { lane, used, cap: caps[lane], waiting: mine.length - used };
    }).filter((l) => l.lane !== 'owner' || l.used + l.waiting); // a person's own lane: shown only in use
    return { pausedSince, lanes, jobs };
  }

  private async local(at: number): Promise<LocalJob[]> {
    // S: a process's CPU time includes its finished children, or a script running short commands would look idle.
    const procs = parsePs(await (this.o.ps?.() ?? run('ps', ['S', '-ww', '-eo', 'pid=,ppid=,etimes=,cputimes=,args='], { timeout: 10_000, maxBuffer: 32 << 20 }).then((r) => r.stdout)));
    const kids = new Map<number, Proc[]>();
    for (const p of procs) kids.set(p.ppid, [...kids.get(p.ppid) ?? [], p]);
    const root = this.o.procRoot ?? '/proc';
    const link = (pid: number, name: string) => readlink(join(root, String(pid), name)).catch(() => null);
    const jobs = (await Promise.all(procs.map(async (p): Promise<LocalJob | null> => {
      const command = queuedCommand(p.args);
      if (!command) return null;
      const [fd8, fd9, folder, env] = await Promise.all([link(p.pid, 'fd/8'), link(p.pid, 'fd/9'), link(p.pid, 'cwd'), readFile(join(root, String(p.pid), 'environ'), 'utf8').catch(() => '')]);
      const at8 = laneOf(this.dir(), fd8, fd9);
      if (!at8) return null;
      const pane = /(?:^|\0)TMUX_PANE=([^\0]*)/.exec(env)?.[1] ?? '';
      const child = (kids.get(p.pid) ?? []).filter((c) => !/^(sleep|flock) /.test(c.args)).sort((a, b) => b.ageMs - a.ageMs)[0];
      const running = at8.state === 'running';
      const since = at - (running && child ? child.ageMs : p.ageMs);
      const id = `${p.pid}`;
      const quiet = running ? this.quiet(id, at, since, treeCpu(p, kids)) : null;
      return { id, ...at8, command, folder, pane: PANE_RE.test(pane) ? pane : null, since, quietSince: quiet !== null && at - quiet >= QUIET_MS ? quiet : null };
    }))).filter((j) => j !== null);
    for (const id of this.seen.keys()) if (!jobs.some((j) => j.id === id && j.state === 'running')) this.seen.delete(id);
    // Oldest first: the queue serves in order of arrival.
    return jobs.sort((a, b) => a.since - b.since);
  }

  private quiet(id: string, at: number, since: number, cpuS: number): number | null {
    const was = this.seen.get(id);
    if (!was) {
      // First look (the server restarted): its whole life so far is the only evidence.
      const quietSince = cpuS < ((at - since) / 1000) * BUSY_SHARE ? since : null;
      this.seen.set(id, { at, cpuS, quietSince });
      return quietSince;
    }
    if (at - was.at < SAMPLE_MS) return was.quietSince;
    // Two whole seconds at least: ps rounds, so one second can be a few milliseconds.
    const busy = Math.abs(cpuS - was.cpuS) >= Math.max(2, ((at - was.at) / 1000) * BUSY_SHARE);
    const quietSince = busy ? null : was.quietSince ?? was.at;
    this.seen.set(id, { at, cpuS, quietSince });
    return quietSince;
  }

  private async ci(): Promise<CiJob[] | null> {
    if (this.o.containers) { const out = await this.o.containers(); return out === null ? null : parseCi(out); }
    for (const tool of this.tool ? [this.tool] : ['podman', 'docker']) {
      try {
        const { stdout } = await run(tool, ['ps', '--filter', `label=${L}.job.id`, '--format', CI_FORMAT], { timeout: 8000, maxBuffer: 4 << 20 });
        this.tool = tool;
        return parseCi(stdout);
      } catch { /* not installed, or busy: try the next */ }
    }
    return null;
  }
}

function treeCpu(p: Proc, kids: Map<number, Proc[]>): number {
  return p.cpuS + (kids.get(p.pid) ?? []).reduce((n, c) => n + treeCpu(c, kids), 0);
}
