import { open } from 'node:fs/promises';
import { UPLOAD_PATH } from './sys.ts';

export type Entry = Record<string, any>;

/** Parse the last `bytes` of a JSONL file (the first, possibly cut, line is dropped). */
export async function readTail(path: string, bytes: number): Promise<Entry[]> {
  const fh = await open(path, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    return parseLines(lines);
  } finally { await fh.close(); }
}

/** Parse the first `bytes` of a JSONL file (the last, possibly cut, line is dropped). */
export async function readHead(path: string, bytes: number): Promise<Entry[]> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
    if (bytesRead === bytes) lines.pop();
    return parseLines(lines);
  } finally { await fh.close(); }
}

function parseLines(lines: string[]): Entry[] {
  const out: Entry[] = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try { const v = JSON.parse(l); if (v && typeof v === 'object' && !v.isSidechain) out.push(v); } catch { /* partial line */ }
  }
  return out;
}

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
};

/** Claude wraps text that arrives in one go in these tags (your own words too, when the chat types several lines). */
const unwrapPaste = (t: string) => t.replace(/<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g, '$2').trim();

/** A prompt the person typed (not a tool result, slash-command echo or injected meta message). */
export function userPrompt(e: Entry): string | null {
  if (e.type !== 'user' || e.isMeta || e.message?.role !== 'user') return null;
  const t = textOf(e.message.content).trim();
  if (!t || (t.startsWith('<') && !t.startsWith('<pasted_content ')) || t.startsWith('[Request interrupted')) return null;
  return unwrapPaste(t) || null;
}

/**
 * Claude is mid-turn: the last message is a prompt, skill or tool result it has not answered yet, a tool call still
 * running, or it is still thinking. Its own text last means the turn ended.
 */
export function midTurn(entries: Entry[]): boolean {
  const e = entries.findLast((x) => x.type === 'user' || x.type === 'assistant');
  const c = e?.message?.content;
  const has = (type: string) => Array.isArray(c) && c.some((b) => b?.type === type);
  if (!e) return false;
  if (e.type === 'assistant') return has('tool_use') || (has('thinking') && !has('text'));
  // a skill's instructions arrive as a meta message; local commands (/clear, /model) end on their output
  const skill = e.isMeta === true && !textOf(e.message?.content).trim().startsWith('<local-command');
  return userPrompt(e) !== null || has('tool_result') || skill;
}

/** The agent's reply that ended its last turn, if the transcript ends on one. */
export function lastReply(entries: Entry[]): string | null {
  const e = entries.findLast((x) => x.type === 'user' || x.type === 'assistant');
  return e?.type === 'assistant' && !midTurn(entries) ? textOf(e.message?.content).trim() || null : null;
}

export const firstPrompt = (entries: Entry[]): string | null => {
  for (const e of entries) { const p = userPrompt(e); if (p) return p; }
  return null;
};

export const DEFAULT_CONTEXT_LIMIT = 1_000_000;

/** Context use from the last assistant message's usage. `limit` is the configured window; usage past it (or a "[1m]" model id) proves a bigger one. */
export function contextOf(entries: Entry[], model: string | null, limit = DEFAULT_CONTEXT_LIMIT): { used: number; limit: number; pct: number } | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    const u = e.type === 'assistant' ? e.message?.usage : null;
    if (!u) continue;
    const used = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
    if (!used) continue;
    const id = String(model ?? e.message?.model ?? '');
    let lim = id.includes('[1m]') ? Math.max(limit, 1_000_000) : limit;
    if (used > lim) lim = Math.max(1_000_000, used);
    return { used, limit: lim, pct: Math.min(100, Math.round((used / lim) * 100)) };
  }
  return null;
}

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };
/** `last` is the newest reply that reports its context use (what contextOf reads), so context needs no second read. */
export type UsageScan = { path: string; offset: number; seen: Set<string>; total: Usage; last: Entry | null };

/** Adds token use written since the last scan (only whole lines) and returns the scan. Claude writes one line per content
 *  block of a message, each repeating the message's usage, so a message id counts once. A new transcript (after /clear) starts over. */
