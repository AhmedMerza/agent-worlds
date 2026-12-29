import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from './child.ts';
import { cliFor } from './issues.ts';

/**
 * What was done in a period, and what to do next. Three sources:
 * - merged pull requests, asked from GitHub and GitLab each time, so days before this feature existed work too;
 * - WorkLog: which hours each session worked, for work that never became a pull request;
 * - Todos: your own list. One started from here ticks itself when its session's branch is merged.
 */

const YEAR = 365 * 24 * 3600_000;
const HOUR = 3600_000;

function save(file: string, rows: unknown[]) {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const fd = openSync(file + '.tmp', 'w', 0o600);
    try { writeFileSync(fd, JSON.stringify(rows)); fsyncSync(fd); } finally { closeSync(fd); } // on the disk before it takes the place of the good one
    renameSync(file + '.tmp', file);
  } catch (e) { console.error(`[agent-worlds] cannot save ${file}`, (e as Error).message); }
}
/** Only rows of the right shape: a hand-edited file must not take the server down. What can't be read is set aside, never written over. */
function load<T>(file: string, ok: (r: any) => boolean): T[] {
  let rows: T[] = [], why = 'some entries are damaged';
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(v)) { rows = v.filter((r) => !!r && ok(r)); if (rows.length === v.length) return rows; }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    why = (e as Error).message;
  }
  const aside = `${file}.bad-${Date.now()}`;
  try { renameSync(file, aside); console.error(`[agent-worlds] ${file}: ${why}. Kept as ${aside}`); if (rows.length) save(file, rows); }
  catch (e) { console.error(`[agent-worlds] ${file}: ${why}, and it cannot be set aside`, (e as Error).message); }
  return rows;
}
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** The parts of a session both lists read. */
export type Seen = {
  id: string; repo: string; repoName: string; branch: string | null; label: string | null; task: string | null; state: string;
  parent: string | null; tmux: { session: string | null } | null; direct: string | null;
  /** The branch it committed to in another checkout, such as a worktree it made itself. */
  workBranch?: string | null;
};
/** Many sessions sit on these: a merge from one says nothing about the session. */
const SHARED = new Set(['main', 'master', 'dev', 'develop', 'staging', 'HEAD']);
const addBranch = (list: string[], b: string | null): boolean => !!b && !SHARED.has(b) && !list.includes(b) && !!list.push(b);

// --- Work log ------------------------------------------------------------------------------------------

export type Work = { id: string; repo: string; title: string; branches: string[]; hours: number[] };

