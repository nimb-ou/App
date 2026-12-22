// handoff.mjs: the script inside the `handoff` skill. No network, no dependencies, writes only to .handoff/.

import { existsSync, fstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { slugify } from '../core/util.ts';
import { buildBrief } from './brief.ts';
import { drift, readSnapshot } from './drift.ts';
import { git } from './repo.ts';
import { AGENT_LABEL, currentSessionId, findSessions, isAgent, parseSession, sniffAgent, type AgentName, type SessionRef } from './session.ts';

const HELP = `handoff: pass coding work between agents, from the real session log

  handoff.mjs write  [< notes.md]   Write a brief for the current session (notes: your decisions, dead ends, next step)
  handoff.mjs pickup                Pick up the latest work here: another agent's session, even if it wrote no brief
  handoff.mjs check  [file]         Compare a brief (default: newest) with the repository now. Exit 1 if it drifted
  handoff.mjs list                  Sessions and briefs found for this project

Options
  --from claude|codex|gemini  Only this agent's sessions
  --session <id|path>     This session (an id, the start of one, or a .jsonl file)
  --stdout                Print the brief instead of saving it
  --no-redact             Keep keys, emails and phone numbers as they are
`;

interface Args {
  cmd: string;
  file?: string;
  from?: AgentName;
  session?: string;
  stdout: boolean;
  redact: boolean;
}

function parseArgs(argv: string[]): Args {
  const a: Args = { cmd: argv[0] ?? 'help', stdout: false, redact: true };
  for (let i = 1; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--from') {
      const f = argv[++i];
      if (!isAgent(f)) throw new Error('--from takes claude, codex or gemini');
      a.from = f;
    } else if (v === '--session') a.session = argv[++i];
    else if (v === '--stdout') a.stdout = true;
    else if (v === '--no-redact') a.redact = false;
    else if (v.startsWith('-')) throw new Error(`Unknown option ${v}`);
    else a.file = v;
  }
  return a;
}

/** The folders an agent may have been started in: here, and the repo root. */
function projectDirs(cwd: string): string[] {
  const root = git(cwd, 'rev-parse', '--show-toplevel');
  return [...new Set([cwd, realpathSync(cwd), root].filter(Boolean))];
}

const ago = (t: number): string => {
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/** Gemini CLI says it is running but not which session, so its newest one here is taken as the current one. */
function thisSession(all: SessionRef[]): { id: string } | undefined {
  return currentSessionId() ?? (process.env.GEMINI_CLI ? all.find((s) => s.agent === 'gemini') : undefined);
}

function pick(a: Args, cwd: string, mode: 'write' | 'pickup'): SessionRef {
  if (a.session && existsSync(a.session)) {
    const path = resolve(a.session);
    const agent: AgentName = a.from ?? sniffAgent(path);
    return { agent, id: '', path, mtime: statSync(path).mtimeMs };
  }
  const all = findSessions(projectDirs(cwd), a.from);
  if (a.session) {
    const hit = all.find((s) => s.id.startsWith(a.session!));
    if (!hit) throw new Error(`No session starting with ${a.session} for this project. Try: handoff.mjs list`);
    return hit;
  }
  const me = thisSession(all);
  if (mode === 'write') {
    const mine = me && all.find((s) => s.id === me.id);
    if (mine) return mine;
  }
  const rest = mode === 'pickup' ? all.filter((s) => s.id !== me?.id) : all;
  if (!rest.length) throw new Error(`No ${a.from ? AGENT_LABEL[a.from] : 'Claude Code, Codex or Gemini CLI'} session found for ${cwd}${mode === 'pickup' && all.length ? ' other than this one' : ''}. Run this in the project folder, or pass --session <file.jsonl>.`);
  return rest[0];
}

function briefs(root: string): { path: string; mtime: number }[] {
  const dir = join(root, '.handoff');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => ({ path: join(dir, f), mtime: statSync(join(dir, f)).mtimeMs }))
    .sort((x, y) => y.mtime - x.mtime);
}

function save(root: string, title: string, markdown: string): string {
  const dir = join(root, '.handoff');
  mkdirSync(dir, { recursive: true });
  // Briefs quote the conversation, so they stay out of git unless the user decides otherwise.
  if (!existsSync(join(dir, '.gitignore'))) writeFileSync(join(dir, '.gitignore'), '*\n');
  const stamp = new Date().toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '');
  const path = join(dir, `${stamp}-${slugify(title, 40) || 'session'}.md`);
  writeFileSync(path, markdown);
  return path;
}

const readNotes = (): string => {
  if (process.stdin.isTTY) return '';
  try {
    // Only a pipe or a file holds notes. Some agents leave an open, silent socket on stdin, and reading that would hang.
    const st = fstatSync(0);
    return st.isFIFO() || st.isFile() ? readFileSync(0, 'utf8') : '';
  } catch {
    return '';
  }
};

