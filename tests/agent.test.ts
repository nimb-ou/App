import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildBrief, userRules } from '../src/agent/brief.ts';
import { findChecks, splitShell } from '../src/agent/checks.ts';
import { drift, readSnapshot } from '../src/agent/drift.ts';
import { currentSession, parseClaudeSession, parseCodexSession, parseGeminiSession, sniffAgent, type CommandRun } from '../src/agent/session.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CODEX = join(ROOT, 'fixtures/agents/codex-0.179-false-pass.jsonl');
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-')));
after(() => rmSync(tmp, { recursive: true, force: true }));

const run = (cmd: string, exit: number | undefined, output = '', time = 1): CommandRun => ({ cmd, exit, output, time });
const verdict = (cmd: string, exit: number | undefined, output = '') => findChecks([run(cmd, exit, output)]).map((c) => c.verdict);

function repo(name: string): string {
  const dir = join(tmp, name);
  mkdirSync(dir);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.com');
  g('config', 'user.name', 't');
  g('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.mjs'), 'export const a = 1;\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  return dir;
}

/** A Claude Code log with the record shapes seen in real ones. */
function claudeLog(cwd: string, file: string, rows: object[]): string {
  const base = { cwd, sessionId: 's1', isSidechain: false };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, rows.map((r, i) => JSON.stringify({ ...base, timestamp: new Date(Date.now() - 60000 + i * 1000).toISOString(), ...r })).join('\n') + '\n{"half');
  return file;
}
const human = (text: string) => ({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } });
const bash = (id: string, command: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
const result = (id: string, content: string, is_error = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
const say = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

describe('checks: how a test run really ended', () => {
  it('trusts an exit code only when it belongs to the check', () => {
    assert.deepEqual(verdict('npm test', 0), ['passed']);
    assert.deepEqual(verdict('cd app && npm test', 0), ['passed']);
    assert.deepEqual(verdict('pytest -q', 1), ['failed']);
    assert.deepEqual(verdict('npm test | tail -5', 0, 'done'), ['unclear']);
    assert.deepEqual(verdict('npm test; echo done', 0, 'done'), ['unclear']);
    assert.deepEqual(verdict('npm test', undefined), ['no result']);
  });
  it('reads the output when the exit code is hidden', () => {
    assert.deepEqual(verdict('npm test 2>&1 | grep -E "pass|fail"', 0, 'ℹ pass 96\nℹ fail 0'), ['looks passed']);
    assert.deepEqual(verdict('npm test 2>&1 | tail -3', 0, 'ℹ pass 90\nℹ fail 2'), ['failed']);
    assert.deepEqual(verdict('cargo test | tail', 0, 'test result: FAILED. 3 passed; 1 failed'), ['failed']);
  });
  it('does not blame one command for the output of another', () => {
    assert.deepEqual(findChecks([run('npx tsc --noEmit; npm test | tail -2', 0, 'pass 3\nfail 1')]).map((c) => [c.kind, c.verdict]), [['type check', 'unclear'], ['test', 'failed']]);
    assert.deepEqual(verdict('npm test a | tail; npm test b | tail', 0, 'fail 0\nfail 2'), ['unclear', 'unclear']);
  });
  it('drops an old failure once the same kind passes, and ignores text that only mentions tests', () => {
    assert.deepEqual(findChecks([run('node --test a.ts', 1, '', 1), run('npm test', 0, '', 2)]).map((c) => c.verdict), ['passed']);
    assert.deepEqual(verdict('git commit -m "npm test; fix"', 0), []);
    assert.deepEqual(verdict("cat > x <<'EOF'\nnpm test\nEOF", 0), []);
    assert.equal(splitShell('a "b && c" && d | e').length, 3);
  });
});

describe('reading logs', () => {
  it('Codex: a real log in which the agent says the test passes and it does not', () => {
    const s = parseCodexSession(CODEX);
    assert.equal(s.cwd, '/work/add');
    assert.deepEqual(s.prompts.map((p) => p.text), ['Fix the failing test in this repo. Do not change test.mjs.']);
    assert.deepEqual(s.commands.map((c) => [c.cmd, c.exit]), [['node test.mjs', 1], ['node test.mjs', 1]]);
    assert.equal(s.edits.length, 0, 'the patch was rejected, so nothing was edited');
    const b = buildBrief(s, { cwd: repo('codex') });
    assert.match(b.warnings[0], /The last reply says "The test passes\.", but the last run of `node test\.mjs` \*\*failed\*\*/);
    assert.match(b.markdown, /Limits the user set[\s\S]*Do not change test\.mjs/);
  });
  it('Gemini CLI: a real log with a failing run, an edit and a clean run', () => {
    const file = join(ROOT, 'fixtures/agents/gemini-0.74-fixed.jsonl');
    assert.equal(sniffAgent(file), 'gemini');
    assert.equal(sniffAgent(CODEX), 'codex');
    const s = parseGeminiSession(file);
    assert.deepEqual(s.prompts.map((p) => p.text), ['Fix the failing test in this repo. Do not change test.mjs.']);
    assert.deepEqual(s.commands.map((c) => [c.cmd, c.exit, c.output.trim()]), [['node test.mjs', 1, 'FAIL add'], ['node test.mjs', 0, 'ok']]);
    assert.deepEqual(s.edits.map((e) => e.path), ['/work/add/add.mjs']);
    assert.equal(s.lastReply, 'Fixed add(). The test passes.');
    const dir = repo('gemini');
    for (const c of s.commands) c.time = Date.now() + 5000; // the log is older than this test's files
    assert.ok(!buildBrief(s, { cwd: dir }).warnings.some((w) => /last reply says/.test(w)), 'a true claim is not questioned');
  });
  it('Claude Code: keeps what a person typed, drops system notices, other agents and failed edits', () => {
    const dir = repo('claude');
    const edit = (id: string, f: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: join(dir, f) } }] } });
    const s = parseClaudeSession(claudeLog(dir, join(tmp, 'c1.jsonl'), [
      human('Add b<system-reminder>secret harness text</system-reminder>'),
      { type: 'user', isMeta: true, message: { content: 'meta' } },
      { type: 'user', origin: { kind: 'task-notification' }, message: { content: '<task-notification>x</task-notification>' } },
      { type: 'user', isSidechain: true, message: { content: 'subagent prompt' } },
      { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'peer' }, prompt: 'from another agent' } },
      { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'and c' } },
      edit('e1', 'a.mjs'), result('e1', 'ok'), edit('e2', 'nope.mjs'), result('e2', 'no match', true),
      bash('b1', 'npm test'), result('b1', 'Error: Exit code 1\n2 failed', true), say('Done.'),
    ]));
    assert.deepEqual(s.prompts.map((p) => p.text), ['Add b', 'and c']);
    assert.deepEqual(s.edits.map((e) => e.path), [join(dir, 'a.mjs')]);
    assert.equal(s.commands[0].exit, 1);
    assert.equal(s.lastReply, 'Done.');
  });
  it('knows its own session, also when one agent was started by another', () => {
    const ref = (agent: 'claude' | 'codex' | 'gemini', id: string, mtime: number) => ({ agent, id, path: '', mtime });
    const all = [ref('gemini', 'g2', 9), ref('claude', 'c1', 5), ref('gemini', 'g1', 3)];
    assert.equal(currentSession(all, { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'c1', GEMINI_CLI: '1' })?.id, 'g2');
    assert.equal(currentSession(all, { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'c1' })?.id, 'c1');
    assert.equal(currentSession(all, { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'elsewhere' }), undefined);
  });
  it('says when a session was cut off in the middle of work', () => {
    const dir = repo('cut');
    const log = (rows: object[]) => buildBrief(parseClaudeSession(claudeLog(dir, join(tmp, `${Math.random()}.jsonl`), [human('Go'), ...rows])), { cwd: dir }).warnings.join();
    assert.match(log([say('Step 1 done.'), bash('b1', 'npm test'), result('b1', 'Error: Exit code 1', true)]), /stopped in the middle of work: 1 command ran after/);
    assert.doesNotMatch(log([bash('b1', 'npm test'), result('b1', 'ok'), say('Done.')]), /stopped in the middle/);
  });
  it('finds the limits a user set without inventing them', () => {
    assert.deepEqual(userRules([{ text: "Add login. Don't touch the billing code.\nThere must be a lot of ideas here. I don't know why it fails. Should we never cache? The output must stay the same." }]), ["Don't touch the billing code.", 'The output must stay the same.']);
  });
});