/** A first message is often a pasted notice or a tag, not a name. */
const titleOf = (s: Seen): string => s.label || (s.task && !/^\s*[<[]/.test(s.task) ? s.task : `Work in ${s.repoName}`);

/** Which hours each session worked, kept after it ends, is cleared or the server restarts. Workers count as their lead's work. */
export class WorkLog {
  private rows = new Map<string, Work>();
  private file: string;
  private now: () => number;
  private timer: NodeJS.Timeout | null = null;

  constructor(file: string, now = Date.now) {
    this.file = file; this.now = now;
    const old = (now() - YEAR) / HOUR;
    for (const r of load<Work>(file, (r) => typeof r.id === 'string' && typeof r.repo === 'string' && typeof r.title === 'string' && strings(r.branches)
      && Array.isArray(r.hours) && r.hours.length > 0 && r.hours.every(Number.isInteger))) if (r.hours.at(-1)! > old) this.rows.set(r.id, r);
  }

  see(s: Seen) {
    if (s.id.startsWith('starting:')) return;
    let r = this.rows.get(s.parent ?? s.id), changed = false;
    if (s.parent) { // its lead's work: only its branch is noted, so a merge of it counts for the lead
      if (r && [s.branch, s.workBranch ?? null].map((b) => addBranch(r!.branches, b)).includes(true)) this.later();
      return;
    }
    if (s.state === 'working') {
      const hour = Math.floor(this.now() / HOUR);
      if (!r) this.rows.set(s.id, r = { id: s.id, repo: s.repo, title: '', branches: [], hours: [] });
      if (r.hours.at(-1) !== hour) { r.hours.push(hour); changed = true; }
    }
    if (!r) return;
    const title = titleOf(s);
    if (r.title !== title) { r.title = title; changed = true; }
    for (const b of [s.branch, s.workBranch ?? null]) if (addBranch(r.branches, b)) changed = true;
    if (changed) this.later();
  }
  /** Seen for every tool call of every session: the file is written at most once per 10 s. */
  private later() { this.timer ??= setTimeout(() => this.flush(), 10_000).unref(); }

  between(from: number, to: number): Work[] {
    return [...this.rows.values()].filter((r) => r.hours.some((h) => h * HOUR < to && (h + 1) * HOUR > from)).sort((a, b) => b.hours.at(-1)! - a.hours.at(-1)!);
  }

  flush() {
    if (!this.timer) return;
    clearTimeout(this.timer); this.timer = null;
    save(this.file, [...this.rows.values()]);
  }
}

// --- Visits --------------------------------------------------------------------------------------------

/** shown: its page was open, but not closed yet. */
export type Away = { from: number; to: number; seen: boolean; shown?: boolean };
const AWAY_MS = 6 * HOUR, AWAY_MAX = 30 * 24 * HOUR;

/** When you last used Agent Worlds, on any device, kept over a restart. After 6 hours without a visit you were away. The last time away is kept once seen, to look at again. */
export class Visits {
  private file: string;
  private now: () => number;
  private last: number | null = null;
  private away: Away | null = null;

  constructor(file: string, now = Date.now) {
    this.file = file; this.now = now;
    const time = (t: unknown) => Number.isInteger(t);
    const r = load<{ last: number; away: Away | null }>(file, (r) => time(r.last) && (r.away === null || (time(r.away?.from) && time(r.away?.to) && typeof r.away?.seen === 'boolean')))[0];
    if (r) { this.last = r.last; this.away = r.away; }
  }

  /** You are here. seen: the end of the away time you are done with; shown: of the one whose page was open. */
  visit(seen?: number, shown?: number): Away | null {
    const now = this.now();
    if (this.away && seen === this.away.to) this.away = { ...this.away, seen: true };
    if (this.away && shown === this.away.to) this.away = { ...this.away, shown: true };
    if (this.last !== null && now - this.last >= AWAY_MS) this.away = { from: Math.max(this.away && !this.away.seen && !this.away.shown ? this.away.from : this.last, now - AWAY_MAX), to: now, seen: false }; // one you never looked at goes on
    this.last = now;
    save(this.file, [{ last: this.last, away: this.away }]);
    return this.away;
  }
}

// --- To-dos --------------------------------------------------------------------------------------------

export type Todo = {
  id: string; title: string; note: string; repo: string | null; createdAt: number; doneAt: number | null;
  /** The pull request whose merge ticked it. */
  doneBy?: string;
  /** The session started from it: its terminal until the conversation is known, then the conversation. */
  start?: {
    at: number; terminal: string; sessionId: string | null; branches: string[];
    /** The folder it was started in: the to-do's own project can be changed later. */
    repo?: string;
    /** The branch that folder was already on: its merge is about earlier work. */
    skip?: string | null;
    /** You put the to-do back then: only a later merge ticks it. */
    after?: number;
  };
};
export const TODO_TITLE = 250, TODO_NOTE = 10_000, TODO_MAX = 1000;

export class Todos {
  private all = new Map<string, Todo>();
  private file: string;
  private d: { repos: () => string[]; onChange: (t: Todo) => void; onRemove: (id: string) => void; now?: () => number };

  constructor(file: string, deps: Todos['d']) {
    this.file = file; this.d = deps;
    for (const t of load<Todo>(file, (t) => typeof t.id === 'string' && typeof t.title === 'string' && typeof t.note === 'string' && (t.repo === null || typeof t.repo === 'string')
      && Number.isFinite(t.createdAt) && (t.doneAt === null || Number.isFinite(t.doneAt))
      && (t.start === undefined || (!!t.start && Number.isFinite(t.start.at) && typeof t.start.terminal === 'string' && strings(t.start.branches) && (t.start.after === undefined || Number.isFinite(t.start.after)))))) {
      this.all.set(t.id, t);
    }
    this.prune();
  }

  /** Done ones are kept for a year. */
  private prune() { for (const t of this.all.values()) if (t.doneAt && this.now() - t.doneAt >= YEAR) this.all.delete(t.id); }

  private now() { return (this.d.now ?? Date.now)(); }
  list(): Todo[] { return [...this.all.values()]; }
  get(id: string): Todo | undefined { return this.all.get(id); }

  private changed(t: Todo): Todo { save(this.file, this.list()); this.d.onChange(t); return t; }

  /** Why `p` can't be written, else null. */
  private bad({ title, note, repo, done }: Record<string, unknown>): string | null {
    if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.length > TODO_TITLE)) return `title must be 1-${TODO_TITLE} characters`;
    if (note !== undefined && (typeof note !== 'string' || note.length > TODO_NOTE)) return `note must be at most ${TODO_NOTE} characters`;
    if (repo !== undefined && repo !== null && !(typeof repo === 'string' && this.d.repos().includes(repo))) return 'not a repo of any world';
    if (done !== undefined && typeof done !== 'boolean') return 'done must be true or false';
    return null;
  }

  add(p: Record<string, unknown>): string | Todo {
    const err = p.title === undefined ? 'title is required' : this.bad(p);
    if (err) return err;
    this.prune();
    if (this.list().filter((t) => !t.doneAt).length >= TODO_MAX) return `the list is full (${TODO_MAX})`;
    const t: Todo = { id: `${this.now().toString(36)}-${randomBytes(4).toString('hex')}`, title: (p.title as string).trim(), note: ((p.note as string) ?? '').trim(), repo: (p.repo as string) ?? null, createdAt: this.now(), doneAt: null };
    this.all.set(t.id, t);
    return this.changed(t);
  }

  edit(id: string, p: Record<string, unknown>): string | Todo {
    const t = this.all.get(id);
    if (!t) return 'no such to-do';
    const err = this.bad(p);
    if (err) return err;
    if (p.title !== undefined) t.title = (p.title as string).trim();
    if (p.note !== undefined) t.note = (p.note as string).trim();
    if (p.repo !== undefined) t.repo = p.repo as string | null;
    if (p.done === true) t.doneAt ??= this.now();
    // Put back by you: a merge from before that must not tick it again.
    if (p.done === false && t.doneAt) { if (t.start) t.start.after = Math.max(this.now(), t.doneAt + 1); t.doneAt = null; delete t.doneBy; }
    return this.changed(t);
  }

  remove(id: string): boolean {
    if (!this.all.delete(id)) return false;
    save(this.file, this.list()); this.d.onRemove(id);
    return true;
  }

  /** A session was started from it in `terminal`. skip: the branch `repo` was already on, when it works in that folder itself. */
  begin(id: string, terminal: string, repo: string, skip: string | null = null) {
    const t = this.all.get(id);
    if (!t) return;
    t.repo = repo; t.start = { at: this.now(), terminal, sessionId: null, branches: [], repo, skip };
    this.changed(t);
  }

  /** Follows the first conversation in that terminal only: after /clear it is about something else. */
  see(s: Seen) {
    if (s.id.startsWith('starting:')) return;
    for (const t of this.all.values()) {
      if (!t.start || t.doneAt) continue;
      const mine = t.start.sessionId ? t.start.sessionId === s.id : (s.tmux?.session ?? s.direct) === t.start.terminal;
      if (!mine) continue;
      const first = !t.start.sessionId;
      t.start.sessionId = s.id;
      const st = t.start, added = [s.branch, s.workBranch ?? null].map((b) => b !== st.skip && addBranch(st.branches, b));
      if (first || added.includes(true)) this.changed(t);
    }
  }

  /** When the oldest session still followed was started, or null when none is: merges before it tick nothing. */
  since(): number | null {
    const at = this.list().filter((t) => t.start?.branches.length && !t.doneAt).map((t) => t.start!.after ?? t.start!.at);
    return at.length ? Math.min(...at) : null;
  }

  /** Ticks to-dos whose session's branch was merged in their repo since it started. */
  tick(changes: Change[], projects: Map<string, Set<string>>) {
    for (const t of this.all.values()) {
      const st = t.start;
      if (!st || t.doneAt) continue;
      const mine = projects.get(st.repo ?? t.repo ?? '');
      const c = changes.find((c) => c.mergedAt >= (st.after ?? st.at) && st.branches.includes(c.branch) && mine?.has(c.project));
      if (c) { t.doneAt = c.mergedAt; t.doneBy = c.url; this.changed(t); }
    }
  }
}

