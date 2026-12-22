// Reads a coding agent's own session log and keeps only what a handoff needs: what the user asked, what was run and how
// it ended, which files were edited, and the last reply. Formats checked against real logs (docs/journal/12):
//   Claude Code  ~/.claude/projects/<cwd with - for non-alphanumerics>/<session>.jsonl
//   Codex CLI    ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<session>.jsonl
//   Gemini CLI   ~/.gemini/tmp/<project>/chats/session-<time>-<id>.jsonl, with the folder in <project>/.project_root

import { existsSync, openSync, readdirSync, readFileSync, readSync, closeSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { isRecord } from '../core/util.ts';

export type AgentName = 'claude' | 'codex' | 'gemini';
export const AGENT_LABEL: Record<AgentName, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };
export const isAgent = (v: unknown): v is AgentName => typeof v === 'string' && v in AGENT_LABEL;

export interface CommandRun {
  cmd: string;
  time: number; // when the result came back (ms); the start time if there is no result
  exit?: number; // undefined: the log has no result (interrupted, or run in the background)
  output: string;
}

export interface AgentSession {
  agent: AgentName;
  id: string;
  path: string;
  cwd: string;
  startedAt: number;
  updatedAt: number;
  prompts: { text: string; time: number }[]; // typed by a person, in order
  title?: string; // the name the user or the agent gave the session
  earlier?: string; // what the log says about the part before it starts (a compaction summary)
  commands: CommandRun[];
  edits: { path: string; time: number }[]; // through the agent's edit tools; shell edits show up in git instead
  lastReply: string;
  lastReplyTime: number;
}

export interface SessionRef {
  agent: AgentName;
  id: string;
  path: string;
  mtime: number;
}

type Rec = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const ms = (v: unknown): number => Date.parse(str(v)) || 0;

function* records(path: string): Generator<Rec> {
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      const o = JSON.parse(line) as unknown;
      if (isRecord(o)) yield o;
    } catch {
      /* a half-written last line is normal while the agent is running */
    }
  }
}

function blocks(content: unknown): Rec[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

const textOf = (content: unknown): string =>
  blocks(content)
    .map((b) => str(b.text))
    .filter(Boolean)
    .join('\n');

// ── Claude Code ──

const HARNESS = /^\s*<(task-notification|local-command|command-name|command-message|bash-input|bash-stdout|user-memory-input)/;
const cleanPrompt = (s: string) =>
  s
    .replace(/<(system-reminder|local-command-caveat|command-name|command-message|command-args|local-command-stdout)\b[^>]*>[\s\S]*?<\/\1>/g, '')
    .trim();

export function parseClaudeSession(path: string): AgentSession {
  const s: AgentSession = { agent: 'claude', id: basename(path, '.jsonl'), path, cwd: '', startedAt: 0, updatedAt: 0, prompts: [], commands: [], edits: [], lastReply: '', lastReplyTime: 0 };
  const pending = new Map<string, CommandRun>();
  const edits = new Map<string, { path: string; time: number }>();
  const addPrompt = (raw: string, time: number) => {
    if (HARNESS.test(raw)) return;
    const text = cleanPrompt(raw);
    if (text && s.prompts.at(-1)?.text !== text) s.prompts.push({ text, time });
  };
  for (const r of records(path)) {
    if (r.isSidechain === true) continue; // subagent work
    const time = ms(r.timestamp);
    if (time) {
      s.startedAt ||= time;
      s.updatedAt = time;
    }
    s.cwd ||= str(r.cwd);
    const origin = isRecord(r.origin) ? str(r.origin.kind) : '';
    if (r.type === 'custom-title') s.title = str(r.customTitle).trim() || s.title;
    if (r.type === 'attachment' && isRecord(r.attachment) && r.attachment.type === 'queued_command') {
      // A message typed while the agent was working.
      const o = isRecord(r.attachment.origin) ? str(r.attachment.origin.kind) : '';
      if (r.attachment.commandMode === 'prompt' && (!o || o === 'human')) addPrompt(str(r.attachment.prompt) || textOf(r.attachment.prompt), time);
      continue;
    }
    if (!isRecord(r.message)) continue;
    const content = blocks(r.message.content);
    if (r.type === 'user') {
      if (r.isCompactSummary === true) {
        if (!s.prompts.length) s.earlier = textOf(r.message.content);
        continue;
      }
      for (const b of content) {
        if (b.type !== 'tool_result') continue;
        const id = str(b.tool_use_id);
        const run = pending.get(id);
        if (b.is_error === true) edits.delete(id);
        if (!run) continue;
        run.output = textOf(b.content);
        run.time = time || run.time;
        const code = run.output.match(/^(?:Error: )?Exit code (\d+)/)?.[1];
        if (/^Command running in background/.test(run.output)) continue;
        run.exit = code ? Number(code) : b.is_error === true ? 1 : 0;
      }
      if (content.some((b) => b.type === 'tool_result') || r.isMeta === true || (origin && origin !== 'human')) continue;
      addPrompt(textOf(r.message.content), time);
    } else if (r.type === 'assistant') {
      for (const b of content) {
        if (b.type === 'text' && str(b.text).trim()) [s.lastReply, s.lastReplyTime] = [str(b.text).trim(), time];
        if (b.type !== 'tool_use' || !isRecord(b.input)) continue;
        const name = str(b.name);
        if (name === 'Bash') {
          const run: CommandRun = { cmd: str(b.input.command), time, output: '' };
          s.commands.push(run);
          pending.set(str(b.id), run);
        } else if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name)) {
          const p = str(b.input.file_path) || str(b.input.notebook_path);
          if (p) edits.set(str(b.id), { path: isAbsolute(p) ? p : resolve(s.cwd, p), time });
        }
      }
    }
  }
  s.edits = [...edits.values()];
  return s;
}