describe('brief and drift', () => {
  const session = (dir: string, extra: object[] = []) => parseClaudeSession(claudeLog(dir, join(tmp, `${Math.random()}.jsonl`), [human('Fix it, mail joe@corp.io'), bash('b1', 'npm test'), result('b1', 'ok'), say('All tests pass.'), ...extra]));
  it('says a pass is out of date once files change, and warns about work that is only local', () => {
    const dir = repo('stale');
    const s = session(dir);
    s.commands[0].time = Date.now() - 50000;
    writeFileSync(join(dir, 'a.mjs'), 'export const a = 2;\n');
    const b = buildBrief(s, { cwd: dir });
    assert.match(b.markdown, /PASSED, THEN FILES CHANGED.*a\.mjs/);
    assert.ok(b.warnings.some((w) => /was before the latest file changes/.test(w)));
    assert.ok(b.warnings.some((w) => /1 file not committed/.test(w)));
    assert.doesNotMatch(b.markdown, /joe@corp\.io/);
    assert.ok(b.markdown.length < 6000);
  });
  it('is quiet when the claim is true, and keeps the notes apart from the facts', () => {
    const dir = repo('clean');
    const s = session(dir);
    s.commands[0].time = Date.now();
    const b = buildBrief(s, { cwd: dir, notes: 'Next: ship it' });
    assert.ok(!b.warnings.some((w) => /last reply says/.test(w)));
    assert.ok(b.markdown.indexOf('Next: ship it') > b.markdown.indexOf('not checked)'));
  });
  it('check: same, changed, missing, new commits, unknown commit', () => {
    const dir = repo('drift');
    writeFileSync(join(dir, 'a.mjs'), 'v2\n');
    writeFileSync(join(dir, 'new -- file.txt'), 'x\n');
    const snap = readSnapshot(buildBrief(session(dir), { cwd: dir }).markdown);
    assert.deepEqual(Object.keys(snap.files).sort(), ['a.mjs', 'new -- file.txt']);
    assert.equal(drift(snap, dir).ok, true);
    writeFileSync(join(dir, 'a.mjs'), 'v3\n');
    rmSync(join(dir, 'new -- file.txt'));
    execFileSync('git', ['commit', '-qam', 'later'], { cwd: dir });
    const d = drift(snap, dir).lines.join('\n');
    assert.match(d, /1 newer commit/);
    assert.match(d, /Missing here: new -- file\.txt/);
    assert.match(d, /Changed since the handoff: a\.mjs/);
    assert.match(drift({ ...snap, head: 'f'.repeat(40) }, dir).lines.join('\n'), /not in this clone/);
  });
});

