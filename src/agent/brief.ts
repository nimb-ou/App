// The handoff brief: facts from the log and the repo first, the previous agent's own words second, clearly separated.
// Budget: about 2,000 tokens. The full record stays in the session log, whose path is in the brief.

import { join } from 'node:path';
import { Redactor } from '../core/redact.ts';
import { findChecks, type Check } from './checks.ts';
import { abs, fileHash, mtime, rel, repoState, type RepoState } from './repo.ts';
import { AGENT_LABEL, type AgentSession } from './session.ts';

export const SNAPSHOT_RE = /<!-- handoff-snapshot (\{.*\}) -->/;

export interface Snapshot {
  v: 1;
  at: string;
  agent: string;
  session: string;
  branch: string;
  head: string;
  files: Record<string, string | null>; // path relative to the repo root → short hash, null when deleted
}

export interface Brief {
  markdown: string;
  title: string;
  warnings: string[];
}

const clip = (s: string, n: number): string => {
  const t = s.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + ' […]' : t;
};
const oneLine = (s: string, n: number): string => clip(s.replace(/\s+/g, ' '), n);
const quote = (s: string): string => s.split('\n').map((l) => `> ${l}`).join('\n');
const code = (s: string): string => (s.includes('`') ? `\`\` ${s} \`\`` : `\`${s}\``);
const count = (n: number, one: string, many = one + 's'): string => `${n} ${n === 1 ? one : many}`;