// ── Codex ──

const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
const SHELL_TOOLS = /^(exec_command|shell|shell_command|local_shell|container\.exec)$/;

function codexCommand(args: Rec): string {
  const c = args.cmd ?? args.command;
  if (Array.isArray(c)) return c.length >= 3 && /^-l?c$/.test(str(c[1])) ? str(c[2]) : c.map(str).join(' ');
  return str(c);
}

export function parseCodexSession(path: string): AgentSession {
  const s: AgentSession = { agent: 'codex', id: '', path, cwd: '', startedAt: 0, updatedAt: 0, prompts: [], commands: [], edits: [], lastReply: '', lastReplyTime: 0 };
  const pending = new Map<string, CommandRun>();
  const patches = new Map<string, { path: string; time: number }[]>();
  const addPrompt = (text: string, time: number) => {
    const t = text.trim();
    if (t && s.prompts.at(-1)?.text !== t) s.prompts.push({ text: t, time });
  };
  const patchFiles = (text: string, time: number) => [...text.matchAll(PATCH_FILE)].map((m) => ({ path: isAbsolute(m[1]) ? m[1].trim() : resolve(s.cwd, m[1].trim()), time }));
  for (const r of records(path)) {
    const p = isRecord(r.payload) ? r.payload : {};
    const time = ms(r.timestamp);
    if (time) {
      s.startedAt ||= time;
      s.updatedAt = time;
    }
    if (r.type === 'session_meta') {
      s.id ||= str(p.id) || str(p.session_id);
      s.cwd ||= str(p.cwd);
    } else if (r.type === 'turn_context') {
      s.cwd ||= str(p.cwd);
    } else if (r.type === 'event_msg') {
      // Only these events are the person's own words; response_item "user" messages also carry injected context.
      if (p.type === 'user_message') addPrompt(str(p.message), time);
      else if (p.type === 'item_completed' && isRecord(p.item) && p.item.type === 'UserMessage') addPrompt(textOf(p.item.content), time);
    } else if (r.type === 'response_item') {
      const id = str(p.call_id);
      if (p.type === 'message' && p.role === 'assistant') {
        const said = textOf(p.content).trim();
        if (said) [s.lastReply, s.lastReplyTime] = [said, time];
      }
      else if (p.type === 'function_call' && SHELL_TOOLS.test(str(p.name))) {
        let args: unknown;
        try {
          args = JSON.parse(str(p.arguments));
        } catch {
          continue;
        }
        const run: CommandRun = { cmd: isRecord(args) ? codexCommand(args) : '', time, output: '' };
        s.commands.push(run);
        pending.set(id, run);
        if (/\bapply_patch\b/.test(run.cmd)) patches.set(id, patchFiles(run.cmd, time));
      } else if (p.type === 'custom_tool_call' && p.name === 'apply_patch') {
        patches.set(id, patchFiles(str(p.input), time));
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        const out = typeof p.output === 'string' ? p.output : isRecord(p.output) ? str(p.output.content) : textOf(p.output);
        const code = out.match(/(?:exited with code|Exit code:?|"exit_code":)\s*(\d+)/)?.[1];
        const run = pending.get(id);
        if (run) {
          run.output = out.replace(/^[\s\S]*?\nOutput:\n/, '');
          run.time = time || run.time;
          if (code) run.exit = Number(code);
        }
        const files = patches.get(id);
        if (files && (code ? code === '0' : /success|done/i.test(out))) s.edits.push(...files);
      }
    }
  }
  s.id ||= basename(path, '.jsonl');
  return s;
}

