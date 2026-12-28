import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentId } from './agents.ts';

/** A command the chat's "/" menu offers. `name` is what gets typed, prefix included ("/compact"; Codex runs skills as "$name").
 *  `terminal`: it draws its answer or a picker in the terminal only, so the page goes there after sending it. */
export type Command = { name: string; description: string; from: 'project' | 'built-in' | 'yours' | 'plugin'; terminal?: true };

const builtIn = (chat: Record<string, string>, terminal: Record<string, string>): Command[] => [
  ...Object.entries(chat).map(([n, description]): Command => ({ name: '/' + n, description, from: 'built-in' })),
  ...Object.entries(terminal).map(([n, description]): Command => ({ name: '/' + n, description, from: 'built-in', terminal: true })),
];
// ponytail: a hand-picked list, since neither CLI prints its built-ins without starting a session. Leaves out what ends
// or signs out the session (/exit, /logout, /delete); anything missing can still be typed.
const BUILT_IN: Partial<Record<AgentId, Command[]>> = {
  claude: builtIn({
    compact: 'Summarise the conversation to free up context', clear: 'Start a new conversation with empty context',
    'code-review': 'Review the current changes for bugs', simplify: 'Clean up the changed code', 'security-review': 'Check the current changes for security problems',
    verify: 'Check that a change really works', debug: 'Find the cause of a problem', init: 'Write a CLAUDE.md for this project',
    goal: 'Set a goal to keep working towards', loop: 'Repeat a prompt on an interval',
  }, {
    context: 'Show what fills the context', usage: 'Show plan usage and limits', model: 'Choose the model', effort: 'Choose how hard it thinks',
    config: 'Open settings', permissions: 'See and change what it may do', mcp: 'Manage MCP servers', agents: 'Manage agents', resume: 'Go back to an earlier conversation',
  }),
  codex: builtIn({
    compact: 'Summarise the conversation to free up context', new: 'Start a new chat', init: 'Write an AGENTS.md for this project',
    plan: 'Switch to Plan mode', goal: 'Set a goal for a long task',
  }, {
    review: 'Review the current changes and find issues', status: 'Show settings and token usage', model: 'Choose the model and reasoning effort',
    permissions: 'Choose what Codex may do', diff: 'Show the git diff', skills: 'Browse skills', mcp: 'List MCP tools', resume: 'Go back to a saved chat',
  }),
};

/** One top-level key of a file's `---` header, folded onto one line (quoted, plain and block values). */
export function headerValue(text: string, key: string): string | null {
  const head = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1];
  const m = head?.match(new RegExp(`^${key}:[ \\t]*(.*(?:\\r?\\n[ \\t]+.*)*)`, 'm'));
  if (!m) return null;
  return m[1].replace(/^[>|][+-]?\s*/, '').replace(/\s+/g, ' ').trim().replace(/^(["'])(.*)\1$/, '$2') || null;
}

const MAX_DESCRIPTION = 200;
async function read(file: string, from: Command['from'], name: (text: string) => string): Promise<Command | null> {
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text === null || headerValue(text, 'user-invocable') === 'false') return null;
  const d = headerValue(text, 'description') ?? '';
  return { name: name(text), description: d.length > MAX_DESCRIPTION ? d.slice(0, MAX_DESCRIPTION - 1).trimEnd() + '…' : d, from };
}
const list = (dir: string) => readdir(dir).then((n) => n.sort(), () => [] as string[]);

/** `<dir>/skills/<name>/SKILL.md` and `<dir>/commands/<name>.md`, typed as `/<prefix><name>`. */
async function claudeDir(dir: string, from: Command['from'], prefix = '/'): Promise<(Command | null)[]> {
  const [skills, commands] = await Promise.all([list(join(dir, 'skills')), list(join(dir, 'commands'))]);
  return Promise.all([
    ...skills.map((n) => read(join(dir, 'skills', n, 'SKILL.md'), from, () => prefix + n)),
    ...commands.filter((f) => f.endsWith('.md')).map((f) => read(join(dir, 'commands', f), from, () => prefix + f.slice(0, -3))),
  ]);
}
const codexDir = async (dir: string, from: Command['from']) =>
  Promise.all((await list(dir)).map((n) => read(join(dir, n, 'SKILL.md'), from, (t) => '$' + (headerValue(t, 'name') ?? n))));

/** The folder and those above it, up to the repo's top. Outside a repo, only the folder. */
function projectDirs(cwd: string): string[] {
  const dirs: string[] = [];
  for (let d = cwd; ; d = dirname(d)) {
    dirs.push(d);
    if (existsSync(join(d, '.git'))) return dirs;
    if (dirname(d) === d) return [cwd];
  }
}

async function plugins(claudeHome: string, dirs: string[]): Promise<(Command | null)[]> {
  try {
    const json = async (f: string) => JSON.parse(await readFile(f, 'utf8'));
    const [on, all] = await Promise.all([json(join(claudeHome, 'settings.json')), json(join(claudeHome, 'plugins', 'installed_plugins.json'))]);
    const found = Object.entries(all.plugins as Record<string, { installPath: string; projectPath?: string }[]>)
      .filter(([id]) => on.enabledPlugins?.[id] === true)
      .flatMap(([id, at]) => at.filter((p) => !p.projectPath || dirs.includes(p.projectPath)).map((p) => claudeDir(p.installPath, 'plugin', `/${id.split('@')[0]}:`)));
    return (await Promise.all(found)).flat();
  } catch { return []; } // no plugins, or a layout we don't know
}

/** What "/" offers in a session of `agent` working in `cwd`, read fresh so a new skill shows at once. Empty: this agent's are not known here. */
export async function listCommands(agent: AgentId, cwd: string, homes: { claude: string; codex: string; user: string }): Promise<Command[]> {
  const own = BUILT_IN[agent];
  if (!own) return [];
  const dirs = projectDirs(cwd);
  const project = (f: (d: string) => Promise<(Command | null)[]>) => Promise.all(dirs.filter((d) => d !== homes.user).map(f)).then((r) => r.flat());
  const [proj, yours, plug] = await Promise.all(agent === 'claude'
    ? [project((d) => claudeDir(join(d, '.claude'), 'project')), claudeDir(homes.claude, 'yours'), plugins(homes.claude, dirs)]
    : [project(async (d) => [...await codexDir(join(d, '.agents', 'skills'), 'project'), ...await codexDir(join(d, '.codex', 'skills'), 'project')]),
      Promise.all([codexDir(join(homes.codex, 'skills', '.system'), 'built-in'), codexDir(join(homes.codex, 'skills'), 'yours'), codexDir(join(homes.user, '.agents', 'skills'), 'yours')]).then((r) => r.flat()), []]);
  const seen = new Set<string>();
  return [...proj, ...own, ...yours, ...plug].filter((c): c is Command => !!c && !seen.has(c.name) && !!seen.add(c.name));
}