const CLAIMS_PASS = /\b(?:tests?|test suite|checks?|build|lint|types?|typecheck|CI|everything|all)\b[^.\n]{0,40}\b(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?|works?|clean)\b/i;
const NEGATED = /\b(?:not|n't|no longer|never|fail\w*|except|but)\b/i;

/** Sentences in which the user set a limit. These are what gets lost first when a session is summarised. */
export function userRules(prompts: { text: string }[], max = 6): string[] {
  const out: string[] = [];
  for (const p of prompts) {
    for (const raw of p.text.replace(/```[\s\S]*?```/g, '').split(/\n+|(?<=[.!?])\s+/)) {
      const s = raw.trim();
      if (s.length < 12 || s.length > 220 || s.endsWith('?')) continue;
      if (/\b(?:do not|don'?t|never|always|must not|you must|must (?:stay|remain|keep|still)|only use|make sure|without (?:changing|touching|breaking)|avoid|keep (?:the|it|all))\b/i.test(s) && !/\bi (?:don'?t|do not)\b/i.test(s) && !out.includes(s)) out.push(s);
    }
  }
  return out.slice(-max);
}

function checkLine(c: Check, changedAfter: string[]): string {
  const stale = /passed$/.test(c.verdict) && changedAfter.length > 0;
  const word = stale ? `${c.verdict.toUpperCase()}, THEN FILES CHANGED` : c.verdict.toUpperCase();
  const why = stale ? `${count(changedAfter.length, 'file')} changed since: ${changedAfter.slice(0, 4).join(', ')}${changedAfter.length > 4 ? ', …' : ''}` : c.why;
  const ev = c.evidence.length ? `\n  ${c.evidence.map(code).join(' · ')}` : '';
  return `- **${word}** ${c.kind}: ${code(oneLine(c.cmd, 110))}${why ? ` (${why})` : ''}${ev}`;
}

export function buildBrief(s: AgentSession, opts: { cwd: string; notes?: string; now?: Date; redact?: boolean }): Brief {
  const now = opts.now ?? new Date();
  const repo: RepoState = repoState(opts.cwd, s.startedAt);
  const redactor = new Redactor(opts.redact !== false);
  const warnings: string[] = [];

  // Files this session touched: through edit tools, still uncommitted, or committed since it started.
  const edited = new Map(s.edits.map((e) => [rel(repo.root, e.path), e.time]));
  const dirty = new Map(repo.dirty.map((d) => [d.path, d.status]));
  const inRepo = [...new Set([...dirty.keys(), ...edited.keys(), ...repo.committedFiles])].filter((p) => !/^(?:\/|[A-Za-z]:)/.test(p));
  const changedAfter = (t: number) => inRepo.filter((p) => mtime(join(repo.root, p)) > t + 1000);

  const checks = findChecks(s.commands).slice(0, 6);
  const lastPrompt = s.prompts.at(-1);
  const failures = s.commands.filter((c) => c.exit !== undefined && c.exit !== 0);
  const unrepeated = failures.filter((f) => !s.commands.some((c) => c.time > f.time && c.exit === 0 && c.cmd === f.cmd) && f.time >= (lastPrompt?.time ?? 0));

  // Contradictions between what the agent said last and what the log and disk show.
  const claim = s.lastReply.replace(/```[\s\S]*?```/g, '').split(/\n+|(?<=[.!?])\s+/).find((x) => CLAIMS_PASS.test(x) && !NEGATED.test(x));
  if (claim) {
    const wrong = checks.find((c) => c.verdict === 'failed') ?? checks.find((c) => !/passed$/.test(c.verdict) || changedAfter(c.time).length > 0);
    if (wrong) warnings.push(`The last reply says "${oneLine(claim, 140)}", but the last run of ${code(oneLine(wrong.cmd, 80))} ${wrong.verdict === 'failed' ? `**failed** (${wrong.why})` : /passed$/.test(wrong.verdict) ? 'was before the latest file changes' : `does not prove it (${wrong.why})`}. Run it again before relying on this.`);
    else if (!checks.length) warnings.push(`The last reply says "${oneLine(claim, 140)}", but the log shows no test, type check, lint or build.`);
  }
  const after = s.commands.filter((c) => c.time > s.lastReplyTime).length;
  if (s.lastReply && after) warnings.push(`The session stopped in the middle of work: ${count(after, 'command')} ran after its last message, so that message is behind.`);
  if (repo.dirty.length) warnings.push(`${count(repo.dirty.length, 'file')} not committed. This work exists only in this folder.`);
  if (repo.ahead) warnings.push(`${count(repo.ahead, 'commit')} not pushed to ${repo.upstream}.`);
  else if (repo.isGit && repo.commits.length && !repo.upstream) warnings.push(`Branch ${code(repo.branch || repo.head.slice(0, 7))} has no upstream, so its commits are only on this machine.`);
  const gone = [...edited.keys()].filter((p) => fileHash(abs(repo.root, p)) === null);
  if (gone.length) warnings.push(`Edited in the session but no longer on disk: ${gone.slice(0, 6).map(code).join(', ')}${gone.length > 6 ? ', …' : ''}.`);

  const title = oneLine(redactor.apply(s.title || s.prompts[0]?.text || 'Untitled session'), 70);
  const L: string[] = [];
  L.push(`# Handoff: ${title}`, '');
  L.push('> **You are picking up work another agent started.** Everything above "In the previous agent\'s words" was read from its session log and',
    '> from git by a script. The words below that line were not checked. Before you change anything, run the check command at the end,',
    '> tell the user in 2 or 3 sentences where things stand, and confirm the next step.', '');
  L.push(`From **${AGENT_LABEL[s.agent]}** · ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC · ${count(s.prompts.length, 'user message')}, ${count(s.commands.length, 'command')}, ${count(s.edits.length, 'file edit')}`, '');

  if (warnings.length) L.push('## Watch out', '', ...warnings.map((w) => `- ${w}`), '');

  L.push('## What the user asked', '');
  if (s.earlier) {
    const intent = s.earlier.match(/Primary Request and Intent:?\**\s*([\s\S]{40,1600}?)(?:\n\s*\d+\.\s|\n#|$)/)?.[1];
    L.push('The log starts after an earlier part was compacted.' + (intent ? ' Its summary of the request (written by the agent):' : ` The agent's summary of it is at the top of the log.`), '');
    if (intent) L.push(quote(clip(intent, 700)), '');
  }
  const P = s.prompts;
  if (P.length) {
    if (P.length > 1) L.push('**First message**', '', quote(clip(P[0].text, 700)), '');
    const mid = P.slice(1, -1);
    if (mid.length) {
      const shown = mid.slice(-6);
      L.push(`**In between**${mid.length > shown.length ? ` (last ${shown.length} of ${mid.length})` : ''}`, '', ...shown.map((p) => `- ${oneLine(p.text, 180)}`), '');
    }
    L.push('**Latest message** (this is what was being worked on)', '', quote(clip(P[P.length - 1].text, 900)), '');
  } else L.push('No message from a person was found in the log.', '');
  const rules = userRules(P);
  if (rules.length) L.push('**Limits the user set** (matched by wording, so check the messages above)', '', ...rules.map((r) => `- ${oneLine(r, 220)}`), '');

  L.push('## State of the work', '');
  if (repo.isGit) L.push(`Branch ${code(repo.branch || 'detached HEAD')} at ${code(repo.head.slice(0, 7) || 'no commits')} ${oneLine(repo.subject, 80)}`, '');
  else L.push('Not a git repository, so only edits made with the agent\'s file tools are listed.', '');
  if (repo.commits.length) L.push(`**Committed since the session started** (${repo.commits.length})`, '', ...repo.commits.slice(0, 8).map((c) => `- ${code(c.hash)} ${oneLine(c.subject, 100)}`), ...(repo.commits.length > 8 ? [`- and ${repo.commits.length - 8} more`] : []), '');
  if (dirty.size) L.push(`**Not committed** (${dirty.size})`, '', ...[...dirty].slice(0, 15).map(([p, st]) => `- ${code(st)} ${code(p)}`), ...(dirty.size > 15 ? [`- and ${dirty.size - 15} more, see \`git status\``] : []), '');
  if (!repo.isGit && edited.size) L.push('**Edited**', '', ...[...edited.keys()].slice(0, 20).map((p) => `- ${code(p)}`), '');

  L.push('## Checks: how each last ended', '');
  L.push(...(checks.length ? checks.map((c) => checkLine(c, changedAfter(c.time))) : ['No test, type check, lint or build was run in this session.']), '');
  if (unrepeated.length) {
    const other = unrepeated.filter((f) => !checks.some((c) => f.cmd.includes(c.cmd))).slice(-4);
    if (other.length) L.push('**Other commands that failed since the latest message, with no identical successful rerun**', '', ...other.map((f) => {
      const err = f.output.split('\n').map((l) => l.trim()).filter((l) => l && !/^(?:Error: )?Exit code/.test(l)).at(-1);
      return `- ${code(oneLine(f.cmd, 100))} (exit ${f.exit})${err ? `: ${oneLine(err, 120)}` : ''}`;
    }), '');
  }

  L.push("## In the previous agent's words (not checked)", '');
  if (opts.notes?.trim()) L.push(clip(opts.notes, 2500), '');
  if (s.lastReply && !opts.notes?.trim()) L.push('**Its last reply**', '', quote(clip(s.lastReply, 1400)), '');
  if (!s.lastReply && !opts.notes?.trim()) L.push('Nothing.', '');

  L.push('## Before you start', '');
  L.push('1. Check for drift since this was written: `node <handoff skill>/scripts/handoff.mjs check` (no skill installed? run `git status` and `git log -1`).');
  L.push(`2. Need more detail? The full log is ${code(s.path)}. Search it; don't read it whole.`);
  L.push('3. Rerun any check above that is not PASSED before building on it.', '');

  const paths = [...new Set([...dirty.keys(), ...edited.keys(), ...repo.committedFiles])].filter((p) => !/^(?:\/|[A-Za-z]:)/.test(p)).slice(0, 200);
  const snap: Snapshot = { v: 1, at: now.toISOString(), agent: s.agent, session: s.id, branch: repo.branch, head: repo.head, files: Object.fromEntries(paths.map((p) => [p, fileHash(join(repo.root, p))])) };
  const markdown = redactor.apply(L.join('\n')) + `\n<!-- handoff-snapshot ${JSON.stringify(snap).replace(/--/g, '-\\u002d')} -->\n`;
  return { markdown, title, warnings: warnings.map((w) => redactor.apply(w)) };
}
