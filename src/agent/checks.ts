// Finds the tests, type checks, lints and builds in a session and says how each last ended, without over-claiming:
// an exit code of 0 proves nothing when the command was piped into `tail`, and a pass is stale once files change.

import type { CommandRun } from './session.ts';

const RUNNER = String.raw`(?:npx\s+(?:-y\s+)?|bunx\s+|pnpm\s+(?:exec|dlx)\s+|yarn\s+|uv\s+run\s+|poetry\s+run\s+|bundle\s+exec\s+|python3?\s+-m\s+)?`;
const KINDS: [string, RegExp][] = [
  ['test', new RegExp(String.raw`^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:t|test)(?:[:\w-]*)?|${RUNNER}(?:jest|vitest|mocha|ava|pytest|unittest|tox|nox|rspec|phpunit|playwright\s+test|cypress\s+run)|node\s+(?:\S+\s+)*--test|(?:node|python3?|deno\s+run|bun)\s+\S*test\S*\.\w+|cargo\s+(?:nextest|test)|go\s+test|make\s+(?:test|check)|deno\s+test|dotnet\s+test|swift\s+test|mix\s+test|(?:\./)?(?:gradlew|gradle|mvnw|mvn)\s.*\b(?:test|check|verify))\b`)],
  ['type check', new RegExp(String.raw`^(?:${RUNNER}(?:tsc|mypy|pyright|vue-tsc)|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:typecheck|type-check|types)|cargo\s+check|go\s+vet)\b`)],
  ['lint', new RegExp(String.raw`^(?:${RUNNER}(?:eslint|ruff|flake8|biome|oxlint|rubocop|golangci-lint)|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?lint|cargo\s+clippy)\b`)],
  ['build', new RegExp(String.raw`^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build|cargo\s+build|go\s+build|make(?:\s+(?:all|build))?$|docker\s+build|dotnet\s+build|(?:\./)?(?:gradlew|gradle|mvnw|mvn)\s.*\b(?:build|package|assemble))\b`)],
];

export type Verdict = 'passed' | 'looks passed' | 'failed' | 'unclear' | 'no result';

export interface Check {
  kind: string;
  cmd: string; // the check itself, without the surrounding shell
  verdict: Verdict;
  why: string;
  exit?: number;
  evidence: string[]; // lines of its output that state a result
  time: number;
  runs: number;
}

interface Segment {
  text: string;
  sep: string; // the operator after it: && ; || | & or ''
}

/** Split a shell line on top-level operators. Quotes and heredoc bodies are respected; anything fancier stays whole. */
export function splitShell(cmd: string): Segment[] {
  const src = cmd.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g, '$3').replace(/\\\n/g, ' ');
  const out: Segment[] = [];
  let buf = '';
  let quote = '';
  const push = (sep: string) => {
    const text = buf.trim().replace(/^[({]\s*|\s*[)}]$/g, '');
    if (text) out.push({ text, sep });
    buf = '';
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\' && quote === '"') buf += src[i++];
      else if (c === quote) quote = '';
      buf += src[i];
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    const two = src.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      push(two);
      i++;
    } else if (c === '|' || c === ';' || c === '\n') push(c === '\n' ? ';' : c);
    else if (c === '&' && src[i - 1] !== '>' && src[i + 1] !== '>') push('&');
    else buf += c;
  }
  push('');
  return out;
}