export async function scanUsage(path: string, prev: UsageScan | undefined): Promise<UsageScan> {
  const scan = prev?.path === path ? prev : { path, offset: 0, seen: new Set<string>(), total: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, last: null };
  const fh = await open(path, 'r');
  try {
    const { size } = await fh.stat();
    if (size < scan.offset) return scanUsage(path, undefined); // rewritten
    const CHUNK = 4 << 20;
    let rest = Buffer.alloc(0);
    while (scan.offset + rest.length < size) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - scan.offset - rest.length));
      const { bytesRead } = await fh.read(buf, 0, buf.length, scan.offset + rest.length);
      if (!bytesRead) break;
      const all = Buffer.concat([rest, buf.subarray(0, bytesRead)]);
      const end = all.lastIndexOf(10) + 1; // only whole lines; a line still being written waits for the next scan
      rest = all.subarray(end);
      scan.offset += end;
      for (const e of parseLines(all.subarray(0, end).toString('utf8').split('\n'))) {
        const u = e.type === 'assistant' ? e.message?.usage : null;
        if (u && contextOf([e], null)) scan.last = { type: 'assistant', message: { usage: u, model: e.message?.model } }; // not the reply's content
        const id = e.message?.id;
        if (!u || (id && scan.seen.has(id))) continue;
        // A message's lines are written together: the newest ids are enough, and a long session's set stays small.
        if (id) { scan.seen.add(id); if (scan.seen.size > 1000) scan.seen.delete(scan.seen.values().next().value!); }
        scan.total.input += u.input_tokens ?? 0; scan.total.output += u.output_tokens ?? 0;
        scan.total.cacheRead += u.cache_read_input_tokens ?? 0; scan.total.cacheWrite += u.cache_creation_input_tokens ?? 0;
      }
    }
    return scan;
  } finally { await fh.close(); }
}

export type Turn = { who: 'you' | 'claude' | 'step'; text: string };