function run(argv: string[]): number {
  const a = parseArgs(argv);
  const cwd = process.cwd();
  const root = git(cwd, 'rev-parse', '--show-toplevel') || cwd;
  if (a.cmd === 'write' || a.cmd === 'pickup') {
    if (a.cmd === 'pickup' && !a.session) {
      // A brief someone wrote on purpose beats one rebuilt from the log, unless the log has moved on since.
      const newest = briefs(root)[0];
      const found = findSessions(projectDirs(cwd), a.from);
      const refs = found.filter((s) => s.id !== thisSession(found)?.id);
      if (newest) {
        const text = readFileSync(newest.path, 'utf8');
        const snap = readSnapshot(text);
        const src = refs.find((r) => r.id === snap.session);
        if ((!a.from || a.from === snap.agent) && !(refs[0] && refs[0].mtime > newest.mtime + 120000)) {
          const d = drift(snap, cwd);
          console.log(text.replace(/<!-- handoff-snapshot .* -->\n?/, ''));
          console.log(`---\nSaved brief: ${newest.path} (${ago(newest.mtime)}${src ? '' : ', its session log is not on this machine'})`);
          console.log(d.ok ? 'Check: nothing has changed since it was written.' : `Check: things changed since it was written.\n${d.lines.map((l) => `- ${l}`).join('\n')}`);
          return 0;
        }
      }
    }
    const ref = pick(a, cwd, a.cmd);
    const s = parseSession(ref);
    // While writing about itself, the command that is running now has no result yet. That is not news.
    if (ref.id && ref.id === thisSession([ref])?.id) while (s.commands.length && s.commands.at(-1)!.exit === undefined) s.commands.pop();
    if (!s.prompts.length && !s.commands.length && !s.lastReply) throw new Error(`${ref.path} has no conversation in it.`);
    const b = buildBrief(s, { cwd, notes: a.cmd === 'write' ? readNotes() : '', redact: a.redact });
    if (a.stdout) {
      console.log(b.markdown);
      return 0;
    }
    const path = save(root, b.title, b.markdown);
    if (a.cmd === 'pickup') {
      console.log(b.markdown.replace(/<!-- handoff-snapshot .* -->\n?/, ''));
      console.log(`---\nBuilt from the ${AGENT_LABEL[s.agent]} log (last active ${ago(s.updatedAt)}); that agent left no brief for it. Saved to ${path}`);
    } else {
      console.log(`Saved ${path} (${Math.round(b.markdown.length / 100) / 10} KB, from ${AGENT_LABEL[s.agent]} session ${s.id.slice(0, 8)})`);
      if (b.warnings.length) console.log(`\nThe script found:\n${b.warnings.map((w) => `- ${w}`).join('\n')}`);
      console.log(`\nIn the next agent, open this folder and say: "pick up the handoff" (with the skill), or "read ${path} and continue".`);
    }
    return 0;
  }
  if (a.cmd === 'check') {
    const file = a.file ?? briefs(root)[0]?.path;
    if (!file) throw new Error('No brief in .handoff/. Pass a file, or run: handoff.mjs pickup');
    const snap = readSnapshot(readFileSync(file, 'utf8'));
    const d = drift(snap, cwd);
    console.log(`${file}\nWritten ${ago(Date.parse(snap.at))} from ${AGENT_LABEL[snap.agent as AgentName] ?? snap.agent}.`);
    console.log(d.ok ? `Nothing has changed since: same commit, and all ${Object.keys(snap.files).length} files match.` : `Changed since:\n${d.lines.map((l) => `- ${l}`).join('\n')}`);
    return d.ok ? 0 : 1;
  }
  if (a.cmd === 'list') {
    const refs = findSessions(projectDirs(cwd), a.from).slice(0, 12);
    const me = thisSession(refs)?.id;
    console.log(refs.length ? 'Sessions' : 'No Claude Code, Codex or Gemini CLI sessions found for this folder.');
    for (const r of refs) console.log(`  ${AGENT_LABEL[r.agent].padEnd(11)} ${r.id.slice(0, 13).padEnd(14)} ${ago(r.mtime)}${r.id === me ? '  (this one)' : ''}`);
    const bs = briefs(root);
    if (bs.length) console.log(`Briefs\n${bs.slice(0, 8).map((b) => `  ${b.path}  ${ago(b.mtime)}`).join('\n')}`);
    return 0;
  }
  console.log(HELP);
  return /^(?:help|-h|--help)$/.test(a.cmd) ? 0 : 2;
}

try {
  process.exitCode = run(process.argv.slice(2));
} catch (err) {
  console.error(`handoff: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