// --- Merged pull requests ------------------------------------------------------------------------------

export type Picture = { alt: string; url: string };
/** project: `host/group/name`, lower case. */
export type Change = { url: string; project: string; number: number; title: string; branch: string; mergedAt: number; pictures: Picture[] };
export type Run = (cli: string, args: string[], cwd?: string) => Promise<Buffer>;

const exec = promisify(execFile);
const runCli: Run = async (cli, args, cwd) => (await exec(cli, args, {
  cwd, timeout: 30_000, maxBuffer: 64 << 20, encoding: 'buffer', env: { ...process.env, GH_PROMPT_DISABLED: '1', GLAB_NO_PROMPT: '1' },
}) as unknown as { stdout: Buffer }).stdout;

/** `host/group/name` of a git remote, https or ssh, without its port or sign-in. */
export function projectOf(remote: string): string | null {
  const m = remote.trim().match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^:/]+)(?::\d+(?=\/))?[:/]+(.+?)(?:\.git)?\/*$/i);
  return m && !remote.startsWith('/') && !/^file:/i.test(remote) ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

const UPLOAD = /\/uploads\/([0-9a-f]{32})\/([^/?#]+)$/;
/** The pictures in a description that we can fetch: files in the repo or attached to it, never another site's. */
export function picturesOf(body: string, host: string): Picture[] {
  const out: Picture[] = [];
  const add = (alt: string, url: string) => {
    const ok = host === 'github.com' ? !!githubPath(url) : UPLOAD.test(url) && /\.(png|jpe?g|gif|webp)$/i.test(url) && (url.startsWith('/') || projectOf(url)?.startsWith(`${host}/`));
    if (ok && out.length < 40 && !out.some((p) => p.url === url)) out.push({ alt: alt.trim().slice(0, 200), url });
  };
  for (const m of body.matchAll(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)|<img\b[^>]*>/gi)) {
    if (m[2]) add(m[1], m[2]);
    else add(m[0].match(/\balt=["']([^"']*)/i)?.[1] ?? '', m[0].match(/\bsrc=["']([^"']+)/i)?.[1] ?? '');
  }
  return out;
}
/**
 * What `gh api` is asked for: a file of a repo through the contents API (private ones too), or an attachment as it is.
 * parts: how many parts of the address are the branch's name; null when there are not that many.
 */
export function githubPath(url: string, parts = 1): string | null {
  if (/^https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]+$/i.test(url)) return url;
  const m = url.match(/^https:\/\/(?:raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)|github\.com\/([\w.-]+)\/([\w.-]+)\/(?:raw|blob))\/([^?#]+)(?:\?[^#]*)?$/i);
  const rest = m?.[5].split('/') ?? [];
  if (!m || rest.length <= parts || rest.some((p) => !p || /^(?:\.|%2e){1,2}$/i.test(p))) return null;
  return `repos/${m[1] ?? m[3]}/${m[2] ?? m[4]}/contents/${rest.slice(parts).join('/')}?ref=${rest.slice(0, parts).join('/').replace(/&/g, '%26')}`;
}

const GH_QUERY = 'query($q:String!,$after:String){search(query:$q,type:ISSUE,first:100,after:$after){issueCount pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number title url mergedAt headRefName body repository{nameWithOwner}}}}}';
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, 'Z');

async function fromGitHub(run: Run, from: number, to: number): Promise<Change[]> {
  const out: Change[] = [];
  let after: string | null = null;
  do {
    const r: any = JSON.parse(String(await run('gh', ['api', 'graphql', '-f', `query=${GH_QUERY}`, '-f', `q=is:pr is:merged author:@me merged:${iso(from)}..${iso(to)}`, ...(after ? ['-f', `after=${after}`] : [])]))).data.search;
    if (r.issueCount > 1000 && to - from > HOUR) { // its search stops at 1,000 results: ask for each half
      const half = Math.floor((from + to) / 2);
      return [...await fromGitHub(run, from, half), ...await fromGitHub(run, half, to)];
    }
    for (const n of r.nodes) out.push({ url: n.url, project: `github.com/${n.repository.nameWithOwner}`.toLowerCase(), number: n.number, title: n.title, branch: n.headRefName, mergedAt: Date.parse(n.mergedAt), pictures: picturesOf(n.body ?? '', 'github.com') });
    after = r.pageInfo.hasNextPage ? r.pageInfo.endCursor : null;
  } while (after);
  return out.filter((c) => c.mergedAt >= from && c.mergedAt < to);
}

const PAGES_AT_ONCE = 4;
/** `cwd`: a repo of that GitLab, which is how glab knows which one to ask. */
async function fromGitLab(run: Run, host: string, cwd: string, from: number, to: number): Promise<Change[]> {
  const page = async (n: number): Promise<any[]> => {
    const r = JSON.parse(String(await run('glab', ['api', `merge_requests?scope=created_by_me&state=merged&merged_after=${iso(from)}&merged_before=${iso(to)}&per_page=100&page=${n}`], cwd)));
    if (!Array.isArray(r)) throw new Error('unreadable reply from GitLab');
    return r;
  };
  const rows = await page(1);
  // A month is about ten pages: the rest come a few at a time.
  for (let n = 2, more = rows.length === 100; more; n += PAGES_AT_ONCE) {
    const got = await Promise.all(Array.from({ length: PAGES_AT_ONCE }, (_, i) => page(n + i)));
    for (const g of got) rows.push(...g);
    more = got.at(-1)!.length === 100;
  }
  return rows.map((r) => ({
    url: r.web_url, project: `${host}/${String(r.references.full).replace(/!\d+$/, '')}`.toLowerCase(), number: r.iid, title: r.title, branch: r.source_branch,
    mergedAt: Date.parse(r.merged_at), pictures: picturesOf(r.description ?? '', host),
  })).filter((c) => c.mergedAt >= from && c.mergedAt < to); // a GitLab too old for merged_after ignores it
}

/** Sites that neither gh nor glab can ask. */
const NEITHER = /(?:^|\.)(?:bitbucket\.org|codeberg\.org|gitea\.com|sr\.ht|dev\.azure\.com|visualstudio\.com)$/;
const FRESH_MS = 60_000;
const PAST_MS = 30 * 60_000;
const REMOTES_MS = 10 * 60_000;
type Site = { host: string; cli: 'gh' | 'glab'; cwd: string };
export type Merged = { changes: Change[]; errors: { host: string; error: string }[] };

/** Your merged pull requests on every GitHub and GitLab the worlds' repos live on. */
export class Merges {
  private run: Run;
  private repos: () => string[];
  private cache = new Map<string, { until: number; got: Promise<Merged> }>();
  private sites: { at: number; key: string; got: Promise<{ sites: Site[]; projects: Map<string, Set<string>> }> } | null = null;
  /** Pictures seen in a description: nothing else is ever fetched. */
  private pictures = new Map<string, () => Promise<Buffer>>();

  constructor(repos: () => string[], run: Run = runCli) { this.repos = repos; this.run = run; }

  /** The sites to ask, and each repo's projects (a fork has two). */
  where() {
    const repos = this.repos(), key = repos.join('\0');
    if (this.sites && this.sites.key === key && Date.now() - this.sites.at < REMOTES_MS) return this.sites.got;
    const got = (async () => {
      const sites = new Map<string, Site>(), projects = new Map<string, Set<string>>();
      const names = new Map<string, Promise<string>>();
      /** ~/.ssh/config can give a site another name (git@github.com-work:me/app), or its address on port 443. */
      const realHost = (host: string) => {
        if (!names.has(host)) names.set(host, this.run('ssh', ['-G', '--', host]).then((o) => String(o).match(/^hostname (\S+)$/m)?.[1].toLowerCase() ?? host, () => host)
          .then((h) => ({ 'ssh.github.com': 'github.com', 'altssh.gitlab.com': 'gitlab.com' } as Record<string, string>)[h] ?? h));
        return names.get(host)!;
      };
      await Promise.all(repos.map(async (repo) => {
        const out = String(await this.run('git', ['-C', repo, 'remote', '-v']).catch(() => ''));
        const mine = new Set<string>();
        for (const url of new Set(out.split('\n').map((l) => l.split(/\s+/)[1]).filter(Boolean))) {
          let p = projectOf(url);
          if (!p) continue;
          let host = p.slice(0, p.indexOf('/'));
          if (!/^https?:/i.test(url)) { const real = await realHost(host); p = real + p.slice(host.length); host = real; }
          if (NEITHER.test(host)) continue;
          mine.add(p);
          if (!sites.has(host)) sites.set(host, { host, cli: cliFor(`https://${p}`), cwd: repo });
        }
        projects.set(repo, mine);
      }));
      return { sites: [...sites.values()], projects };
    })();
    this.sites = { at: Date.now(), key, got };
    return got;
  }

  /** Days that are over hardly change and take the longest (a busy week: 5 s), so they are remembered longer than today. */
  async between(from: number, to: number): Promise<Merged> {
    const today = new Date().setHours(0, 0, 0, 0);
    if (from >= today || to <= today) return this.ask(from, to, to <= today ? PAST_MS : FRESH_MS);
    const [now, past] = await Promise.all([this.ask(today, to, FRESH_MS), this.ask(from, today, PAST_MS)]);
    return { changes: [...now.changes, ...past.changes], errors: [...now.errors, ...past.errors.filter((e) => !now.errors.some((n) => n.host === e.host))] };
  }

  private ask(from: number, to: number, keep: number): Promise<Merged> {
    const key = `${from}-${to}`, hit = this.cache.get(key);
    if (hit && Date.now() < hit.until) return hit.got;
    for (const [k, v] of this.cache) if (Date.now() >= v.until) this.cache.delete(k);
    const got = this.fetch(from, to);
    this.cache.set(key, { until: Date.now() + keep, got });
    // A site that failed is asked again next time, not remembered as empty.
    void got.then((r) => { if (r.errors.length) this.cache.delete(key); }, () => this.cache.delete(key));
    return got;
  }

  private async fetch(from: number, to: number): Promise<Merged> {
    const { sites } = await this.where();
    const errors: Merged['errors'] = [], all = new Map<string, Change>();
    await Promise.all(sites.map(async (s) => {
      try {
        for (const c of await (s.cli === 'gh' ? fromGitHub(this.run, from, to) : fromGitLab(this.run, s.host, s.cwd, from, to))) {
          all.set(c.url, c);
          for (const p of c.pictures) { const abs = p.url.startsWith('/') ? `${c.url}#${p.url}` : p.url; this.pictures.set(abs, this.fetcher(s, c, p.url)); p.url = abs; }
        }
      } catch (e) {
        const x = e as Error & { stderr?: unknown; code?: unknown };
        const said = String(x.stderr ?? '').trim().split('\n')[0];
        errors.push({ host: s.host, error: (x.code === 'ENOENT' ? `${s.cli} is not installed` : said || x.message.split('\n')[0]).slice(0, 200) });
      }
    }));
    return { changes: [...all.values()].sort((a, b) => b.mergedAt - a.mergedAt), errors };
  }

  private fetcher(s: Site, c: Change, url: string): () => Promise<Buffer> {
    if (s.cli === 'gh') return async () => {
      // The address does not say where the branch's name ends (`pr-assets/x/after.png`): try one part, then more.
      for (let parts = 1; ; parts++) {
        try { return await this.run('gh', ['api', '-H', 'Accept: application/vnd.github.raw', githubPath(url, parts)!]); }
        catch (e) { if (!/\b404\b/.test(String((e as { stderr?: unknown }).stderr ?? '')) || parts >= 6 || !/\/contents\//.test(githubPath(url, parts + 1) ?? '')) throw e; }
      }
    };
    const [, secret, name] = url.match(UPLOAD)!;
    return () => this.run('glab', ['api', `projects/${encodeURIComponent(c.project.slice(s.host.length + 1))}/uploads/${secret}/${name}`], s.cwd);
  }

  /** A picture from a description, or null when it is not one of ours or not a picture. */
  async picture(url: string): Promise<{ type: string; data: Buffer } | null> {
    const data = await this.pictures.get(url)?.();
    const type = data && imageType(data);
    return type ? { type, data } : null;
  }
}

/** By its first bytes: the name can lie, and an SVG or HTML page must never be served from here. */
export function imageType(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (/^GIF8[79]a/.test(b.toString('latin1', 0, 6))) return 'image/gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