const sameMessage = (t: string) => t.replace(UPLOAD_PATH, (p) => (/\.(png|jpe?g|gif|webp)$/.test(p) ? '[Image]' : p)).replace(/\[Image #\d+\]/g, '[Image]').replace(/\s+/g, ' ').trim();
/** Codex records an attached photo as "[Image #1]": put back the message as it was sent, so the chat can show the photo. */
export function restoreUploads(turns: Turn[], sent: string[]): Turn[] {
  if (!sent.length) return turns;
  const by = new Map<string, string[]>();
  for (const m of sent) { const k = sameMessage(m); by.set(k, [...(by.get(k) ?? []), m]); }
  // newest first: the same words with another photo twice pair up in order, even when older ones are no longer known
  return turns.toReversed().map((t) => (t.who === 'you' && t.text.includes('[Image #') ? { ...t, text: by.get(sameMessage(t.text))?.pop() ?? t.text } : t)).reverse();
}

const codexText = (content: unknown): string => Array.isArray(content)
  ? content.filter((c) => (c?.type === 'text' || c?.type === 'Text' || c?.type === 'input_text' || c?.type === 'output_text') && typeof c.text === 'string')
    .map((c) => c.text).join('\n').trim()
  : '';

const codexCommand = (command: unknown): string => {
  if (Array.isArray(command)) return String(command.at(-1) ?? '');
  if (typeof command === 'string') {
    try { const v = JSON.parse(command); if (Array.isArray(v)) return String(v.at(-1) ?? ''); } catch { /* already plain text */ }
    return command;
  }
  return '';
};

/** Codex's rollout as visible turns. Newer rollouts have completed UI items; older ones have response items. */
export function codexConversation(entries: Entry[]): Turn[] {
  const turns: Turn[] = [];
  const completed = entries.some((e) => e.type === 'event_msg' && e.payload?.type === 'item_completed');
  const userEvents = entries.some((e) => e.type === 'event_msg' && e.payload?.type === 'user_message');
  for (const e of entries) {
    const p = e.payload ?? {};
    if (completed) {
      if (e.type !== 'event_msg' || p.type !== 'item_completed') continue;
      const i = p.item ?? {};
      const text = codexText(i.content);
      if (i.type === 'UserMessage' && text) turns.push({ who: 'you', text });
      else if (i.type === 'AgentMessage' && text) turns.push({ who: 'claude', text });
      else if (i.type === 'CommandExecution') turns.push({ who: 'step', text: `Command: ${codexCommand(i.command).split('\n')[0].slice(0, 200)}` });
      else if (i.type === 'FileChange') {
        const n = Array.isArray(i.changes) ? i.changes.length : 1;
        turns.push({ who: 'step', text: `Edit: ${n} file change${n === 1 ? '' : 's'}` });
      }
      else if (i.type === 'McpToolCall') turns.push({ who: 'step', text: `${i.server ?? 'MCP'}.${i.tool ?? 'tool'}` });
      continue;
    }
    if (e.type === 'event_msg' && p.type === 'user_message' && typeof p.message === 'string' && p.message.trim()) {
      turns.push({ who: 'you', text: p.message.trim() });
      continue;
    }
    if (e.type !== 'response_item') continue;
    if (p.type === 'message' && (p.role === 'assistant' || (p.role === 'user' && !userEvents))) {
      const text = codexText(p.content);
      if (text) turns.push({ who: p.role === 'user' ? 'you' : 'claude', text });
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      turns.push({ who: 'step', text: `${p.name ?? 'Tool'}: ${codexCommand(p.arguments ?? p.input).split('\n')[0].slice(0, 200)}` });
    }
  }
  return turns;
}

/** A slash command you sent, as you typed it: "/name args". Claude records it as markup, `<command-name>` first or after
 *  `<command-message>` (skills and custom commands). */
export function slashCommand(e: Entry): string | null {
  if (e.type !== 'user' || e.isMeta || e.message?.role !== 'user') return null;
  const t = textOf(e.message.content);
  if (!/^<command-(name|message)>/.test(t)) return null;
  const name = t.match(/<command-name>([^<]+)<\/command-name>/)?.[1].trim();
  if (!name) return null;
  const args = t.match(/<command-args>([^<]*)<\/command-args>/)?.[1].trim();
  return args ? `${name} ${args}` : name;
}

/** A message you sent while Claude was working. It is recorded only as an attachment, never as a prompt of its own; the same
 *  record also carries notes from other agents and finished background tasks, which are not yours. */
function queuedPrompt(e: Entry): string | null {
  const a = e.type === 'attachment' ? e.attachment : null;
  if (a?.type !== 'queued_command' || a.commandMode !== 'prompt' || a.isMeta || (a.origin && a.origin.kind !== 'human')) return null;
  return unwrapPaste(textOf(a.prompt)) || null;
}

/** The conversation as turns, oldest first: what you typed, what Claude wrote, and one line per tool step. */
export function conversation(entries: Entry[]): Turn[] {
  const turns: Turn[] = [];
  for (const e of entries) {
    const p = userPrompt(e) ?? slashCommand(e) ?? queuedPrompt(e);
    if (p) { turns.push({ who: 'you', text: p }); continue; }
    if (e.type !== 'assistant' || !Array.isArray(e.message?.content)) continue;
    for (const c of e.message.content) {
      if (c?.type === 'text' && c.text?.trim()) turns.push({ who: 'claude', text: c.text.trim() });
      else if (c?.type === 'tool_use') {
        const i = c.input ?? {};
        const arg = i.command ?? i.file_path ?? i.description ?? i.pattern ?? i.url ?? '';
        turns.push({ who: 'step', text: `${c.name}: ${String(arg).split('\n')[0].slice(0, 200)}` });
      }
    }
  }
  return turns;
}

/** A compact plain-text account of the conversation, newest last, at most `max` characters. */
export function excerpt(entries: Entry[], max = 12_000): string {
  const LABEL = { you: 'USER', claude: 'ASSISTANT', step: 'TOOL' } as const;
  const parts = conversation(entries).map((t) => `${LABEL[t.who]}${t.who === 'step' ? ' ' : ': '}${t.who === 'step' ? t.text : t.text.slice(0, 1500)}`);
  let out = '';
  for (let i = parts.length - 1; i >= 0; i--) {
    if (out.length + parts[i].length + 1 > max) break;
    out = parts[i] + '\n' + out;
  }
  return out;
}