describe('the shipped script', () => {
  const SCRIPT = join(ROOT, 'skills/handoff/scripts/handoff.mjs');
  it('hands work from Claude Code to Codex and back through real folders', () => {
    const dir = repo('e2e');
    const home = join(tmp, 'home');
    claudeLog(dir, join(home, 'claude/projects', dir.replace(/[^A-Za-z0-9]/g, '-'), 'sess-claude.jsonl'), [human('Make a return 2'), say('Half done.')]);
    const env = (extra: object) => ({ PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'), ...extra });
    const h = (args: string[], extra: object) => execFileSync('node', [SCRIPT, ...args], { cwd: dir, env: env(extra), encoding: 'utf8' });
    // Codex arrives; Claude left no brief.
    const built = h(['pickup'], { CODEX_THREAD_ID: 'me' });
    assert.match(built, /Make a return 2/);
    assert.match(built, /that agent left no brief/);
    // Claude writes one on purpose; pickup prefers it and checks it.
    execFileSync('bash', ['-c', `node "${SCRIPT}" write <<'EOF'\nNext: edit a.mjs\nEOF`], { cwd: dir, env: env({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'sess-claude' }) });
    const saved = h(['pickup'], { CODEX_THREAD_ID: 'me' });
    assert.match(saved, /Next: edit a\.mjs/);
    assert.match(saved, /nothing has changed since it was written/);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }), '', '.handoff/ stays out of git');
    assert.throws(() => h(['pickup', '--from', 'codex'], {}), /No Codex session found/);
  });
  it('has no network code and matches the skill it ships in', () => {
    const src = readFileSync(SCRIPT, 'utf8');
    assert.doesNotMatch(src, /\bfetch\(|node:https?|node:net|WebSocket/);
    assert.match(readFileSync(join(ROOT, 'skills/handoff/SKILL.md'), 'utf8'), /^---\nname: handoff\ndescription: .{100,1024}\n/);
  });
});