// ── Gemini CLI ──

export function parseGeminiSession(path: string): AgentSession {
  const s: AgentSession = { agent: 'gemini', id: basename(path, '.jsonl'), path, cwd: geminiRoot(path), startedAt: 0, updatedAt: 0, prompts: [], commands: [], edits: [], lastReply: '', lastReplyTime: 0 };
  // A message is written again under the same id each time it changes; the last version counts.
  const messages = new Map<string, Rec>();
  for (const r of records(path)) {
    if (typeof r.sessionId === 'string') {
      s.id = r.sessionId;
      s.startedAt ||= ms(r.startTime);
    }
    if (typeof r.id === 'string' && typeof r.type === 'string') messages.set(r.id, r);
  }
  for (const m of messages.values()) {
    const time = ms(m.timestamp);
    s.startedAt ||= time;
    s.updatedAt = Math.max(s.updatedAt, time);
    const text = textOf(m.content).trim();
    // "user" records also carry tool results (no text) and the context block Gemini CLI opens every session with.
    if (m.type === 'user' && text && !/^<(?:session_context|system-reminder|hook_context)\b/.test(text) && s.prompts.at(-1)?.text !== text) s.prompts.push({ text, time });
    if (m.type !== 'gemini') continue;
    if (text) [s.lastReply, s.lastReplyTime] = [text, time];
    for (const c of Array.isArray(m.toolCalls) ? m.toolCalls.filter(isRecord) : []) {
      const args = isRecord(c.args) ? c.args : {};
      const at = ms(c.timestamp) || time;
      if (c.name === 'run_shell_command') {
        const res = blocks(c.result)
          .map((b) => (isRecord(b.functionResponse) && isRecord(b.functionResponse.response) ? str(b.functionResponse.response.output) || str(b.functionResponse.response.error) : ''))
          .join('\n');
        const code = res.match(/^Exit Code: (\d+)/m)?.[1];
        // A clean exit is recorded without a code. Anything still running, cancelled or killed has no result to trust.
        const unknown = !/^(?:success|error)$/.test(str(c.status)) || /^(?:Signal|Background PIDs): (?!\(none\))/m.test(res);
        const output = res.replace(/<\/?untrusted_context>\n?/g, '').replace(/^Output: /m, '').replace(/^(?:Exit Code|Process Group PGID): .*\n?/gm, '');
        s.commands.push({ cmd: str(args.command), time: at, output, exit: code ? Number(code) : unknown ? undefined : c.status === 'error' ? 1 : 0 });
      } else if (/^(?:replace|write_file)$/.test(str(c.name)) && c.status === 'success' && str(args.file_path)) {
        const p = str(args.file_path);
        s.edits.push({ path: isAbsolute(p) ? p : resolve(s.cwd || '.', p), time: at });
      }
    }
  }
  return s;
}