// Which output lines belong to which kind of check. Several commands often share one output, so each kind only trusts
// wording that its own tools print.
interface Wording {
  bad: RegExp;
  good: RegExp;
}
const WORDING: Record<string, Wording> = {
  test: {
    bad: /\b[1-9]\d*\s+(?:tests?\s+|specs?\s+|suites?\s+)?(?:failed|failing|failures?)\b|\bfail(?:ed)?:?\s+[1-9]\d*\b|^\s*FAIL(?:ED)?\b|\bFAILED\b|^not ok\b/,
    good: /\bfail(?:ed)?:?\s+0\b|\b0\s+(?:tests?\s+)?(?:failed|failures?)\b|\b[1-9]\d*\s+(?:tests?\s+)?(?:passed|passing)\b|\bpass(?:ed)?:?\s+[1-9]\d*\b|\btest result: ok\b/,
  },
  'type check': { bad: /\berror TS\d+:|\bFound [1-9]\d* errors?\b|\.pyi?:\d+:(?:\d+:)? error:/, good: /\bFound 0 errors\b|\bno issues found\b|\b0 errors, / },
  lint: { bad: /[✖✕]\s*[1-9]\d* problems?|\bFound [1-9]\d* errors?\b/, good: /\bAll checks passed\b|\b0 (?:problems|errors)\b/ },
  build: { bad: /\bBUILD FAILED\b|\bFailed to compile\b|^error(?:\[\w+\])?:/, good: /\bBUILD SUCCESS|\bbuilt in \d|\bCompiled successfully\b/ },
};

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

export function findChecks(commands: CommandRun[]): Check[] {
  const latest = new Map<string, Check>();
  for (const run of commands) {
    const segs = splitShell(run.cmd);
    segs.forEach((seg, i) => {
      const text = seg.text.replace(/^(?:(?:env\s+)?[A-Z_][A-Z0-9_]*=\S+\s+|time\s+|timeout\s+\S+\s+)+/, '');
      const kind = KINDS.find(([, re]) => re.test(text))?.[0];
      if (!kind || /\s--(?:help|version)\b/.test(text)) return;
      const cmd = text.replace(/\s*\d?>+\s*(?:&\d|\S+)/g, '').trim();
      const w = WORDING[kind];
      // "[1]+ Done …" is the shell reporting on a background job, not a result.
      const lines = stripAnsi(run.output).split('\n').map((l) => l.trim()).filter((l) => (w.bad.test(l) || w.good.test(l)) && !/^\[\d+\]/.test(l));
      // The exit code is this check's own only if nothing after it can replace it.
      const owns = segs.slice(i).every((s) => s.sep === '' || s.sep === '&&');
      const alone = segs.length === 1;
      // Two checks of one kind in a single command share an output that cannot be split.
      const mine = segs.filter((s) => KINDS.find(([k]) => k === kind)![1].test(s.text)).length === 1;
      const bad = mine && lines.some((l) => w.bad.test(l));
      const good = mine && lines.some((l) => w.good.test(l));
      let verdict: Verdict;
      let why = '';
      if (run.exit === undefined) [verdict, why] = ['no result', 'the log has no result for it (still running, interrupted or in the background)'];
      else if (owns && run.exit === 0) verdict = 'passed';
      else if (alone) [verdict, why] = ['failed', `exit code ${run.exit}`];
      else if (bad) [verdict, why] = ['failed', 'its output reports failures'];
      else if (run.exit !== 0) [verdict, why] = ['unclear', `the whole command ended with exit code ${run.exit}, but it ran several things`];
      else if (good) [verdict, why] = ['looks passed', 'going by its output; its own exit code is not in the log'];
      else [verdict, why] = ['unclear', seg.sep === '|' ? 'its exit code was hidden by a pipe' : 'other commands ran after it, so its own exit code is unknown'];
      const key = `${kind}:${cmd.slice(0, 160)}`;
      const evidence = (!mine ? [] : bad ? lines.filter((l) => w.bad.test(l)) : lines).slice(-3).map((l) => (l.length > 160 ? l.slice(0, 157) + '…' : l));
      latest.set(key, { kind, cmd, verdict, why, exit: run.exit, evidence, time: run.time, runs: (latest.get(key)?.runs ?? 0) + 1 });
    });
  }
  // An old failure is news only until a later run of the same kind passes.
  const all = [...latest.values()].sort((a, b) => b.time - a.time);
  const good = (c: Check) => c.verdict === 'passed' || c.verdict === 'looks passed';
  return all.filter((c, i) => good(c) || !all.slice(0, i).some((later) => later.kind === c.kind && good(later)));
}