function geminiRoot(path: string): string {
  try {
    return readFileSync(join(path, '../../.project_root'), 'utf8').trim();
  } catch {
    return '';
  }
}

const PARSERS: Record<AgentName, (path: string) => AgentSession> = { claude: parseClaudeSession, codex: parseCodexSession, gemini: parseGeminiSession };
export const parseSession = (ref: { agent: AgentName; path: string }): AgentSession => PARSERS[ref.agent](ref.path);

/** Which agent wrote this file, going by its first record. */
export function sniffAgent(path: string): AgentName {
  const head = firstLine(path);
  return /"type":\s*"session_meta"/.test(head) ? 'codex' : /"projectHash"/.test(head) ? 'gemini' : 'claude';
}

// ── Finding sessions for a project ──

const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
const codexHome = () => process.env.CODEX_HOME || join(homedir(), '.codex');
const geminiHome = () => join(process.env.GEMINI_CLI_HOME || homedir(), '.gemini');

function firstLine(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const chunks: Buffer[] = [];
    for (let i = 0; i < 64; i++) {
      const buf = Buffer.alloc(16384);
      const n = readSync(fd, buf, 0, buf.length, null);
      const nl = buf.subarray(0, n).indexOf(10);
      chunks.push(buf.subarray(0, nl >= 0 ? nl : n));
      if (nl >= 0 || n < buf.length) break;
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function jsonlUnder(dir: string, depth: number): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return depth > 0 ? jsonlUnder(p, depth - 1) : [];
    return e.name.endsWith('.jsonl') ? [p] : [];
  });
}

/** Sessions run in this project (its root or the current folder), newest first. */
export function findSessions(dirs: string[], only?: AgentName): SessionRef[] {
  const out: SessionRef[] = [];
  if (!only || only === 'claude') {
    for (const d of new Set(dirs)) {
      for (const path of jsonlUnder(join(claudeHome(), 'projects', d.replace(/[^A-Za-z0-9]/g, '-')), 0)) {
        out.push({ agent: 'claude', id: basename(path, '.jsonl'), path, mtime: statSync(path).mtimeMs });
      }
    }
  }
  if (!only || only === 'gemini') {
    const tmp = join(geminiHome(), 'tmp');
    for (const project of existsSync(tmp) ? readdirSync(tmp) : []) {
      for (const path of jsonlUnder(join(tmp, project, 'chats'), 0)) {
        if (!dirs.includes(geminiRoot(path))) break; // one folder, one project
        try {
          const meta = JSON.parse(firstLine(path)) as Rec;
          if (!meta.kind || meta.kind === 'main') out.push({ agent: 'gemini', id: str(meta.sessionId), path, mtime: statSync(path).mtimeMs });
        } catch {
          /* not a session file */
        }
      }
    }
  }
  if (!only || only === 'codex') {
    const files = jsonlUnder(join(codexHome(), 'sessions'), 3)
      .map((path) => ({ path, mtime: statSync(path).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 300);
    for (const { path, mtime } of files) {
      try {
        const meta = JSON.parse(firstLine(path)) as Rec;
        const p = isRecord(meta.payload) ? meta.payload : {};
        if (dirs.includes(str(p.cwd))) out.push({ agent: 'codex', id: str(p.id) || str(p.session_id), path, mtime });
      } catch {
        /* not a session file */
      }
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/**
 * The session this script is running inside, if any. Agents name it in the environment, except Gemini CLI, which only says
 * it is running. One agent can start another and pass its variables on, so several can match: the one being written to is it.
 */
export function currentSession(all: SessionRef[], env: NodeJS.ProcessEnv = process.env): SessionRef | undefined {
  const named = [env.CODEX_THREAD_ID, env.CLAUDECODE && env.CLAUDE_CODE_SESSION_ID];
  const mine = all.filter((s) => named.includes(s.id));
  const gemini = env.GEMINI_CLI ? all.find((s) => s.agent === 'gemini') : undefined;
  return [...mine, ...(gemini ? [gemini] : [])].sort((a, b) => b.mtime - a.mtime)[0];
}
