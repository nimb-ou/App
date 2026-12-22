// src/agent/cli.ts
import { existsSync as existsSync2, fstatSync, mkdirSync, readdirSync as readdirSync2, readFileSync as readFileSync3, realpathSync, statSync as statSync3, writeFileSync } from "node:fs";
import { join as join5, resolve as resolve2 } from "node:path";

// src/core/util.ts
function slugify(s, max = 48) {
  const slug = s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/g, "");
  return slug || "conversation";
}
function isRecord(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// src/agent/brief.ts
import { join as join3 } from "node:path";

// src/core/redact.ts
var DEFAULT_RULES = [
  { id: "private_key", label: "PRIVATE KEY", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { id: "anthropic_key", label: "ANTHROPIC KEY", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { id: "openai_key", label: "OPENAI KEY", re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g },
  { id: "github_token", label: "GITHUB TOKEN", re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g },
  { id: "aws_access_key", label: "AWS KEY", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: "google_api_key", label: "GOOGLE KEY", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: "cloudflare_token", label: "CLOUDFLARE TOKEN", re: /\bcf(?:at|ut|k)_[A-Za-z0-9_-]{30,}/g },
  { id: "slack_token", label: "SLACK TOKEN", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { id: "stripe_key", label: "STRIPE KEY", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}/g },
  { id: "jwt", label: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { id: "bearer", label: "BEARER TOKEN", re: /\b(Bearer\s+)[A-Za-z0-9._~+/-]{20,}=*/g },
  { id: "password_assign", label: "PASSWORD", re: /\b((?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*)(["']?)[^\s"']{6,}\2/gi },
  { id: "email", label: "EMAIL", re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  // Cards run before phones so a Luhn-valid card is not mislabelled as a phone number.
  { id: "card", label: "CARD", re: /(?<![\w.-])\d(?:[ -]?\d){12,18}(?![\w.-])/g },
  // Not inside identifiers (UUIDs, hashes, version strings): no word char, dot or hyphen on either side.
  { id: "phone", label: "PHONE", re: /(?<![\w.-]|\d\s)\+?\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]\d{3,4}[\s.-]\d{3,4}(?![\w.-]|\s\d)/g }
];
var EMAIL_ALLOW = /^(?:noreply|no-reply|donotreply|example|user|test)@|@(?:example\.(?:com|org|net)|anthropic\.com|users\.noreply\.github\.com)$/i;
var Redactor = class {
  counts = {};
  rules;
  enabled;
  constructor(enabled = true, rules = DEFAULT_RULES, terms = []) {
    this.enabled = enabled;
    const custom = terms.map((t) => t.trim()).filter((t) => t.length >= 3).map((t, i) => ({ id: "custom", label: `TERM${i + 1}`, re: new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi") }));
    this.rules = [...custom, ...rules];
  }
  apply(text) {
    if (!this.enabled || !text) return text;
    let out = text;
    for (const rule of this.rules) {
      out = out.replace(rule.re, (match, ...groups) => {
        if (rule.id === "email" && EMAIL_ALLOW.test(match)) return match;
        if (rule.id === "card" && !luhn(match)) return match;
        if (rule.id === "phone" && match.replace(/\D/g, "").length < 9) return match;
        this.counts[rule.id] = (this.counts[rule.id] ?? 0) + 1;
        const prefix = (rule.id === "bearer" || rule.id === "password_assign") && typeof groups[0] === "string" ? groups[0] : "";
        return `${prefix}[REDACTED:${rule.label}]`;
      });
    }
    return out;
  }
};
function luhn(s) {
  const digits = s.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

// src/agent/checks.ts
var RUNNER = String.raw`(?:npx\s+(?:-y\s+)?|bunx\s+|pnpm\s+(?:exec|dlx)\s+|yarn\s+|uv\s+run\s+|poetry\s+run\s+|bundle\s+exec\s+|python3?\s+-m\s+)?`;
var KINDS = [
  ["test", new RegExp(String.raw`^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:t|test)(?:[:\w-]*)?|${RUNNER}(?:jest|vitest|mocha|ava|pytest|unittest|tox|nox|rspec|phpunit|playwright\s+test|cypress\s+run)|node\s+(?:\S+\s+)*--test|(?:node|python3?|deno\s+run|bun)\s+\S*test\S*\.\w+|cargo\s+(?:nextest|test)|go\s+test|make\s+(?:test|check)|deno\s+test|dotnet\s+test|swift\s+test|mix\s+test|(?:\./)?(?:gradlew|gradle|mvnw|mvn)\s.*\b(?:test|check|verify))\b`)],
  ["type check", new RegExp(String.raw`^(?:${RUNNER}(?:tsc|mypy|pyright|vue-tsc)|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:typecheck|type-check|types)|cargo\s+check|go\s+vet)\b`)],
  ["lint", new RegExp(String.raw`^(?:${RUNNER}(?:eslint|ruff|flake8|biome|oxlint|rubocop|golangci-lint)|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?lint|cargo\s+clippy)\b`)],
  ["build", new RegExp(String.raw`^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build|cargo\s+build|go\s+build|make(?:\s+(?:all|build))?$|docker\s+build|dotnet\s+build|(?:\./)?(?:gradlew|gradle|mvnw|mvn)\s.*\b(?:build|package|assemble))\b`)]
];
function splitShell(cmd) {
  const src = cmd.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g, "$3").replace(/\\\n/g, " ");
  const out = [];
  let buf = "";
  let quote2 = "";
  const push = (sep) => {
    const text = buf.trim().replace(/^[({]\s*|\s*[)}]$/g, "");
    if (text) out.push({ text, sep });
    buf = "";
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote2) {
      if (c === "\\" && quote2 === '"') buf += src[i++];
      else if (c === quote2) quote2 = "";
      buf += src[i];
      continue;
    }
    if (c === "'" || c === '"') quote2 = c;
    const two = src.slice(i, i + 2);
    if (two === "&&" || two === "||") {
      push(two);
      i++;
    } else if (c === "|" || c === ";" || c === "\n") push(c === "\n" ? ";" : c);
    else if (c === "&" && src[i - 1] !== ">" && src[i + 1] !== ">") push("&");
    else buf += c;
  }
  push("");
  return out;
}
var WORDING = {
  test: {
    bad: /\b[1-9]\d*\s+(?:tests?\s+|specs?\s+|suites?\s+)?(?:failed|failing|failures?)\b|\bfail(?:ed)?:?\s+[1-9]\d*\b|^\s*FAIL(?:ED)?\b|\bFAILED\b|^not ok\b/,
    good: /\bfail(?:ed)?:?\s+0\b|\b0\s+(?:tests?\s+)?(?:failed|failures?)\b|\b[1-9]\d*\s+(?:tests?\s+)?(?:passed|passing)\b|\bpass(?:ed)?:?\s+[1-9]\d*\b|\btest result: ok\b/
  },
  "type check": { bad: /\berror TS\d+:|\bFound [1-9]\d* errors?\b|\.pyi?:\d+:(?:\d+:)? error:/, good: /\bFound 0 errors\b|\bno issues found\b|\b0 errors, / },
  lint: { bad: /[✖✕]\s*[1-9]\d* problems?|\bFound [1-9]\d* errors?\b/, good: /\bAll checks passed\b|\b0 (?:problems|errors)\b/ },
  build: { bad: /\bBUILD FAILED\b|\bFailed to compile\b|^error(?:\[\w+\])?:/, good: /\bBUILD SUCCESS|\bbuilt in \d|\bCompiled successfully\b/ }
};
var stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
function findChecks(commands) {
  const latest = /* @__PURE__ */ new Map();
  for (const run2 of commands) {
    const segs = splitShell(run2.cmd);
    segs.forEach((seg, i) => {
      const text = seg.text.replace(/^(?:(?:env\s+)?[A-Z_][A-Z0-9_]*=\S+\s+|time\s+|timeout\s+\S+\s+)+/, "");
      const kind = KINDS.find(([, re]) => re.test(text))?.[0];
      if (!kind || /\s--(?:help|version)\b/.test(text)) return;
      const cmd = text.replace(/\s*\d?>+\s*(?:&\d|\S+)/g, "").trim();
      const w = WORDING[kind];
      const lines = stripAnsi(run2.output).split("\n").map((l) => l.trim()).filter((l) => (w.bad.test(l) || w.good.test(l)) && !/^\[\d+\]/.test(l));
      const owns = segs.slice(i).every((s) => s.sep === "" || s.sep === "&&");
      const alone = segs.length === 1;
      const mine = segs.filter((s) => KINDS.find(([k]) => k === kind)[1].test(s.text)).length === 1;
      const bad = mine && lines.some((l) => w.bad.test(l));
      const good2 = mine && lines.some((l) => w.good.test(l));
      let verdict;
      let why = "";
      if (run2.exit === void 0) [verdict, why] = ["no result", "the log has no result for it (still running, interrupted or in the background)"];
      else if (owns && run2.exit === 0) verdict = "passed";
      else if (alone) [verdict, why] = ["failed", `exit code ${run2.exit}`];
      else if (bad) [verdict, why] = ["failed", "its output reports failures"];
      else if (run2.exit !== 0) [verdict, why] = ["unclear", `the whole command ended with exit code ${run2.exit}, but it ran several things`];
      else if (good2) [verdict, why] = ["looks passed", "going by its output; its own exit code is not in the log"];
      else [verdict, why] = ["unclear", seg.sep === "|" ? "its exit code was hidden by a pipe" : "other commands ran after it, so its own exit code is unknown"];
      const key = `${kind}:${cmd.slice(0, 160)}`;
      const evidence = (!mine ? [] : bad ? lines.filter((l) => w.bad.test(l)) : lines).slice(-3).map((l) => l.length > 160 ? l.slice(0, 157) + "\u2026" : l);
      latest.set(key, { kind, cmd, verdict, why, exit: run2.exit, evidence, time: run2.time, runs: (latest.get(key)?.runs ?? 0) + 1 });
    });
  }
  const all = [...latest.values()].sort((a, b) => b.time - a.time);
  const good = (c) => c.verdict === "passed" || c.verdict === "looks passed";
  return all.filter((c, i) => good(c) || !all.slice(0, i).some((later) => later.kind === c.kind && good(later)));
}

// src/agent/repo.ts
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
function git(cwd, ...args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 * 1024 * 1024 }).replace(/\n$/, "");
  } catch {
    return "";
  }
}
function repoState(cwd, sinceMs) {
  const root = git(cwd, "rev-parse", "--show-toplevel") || cwd;
  const isGit = git(cwd, "rev-parse", "--is-inside-work-tree") === "true";
  const s = { root, isGit, branch: "", head: "", subject: "", upstream: "", ahead: 0, dirty: [], commits: [], committedFiles: [] };
  if (!isGit) return s;
  s.branch = git(root, "symbolic-ref", "--short", "-q", "HEAD");
  [s.head, s.subject] = [git(root, "rev-parse", "HEAD"), git(root, "log", "-1", "--format=%s")];
  s.upstream = git(root, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}");
  if (s.upstream) s.ahead = Number(git(root, "rev-list", "--count", "@{upstream}..HEAD")) || 0;
  const parts = git(root, "status", "--porcelain=v1", "-z", "--untracked-files=all").split("\0").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i].slice(0, 2);
    const path = parts[i].slice(3);
    if (/[RC]/.test(status)) i++;
    if (!path.startsWith(".handoff/")) s.dirty.push({ status: status.trim(), path });
  }
  if (sinceMs && s.head) {
    const since = `--since=${new Date(sinceMs).toISOString()}`;
    s.commits = git(root, "log", since, "--format=%h%x09%s").split("\n").filter(Boolean).map((l) => ({ hash: l.split("	")[0], subject: l.split("	").slice(1).join("	") }));
    s.committedFiles = [...new Set(git(root, "log", since, "--name-only", "--format=").split("\n").filter(Boolean))];
  }
  return s;
}
function fileHash(path) {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 12);
  } catch {
    return null;
  }
}
function mtime(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}
var rel = (root, path) => relative(root, path).startsWith("..") ? path : relative(root, path) || ".";
var abs = (root, path) => path.startsWith("/") || /^[A-Za-z]:/.test(path) ? path : join(root, path);

// src/agent/session.ts
import { existsSync, openSync, readdirSync, readFileSync as readFileSync2, readSync, closeSync, statSync as statSync2 } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join as join2, resolve } from "node:path";
var AGENT_LABEL = { claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI" };
var isAgent = (v) => typeof v === "string" && v in AGENT_LABEL;
var str = (v) => typeof v === "string" ? v : "";
var ms = (v) => Date.parse(str(v)) || 0;
function* records(path) {
  for (const line of readFileSync2(path, "utf8").split("\n")) {
    if (!line) continue;
    try {
      const o = JSON.parse(line);
      if (isRecord(o)) yield o;
    } catch {
    }
  }
}
function blocks(content) {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content.filter(isRecord) : [];
}
var textOf = (content) => blocks(content).map((b) => str(b.text)).filter(Boolean).join("\n");
var HARNESS = /^\s*<(task-notification|local-command|command-name|command-message|bash-input|bash-stdout|user-memory-input)/;
var cleanPrompt = (s) => s.replace(/<(system-reminder|local-command-caveat|command-name|command-message|command-args|local-command-stdout)\b[^>]*>[\s\S]*?<\/\1>/g, "").trim();
function parseClaudeSession(path) {
  const s = { agent: "claude", id: basename(path, ".jsonl"), path, cwd: "", startedAt: 0, updatedAt: 0, prompts: [], commands: [], edits: [], lastReply: "", lastReplyTime: 0 };
  const pending = /* @__PURE__ */ new Map();
  const edits = /* @__PURE__ */ new Map();
  const addPrompt = (raw, time) => {
    if (HARNESS.test(raw)) return;
    const text = cleanPrompt(raw);
    if (text && s.prompts.at(-1)?.text !== text) s.prompts.push({ text, time });
  };
  for (const r of records(path)) {
    if (r.isSidechain === true) continue;
    const time = ms(r.timestamp);
    if (time) {
      s.startedAt ||= time;
      s.updatedAt = time;
    }
    s.cwd ||= str(r.cwd);
    const origin = isRecord(r.origin) ? str(r.origin.kind) : "";
    if (r.type === "custom-title") s.title = str(r.customTitle).trim() || s.title;
    if (r.type === "attachment" && isRecord(r.attachment) && r.attachment.type === "queued_command") {
      const o = isRecord(r.attachment.origin) ? str(r.attachment.origin.kind) : "";
      if (r.attachment.commandMode === "prompt" && (!o || o === "human")) addPrompt(str(r.attachment.prompt) || textOf(r.attachment.prompt), time);
      continue;
    }
    if (!isRecord(r.message)) continue;
    const content = blocks(r.message.content);
    if (r.type === "user") {
      if (r.isCompactSummary === true) {
        if (!s.prompts.length) s.earlier = textOf(r.message.content);
        continue;
      }
      for (const b of content) {
        if (b.type !== "tool_result") continue;
        const id = str(b.tool_use_id);
        const run2 = pending.get(id);
        if (b.is_error === true) edits.delete(id);
        if (!run2) continue;
        run2.output = textOf(b.content);
        run2.time = time || run2.time;
        const code2 = run2.output.match(/^(?:Error: )?Exit code (\d+)/)?.[1];
        if (/^Command running in background/.test(run2.output)) continue;
        run2.exit = code2 ? Number(code2) : b.is_error === true ? 1 : 0;
      }
      if (content.some((b) => b.type === "tool_result") || r.isMeta === true || origin && origin !== "human") continue;
      addPrompt(textOf(r.message.content), time);
    } else if (r.type === "assistant") {
      for (const b of content) {
        if (b.type === "text" && str(b.text).trim()) [s.lastReply, s.lastReplyTime] = [str(b.text).trim(), time];
        if (b.type !== "tool_use" || !isRecord(b.input)) continue;
        const name = str(b.name);
        if (name === "Bash") {
          const run2 = { cmd: str(b.input.command), time, output: "" };
          s.commands.push(run2);
          pending.set(str(b.id), run2);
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
var PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
var SHELL_TOOLS = /^(exec_command|shell|shell_command|local_shell|container\.exec)$/;
function codexCommand(args) {
  const c = args.cmd ?? args.command;
  if (Array.isArray(c)) return c.length >= 3 && /^-l?c$/.test(str(c[1])) ? str(c[2]) : c.map(str).join(" ");
  return str(c);
}
function parseCodexSession(path) {
  const s = { agent: "codex", id: "", path, cwd: "", startedAt: 0, updatedAt: 0, prompts: [], commands: [], edits: [], lastReply: "", lastReplyTime: 0 };
  const pending = /* @__PURE__ */ new Map();
  const patches = /* @__PURE__ */ new Map();
  const addPrompt = (text, time) => {
    const t = text.trim();
    if (t && s.prompts.at(-1)?.text !== t) s.prompts.push({ text: t, time });
  };
  const patchFiles = (text, time) => [...text.matchAll(PATCH_FILE)].map((m) => ({ path: isAbsolute(m[1]) ? m[1].trim() : resolve(s.cwd, m[1].trim()), time }));
  for (const r of records(path)) {
    const p = isRecord(r.payload) ? r.payload : {};
    const time = ms(r.timestamp);
    if (time) {
      s.startedAt ||= time;
      s.updatedAt = time;
    }
    if (r.type === "session_meta") {
      s.id ||= str(p.id) || str(p.session_id);
      s.cwd ||= str(p.cwd);
    } else if (r.type === "turn_context") {
      s.cwd ||= str(p.cwd);
    } else if (r.type === "event_msg") {
      if (p.type === "user_message") addPrompt(str(p.message), time);
      else if (p.type === "item_completed" && isRecord(p.item) && p.item.type === "UserMessage") addPrompt(textOf(p.item.content), time);
    } else if (r.type === "response_item") {
      const id = str(p.call_id);
      if (p.type === "message" && p.role === "assistant") {
        const said = textOf(p.content).trim();
        if (said) [s.lastReply, s.lastReplyTime] = [said, time];
      } else if (p.type === "function_call" && SHELL_TOOLS.test(str(p.name))) {
        let args;
        try {
          args = JSON.parse(str(p.arguments));
        } catch {
          continue;
        }
        const run2 = { cmd: isRecord(args) ? codexCommand(args) : "", time, output: "" };
        s.commands.push(run2);
        pending.set(id, run2);
        if (/\bapply_patch\b/.test(run2.cmd)) patches.set(id, patchFiles(run2.cmd, time));
      } else if (p.type === "custom_tool_call" && p.name === "apply_patch") {
        patches.set(id, patchFiles(str(p.input), time));
      } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
        const out = typeof p.output === "string" ? p.output : isRecord(p.output) ? str(p.output.content) : textOf(p.output);
        const code2 = out.match(/(?:exited with code|Exit code:?|"exit_code":)\s*(\d+)/)?.[1];
        const run2 = pending.get(id);
        if (run2) {
          run2.output = out.replace(/^[\s\S]*?\nOutput:\n/, "");
          run2.time = time || run2.time;
          if (code2) run2.exit = Number(code2);
        }
        const files = patches.get(id);
        if (files && (code2 ? code2 === "0" : /success|done/i.test(out))) s.edits.push(...files);
      }
    }
  }
  s.id ||= basename(path, ".jsonl");
  return s;
}
function parseGeminiSession(path) {
  const s = { agent: "gemini", id: basename(path, ".jsonl"), path, cwd: geminiRoot(path), startedAt: 0, updatedAt: 0, prompts: [], commands: [], edits: [], lastReply: "", lastReplyTime: 0 };
  const messages = /* @__PURE__ */ new Map();
  for (const r of records(path)) {
    if (typeof r.sessionId === "string") {
      s.id = r.sessionId;
      s.startedAt ||= ms(r.startTime);
    }
    if (typeof r.id === "string" && typeof r.type === "string") messages.set(r.id, r);
  }
  for (const m of messages.values()) {
    const time = ms(m.timestamp);
    s.startedAt ||= time;
    s.updatedAt = Math.max(s.updatedAt, time);
    const text = textOf(m.content).trim();
    if (m.type === "user" && text && !/^<(?:session_context|system-reminder|hook_context)\b/.test(text) && s.prompts.at(-1)?.text !== text) s.prompts.push({ text, time });
    if (m.type !== "gemini") continue;
    if (text) [s.lastReply, s.lastReplyTime] = [text, time];
    for (const c of Array.isArray(m.toolCalls) ? m.toolCalls.filter(isRecord) : []) {
      const args = isRecord(c.args) ? c.args : {};
      const at = ms(c.timestamp) || time;
      if (c.name === "run_shell_command") {
        const res = blocks(c.result).map((b) => isRecord(b.functionResponse) && isRecord(b.functionResponse.response) ? str(b.functionResponse.response.output) || str(b.functionResponse.response.error) : "").join("\n");
        const code2 = res.match(/^Exit Code: (\d+)/m)?.[1];
        const unknown = !/^(?:success|error)$/.test(str(c.status)) || /^(?:Signal|Background PIDs): (?!\(none\))/m.test(res);
        const output = res.replace(/<\/?untrusted_context>\n?/g, "").replace(/^Output: /m, "").replace(/^(?:Exit Code|Process Group PGID): .*\n?/gm, "");
        s.commands.push({ cmd: str(args.command), time: at, output, exit: code2 ? Number(code2) : unknown ? void 0 : c.status === "error" ? 1 : 0 });
      } else if (/^(?:replace|write_file)$/.test(str(c.name)) && c.status === "success" && str(args.file_path)) {
        const p = str(args.file_path);
        s.edits.push({ path: isAbsolute(p) ? p : resolve(s.cwd || ".", p), time: at });
      }
    }
  }
  return s;
}
function geminiRoot(path) {
  try {
    return readFileSync2(join2(path, "../../.project_root"), "utf8").trim();
  } catch {
    return "";
  }
}
var PARSERS = { claude: parseClaudeSession, codex: parseCodexSession, gemini: parseGeminiSession };
var parseSession = (ref) => PARSERS[ref.agent](ref.path);
function sniffAgent(path) {
  const head = firstLine(path);
  return /"type":\s*"session_meta"/.test(head) ? "codex" : /"projectHash"/.test(head) ? "gemini" : "claude";
}
var claudeHome = () => process.env.CLAUDE_CONFIG_DIR || join2(homedir(), ".claude");
var codexHome = () => process.env.CODEX_HOME || join2(homedir(), ".codex");
var geminiHome = () => join2(process.env.GEMINI_CLI_HOME || homedir(), ".gemini");
function firstLine(path) {
  const fd = openSync(path, "r");
  try {
    const chunks = [];
    for (let i = 0; i < 64; i++) {
      const buf = Buffer.alloc(16384);
      const n = readSync(fd, buf, 0, buf.length, null);
      const nl = buf.subarray(0, n).indexOf(10);
      chunks.push(buf.subarray(0, nl >= 0 ? nl : n));
      if (nl >= 0 || n < buf.length) break;
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    closeSync(fd);
  }
}
function jsonlUnder(dir, depth) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join2(dir, e.name);
    if (e.isDirectory()) return depth > 0 ? jsonlUnder(p, depth - 1) : [];
    return e.name.endsWith(".jsonl") ? [p] : [];
  });
}
function findSessions(dirs, only) {
  const out = [];
  if (!only || only === "claude") {
    for (const d of new Set(dirs)) {
      for (const path of jsonlUnder(join2(claudeHome(), "projects", d.replace(/[^A-Za-z0-9]/g, "-")), 0)) {
        out.push({ agent: "claude", id: basename(path, ".jsonl"), path, mtime: statSync2(path).mtimeMs });
      }
    }
  }
  if (!only || only === "gemini") {
    const tmp = join2(geminiHome(), "tmp");
    for (const project of existsSync(tmp) ? readdirSync(tmp) : []) {
      for (const path of jsonlUnder(join2(tmp, project, "chats"), 0)) {
        if (!dirs.includes(geminiRoot(path))) break;
        try {
          const meta = JSON.parse(firstLine(path));
          if (!meta.kind || meta.kind === "main") out.push({ agent: "gemini", id: str(meta.sessionId), path, mtime: statSync2(path).mtimeMs });
        } catch {
        }
      }
    }
  }
  if (!only || only === "codex") {
    const files = jsonlUnder(join2(codexHome(), "sessions"), 3).map((path) => ({ path, mtime: statSync2(path).mtimeMs })).sort((a, b) => b.mtime - a.mtime).slice(0, 300);
    for (const { path, mtime: mtime2 } of files) {
      try {
        const meta = JSON.parse(firstLine(path));
        const p = isRecord(meta.payload) ? meta.payload : {};
        if (dirs.includes(str(p.cwd))) out.push({ agent: "codex", id: str(p.id) || str(p.session_id), path, mtime: mtime2 });
      } catch {
      }
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}
function currentSession(all, env = process.env) {
  const named = [env.CODEX_THREAD_ID, env.CLAUDECODE && env.CLAUDE_CODE_SESSION_ID];
  const mine = all.filter((s) => named.includes(s.id));
  const gemini = env.GEMINI_CLI ? all.find((s) => s.agent === "gemini") : void 0;
  return [...mine, ...gemini ? [gemini] : []].sort((a, b) => b.mtime - a.mtime)[0];
}

// src/agent/brief.ts
var SNAPSHOT_RE = /<!-- handoff-snapshot (\{.*\}) -->/;
var clip = (s, n) => {
  const t = s.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
  return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, "") + " [\u2026]" : t;
};
var oneLine = (s, n) => clip(s.replace(/\s+/g, " "), n);
var quote = (s) => s.split("\n").map((l) => `> ${l}`).join("\n");
var code = (s) => s.includes("`") ? `\`\` ${s} \`\`` : `\`${s}\``;
var count = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
var CLAIMS_PASS = /\b(?:tests?|test suite|checks?|build|lint|types?|typecheck|CI|everything|all)\b[^.\n]{0,40}\b(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?|works?|clean)\b/i;
var NEGATED = /\b(?:not|n't|no longer|never|fail\w*|except|but)\b/i;
function userRules(prompts, max = 6) {
  const out = [];
  for (const p of prompts) {
    for (const raw of p.text.replace(/```[\s\S]*?```/g, "").split(/\n+|(?<=[.!?])\s+/)) {
      const s = raw.trim();
      if (s.length < 12 || s.length > 220 || s.endsWith("?")) continue;
      if (/\b(?:do not|don'?t|never|always|must not|you must|must (?:stay|remain|keep|still)|only use|make sure|without (?:changing|touching|breaking)|avoid|keep (?:the|it|all))\b/i.test(s) && !/\bi (?:don'?t|do not)\b/i.test(s) && !out.includes(s)) out.push(s);
    }
  }
  return out.slice(-max);
}
function checkLine(c, changedAfter) {
  const stale = /passed$/.test(c.verdict) && changedAfter.length > 0;
  const word = stale ? `${c.verdict.toUpperCase()}, THEN FILES CHANGED` : c.verdict.toUpperCase();
  const why = stale ? `${count(changedAfter.length, "file")} changed since: ${changedAfter.slice(0, 4).join(", ")}${changedAfter.length > 4 ? ", \u2026" : ""}` : c.why;
  const ev = c.evidence.length ? `
  ${c.evidence.map(code).join(" \xB7 ")}` : "";
  return `- **${word}** ${c.kind}: ${code(oneLine(c.cmd, 110))}${why ? ` (${why})` : ""}${ev}`;
}
function buildBrief(s, opts) {
  const now = opts.now ?? /* @__PURE__ */ new Date();
  const repo = repoState(opts.cwd, s.startedAt);
  const redactor = new Redactor(opts.redact !== false);
  const warnings = [];
  const edited = new Map(s.edits.map((e) => [rel(repo.root, e.path), e.time]));
  const dirty = new Map(repo.dirty.map((d) => [d.path, d.status]));
  const inRepo = [.../* @__PURE__ */ new Set([...dirty.keys(), ...edited.keys(), ...repo.committedFiles])].filter((p) => !/^(?:\/|[A-Za-z]:)/.test(p));
  const changedAfter = (t) => inRepo.filter((p) => mtime(join3(repo.root, p)) > t + 1e3);
  const checks = findChecks(s.commands).slice(0, 6);
  const lastPrompt = s.prompts.at(-1);
  const failures = s.commands.filter((c) => c.exit !== void 0 && c.exit !== 0);
  const unrepeated = failures.filter((f) => !s.commands.some((c) => c.time > f.time && c.exit === 0 && c.cmd === f.cmd) && f.time >= (lastPrompt?.time ?? 0));
  const claim = s.lastReply.replace(/```[\s\S]*?```/g, "").split(/\n+|(?<=[.!?])\s+/).find((x) => CLAIMS_PASS.test(x) && !NEGATED.test(x));
  if (claim) {
    const wrong = checks.find((c) => c.verdict === "failed") ?? checks.find((c) => !/passed$/.test(c.verdict) || changedAfter(c.time).length > 0);
    if (wrong) warnings.push(`The last reply says "${oneLine(claim, 140)}", but the last run of ${code(oneLine(wrong.cmd, 80))} ${wrong.verdict === "failed" ? `**failed** (${wrong.why})` : /passed$/.test(wrong.verdict) ? "was before the latest file changes" : `does not prove it (${wrong.why})`}. Run it again before relying on this.`);
    else if (!checks.length) warnings.push(`The last reply says "${oneLine(claim, 140)}", but the log shows no test, type check, lint or build.`);
  }
  const after = s.commands.filter((c) => c.time > s.lastReplyTime).length;
  if (s.lastReply && after) warnings.push(`The session stopped in the middle of work: ${count(after, "command")} ran after its last message, so that message is behind.`);
  if (repo.dirty.length) warnings.push(`${count(repo.dirty.length, "file")} not committed. This work exists only in this folder.`);
  if (repo.ahead) warnings.push(`${count(repo.ahead, "commit")} not pushed to ${repo.upstream}.`);
  else if (repo.isGit && repo.commits.length && !repo.upstream) warnings.push(`Branch ${code(repo.branch || repo.head.slice(0, 7))} has no upstream, so its commits are only on this machine.`);
  const gone = [...edited.keys()].filter((p) => fileHash(abs(repo.root, p)) === null);
  if (gone.length) warnings.push(`Edited in the session but no longer on disk: ${gone.slice(0, 6).map(code).join(", ")}${gone.length > 6 ? ", \u2026" : ""}.`);
  const title = oneLine(redactor.apply(s.title || s.prompts[0]?.text || "Untitled session"), 70);
  const L = [];
  L.push(`# Handoff: ${title}`, "");
  L.push(
    `> **You are picking up work another agent started.** Everything above "In the previous agent's words" was read from its session log and`,
    "> from git by a script. The words below that line were not checked. Before you change anything, run the check command at the end,",
    "> tell the user in 2 or 3 sentences where things stand, and confirm the next step.",
    ""
  );
  L.push(`From **${AGENT_LABEL[s.agent]}** \xB7 ${now.toISOString().slice(0, 16).replace("T", " ")} UTC \xB7 ${count(s.prompts.length, "user message")}, ${count(s.commands.length, "command")}, ${count(s.edits.length, "file edit")}`, "");
  if (warnings.length) L.push("## Watch out", "", ...warnings.map((w) => `- ${w}`), "");
  L.push("## What the user asked", "");
  if (s.earlier) {
    const intent = s.earlier.match(/Primary Request and Intent:?\**\s*([\s\S]{40,1600}?)(?:\n\s*\d+\.\s|\n#|$)/)?.[1];
    L.push("The log starts after an earlier part was compacted." + (intent ? " Its summary of the request (written by the agent):" : ` The agent's summary of it is at the top of the log.`), "");
    if (intent) L.push(quote(clip(intent, 700)), "");
  }
  const P = s.prompts;
  if (P.length) {
    if (P.length > 1) L.push("**First message**", "", quote(clip(P[0].text, 700)), "");
    const mid = P.slice(1, -1);
    if (mid.length) {
      const shown = mid.slice(-6);
      L.push(`**In between**${mid.length > shown.length ? ` (last ${shown.length} of ${mid.length})` : ""}`, "", ...shown.map((p) => `- ${oneLine(p.text, 180)}`), "");
    }
    L.push("**Latest message** (this is what was being worked on)", "", quote(clip(P[P.length - 1].text, 900)), "");
  } else L.push("No message from a person was found in the log.", "");
  const rules = userRules(P);
  if (rules.length) L.push("**Limits the user set** (matched by wording, so check the messages above)", "", ...rules.map((r) => `- ${oneLine(r, 220)}`), "");
  L.push("## State of the work", "");
  if (repo.isGit) L.push(`Branch ${code(repo.branch || "detached HEAD")} at ${code(repo.head.slice(0, 7) || "no commits")} ${oneLine(repo.subject, 80)}`, "");
  else L.push("Not a git repository, so only edits made with the agent's file tools are listed.", "");
  if (repo.commits.length) L.push(`**Committed since the session started** (${repo.commits.length})`, "", ...repo.commits.slice(0, 8).map((c) => `- ${code(c.hash)} ${oneLine(c.subject, 100)}`), ...repo.commits.length > 8 ? [`- and ${repo.commits.length - 8} more`] : [], "");
  if (dirty.size) L.push(`**Not committed** (${dirty.size})`, "", ...[...dirty].slice(0, 15).map(([p, st]) => `- ${code(st)} ${code(p)}`), ...dirty.size > 15 ? [`- and ${dirty.size - 15} more, see \`git status\``] : [], "");
  if (!repo.isGit && edited.size) L.push("**Edited**", "", ...[...edited.keys()].slice(0, 20).map((p) => `- ${code(p)}`), "");
  L.push("## Checks: how each last ended", "");
  L.push(...checks.length ? checks.map((c) => checkLine(c, changedAfter(c.time))) : ["No test, type check, lint or build was run in this session."], "");
  if (unrepeated.length) {
    const other = unrepeated.filter((f) => !checks.some((c) => f.cmd.includes(c.cmd))).slice(-4);
    if (other.length) L.push("**Other commands that failed since the latest message, with no identical successful rerun**", "", ...other.map((f) => {
      const err = f.output.split("\n").map((l) => l.trim()).filter((l) => l && !/^(?:Error: )?Exit code/.test(l)).at(-1);
      return `- ${code(oneLine(f.cmd, 100))} (exit ${f.exit})${err ? `: ${oneLine(err, 120)}` : ""}`;
    }), "");
  }
  L.push("## In the previous agent's words (not checked)", "");
  if (opts.notes?.trim()) L.push(clip(opts.notes, 2500), "");
  if (s.lastReply && !opts.notes?.trim()) L.push("**Its last reply**", "", quote(clip(s.lastReply, 1400)), "");
  if (!s.lastReply && !opts.notes?.trim()) L.push("Nothing.", "");
  L.push("## Before you start", "");
  L.push("1. Check for drift since this was written: `node <handoff skill>/scripts/handoff.mjs check` (no skill installed? run `git status` and `git log -1`).");
  L.push(`2. Need more detail? The full log is ${code(s.path)}. Search it; don't read it whole.`);
  L.push("3. Rerun any check above that is not PASSED before building on it.", "");
  const paths = [.../* @__PURE__ */ new Set([...dirty.keys(), ...edited.keys(), ...repo.committedFiles])].filter((p) => !/^(?:\/|[A-Za-z]:)/.test(p)).slice(0, 200);
  const snap = { v: 1, at: now.toISOString(), agent: s.agent, session: s.id, branch: repo.branch, head: repo.head, files: Object.fromEntries(paths.map((p) => [p, fileHash(join3(repo.root, p))])) };
  const markdown = redactor.apply(L.join("\n")) + `
<!-- handoff-snapshot ${JSON.stringify(snap).replace(/--/g, "-\\u002d")} -->
`;
  return { markdown, title, warnings: warnings.map((w) => redactor.apply(w)) };
}

// src/agent/drift.ts
import { join as join4 } from "node:path";
function readSnapshot(markdown) {
  const m = markdown.match(SNAPSHOT_RE);
  if (!m) throw new Error("This file has no handoff snapshot, so there is nothing to compare. Was it written by this skill?");
  return JSON.parse(m[1]);
}
function drift(snap, cwd) {
  const repo = repoState(cwd, 0);
  const lines = [];
  if (snap.head && repo.head !== snap.head) {
    const known = git(repo.root, "cat-file", "-t", snap.head) === "commit";
    const after = known ? git(repo.root, "log", "--format=%h %s", `${snap.head}..HEAD`).split("\n").filter(Boolean) : [];
    if (!known) lines.push(`Commit ${snap.head.slice(0, 7)} from the handoff is not in this clone. Fetch or pull first; the work may never have been pushed.`);
    else if (after.length) lines.push(`${after.length} newer commit(s) since the handoff: ${after.slice(0, 5).join(" \xB7 ")}${after.length > 5 ? " \xB7 \u2026" : ""}`);
    else lines.push(`HEAD moved from ${snap.head.slice(0, 7)} to ${repo.head.slice(0, 7) || "nothing"}, which does not contain the handoff's commit.`);
  }
  if (snap.branch && repo.branch !== snap.branch) lines.push(`You are on ${repo.branch || "a detached HEAD"}; the handoff was written on ${snap.branch}.`);
  const changed = [];
  const missing = [];
  const back = [];
  for (const [path, hash] of Object.entries(snap.files)) {
    const now = fileHash(join4(repo.root, path));
    if (now === hash) continue;
    (now === null ? missing : hash === null ? back : changed).push(path);
  }
  const list = (a) => a.slice(0, 8).join(", ") + (a.length > 8 ? `, and ${a.length - 8} more` : "");
  if (missing.length) lines.push(`Missing here: ${list(missing)}`);
  if (changed.length) lines.push(`Changed since the handoff: ${list(changed)}`);
  if (back.length) lines.push(`Deleted at handoff, present now: ${list(back)}`);
  return { ok: lines.length === 0, lines };
}

// src/agent/cli.ts
var HELP = `handoff: pass coding work between agents, from the real session log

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
function parseArgs(argv) {
  const a = { cmd: argv[0] ?? "help", stdout: false, redact: true };
  for (let i = 1; i < argv.length; i++) {
    const v = argv[i];
    if (v === "--from") {
      const f = argv[++i];
      if (!isAgent(f)) throw new Error("--from takes claude, codex or gemini");
      a.from = f;
    } else if (v === "--session") a.session = argv[++i];
    else if (v === "--stdout") a.stdout = true;
    else if (v === "--no-redact") a.redact = false;
    else if (v.startsWith("-")) throw new Error(`Unknown option ${v}`);
    else a.file = v;
  }
  return a;
}
function projectDirs(cwd) {
  const root = git(cwd, "rev-parse", "--show-toplevel");
  return [...new Set([cwd, realpathSync(cwd), root].filter(Boolean))];
}
var ago = (t) => {
  const m = Math.max(0, Math.round((Date.now() - t) / 6e4));
  return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
function pick(a, cwd, mode) {
  if (a.session && existsSync2(a.session)) {
    const path = resolve2(a.session);
    const agent = a.from ?? sniffAgent(path);
    return { agent, id: "", path, mtime: statSync3(path).mtimeMs };
  }
  const all = findSessions(projectDirs(cwd), a.from);
  if (a.session) {
    const hit = all.find((s) => s.id.startsWith(a.session));
    if (!hit) throw new Error(`No session starting with ${a.session} for this project. Try: handoff.mjs list`);
    return hit;
  }
  const me = currentSession(all);
  if (mode === "write") {
    const mine = me && all.find((s) => s.id === me.id);
    if (mine) return mine;
  }
  const rest = mode === "pickup" ? all.filter((s) => s.id !== me?.id) : all;
  if (!rest.length) throw new Error(`No ${a.from ? AGENT_LABEL[a.from] : "Claude Code, Codex or Gemini CLI"} session found for ${cwd}${mode === "pickup" && all.length ? " other than this one" : ""}. Run this in the project folder, or pass --session <file.jsonl>.`);
  return rest[0];
}
function briefs(root) {
  const dir = join5(root, ".handoff");
  if (!existsSync2(dir)) return [];
  return readdirSync2(dir).filter((f) => f.endsWith(".md")).map((f) => ({ path: join5(dir, f), mtime: statSync3(join5(dir, f)).mtimeMs })).sort((x, y) => y.mtime - x.mtime);
}
function save(root, title, markdown) {
  const dir = join5(root, ".handoff");
  mkdirSync(dir, { recursive: true });
  if (!existsSync2(join5(dir, ".gitignore"))) writeFileSync(join5(dir, ".gitignore"), "*\n");
  const stamp = (/* @__PURE__ */ new Date()).toISOString().slice(0, 19).replace("T", "-").replace(/:/g, "");
  const path = join5(dir, `${stamp}-${slugify(title, 40) || "session"}.md`);
  writeFileSync(path, markdown);
  return path;
}
var readNotes = () => {
  if (process.stdin.isTTY) return "";
  try {
    const st = fstatSync(0);
    return st.isFIFO() || st.isFile() ? readFileSync3(0, "utf8") : "";
  } catch {
    return "";
  }
};
function run(argv) {
  const a = parseArgs(argv);
  const cwd = process.cwd();
  const root = git(cwd, "rev-parse", "--show-toplevel") || cwd;
  if (a.cmd === "write" || a.cmd === "pickup") {
    if (a.cmd === "pickup" && !a.session) {
      const newest = briefs(root)[0];
      const found = findSessions(projectDirs(cwd), a.from);
      const refs = found.filter((s2) => s2.id !== currentSession(found)?.id);
      if (newest) {
        const text = readFileSync3(newest.path, "utf8");
        const snap = readSnapshot(text);
        const src = refs.find((r) => r.id === snap.session);
        if ((!a.from || a.from === snap.agent) && !(refs[0] && refs[0].mtime > newest.mtime + 12e4)) {
          const d = drift(snap, cwd);
          console.log(text.replace(/<!-- handoff-snapshot .* -->\n?/, ""));
          console.log(`---
Saved brief: ${newest.path} (${ago(newest.mtime)}${src ? "" : ", its session log is not on this machine"})`);
          console.log(d.ok ? "Check: nothing has changed since it was written." : `Check: things changed since it was written.
${d.lines.map((l) => `- ${l}`).join("\n")}`);
          return 0;
        }
      }
    }
    const ref = pick(a, cwd, a.cmd);
    const s = parseSession(ref);
    if (ref.id && ref.id === currentSession([ref])?.id) while (s.commands.length && s.commands.at(-1).exit === void 0) s.commands.pop();
    if (!s.prompts.length && !s.commands.length && !s.lastReply) throw new Error(`${ref.path} has no conversation in it.`);
    if (a.cmd === "write") s.lastReplyTime = Infinity;
    const b = buildBrief(s, { cwd, notes: a.cmd === "write" ? readNotes() : "", redact: a.redact });
    if (a.stdout) {
      console.log(b.markdown);
      return 0;
    }
    const path = save(root, b.title, b.markdown);
    if (a.cmd === "pickup") {
      console.log(b.markdown.replace(/<!-- handoff-snapshot .* -->\n?/, ""));
      console.log(`---
Built from the ${AGENT_LABEL[s.agent]} log (last active ${ago(s.updatedAt)}); that agent left no brief for it. Saved to ${path}`);
    } else {
      console.log(`Saved ${path} (${Math.round(b.markdown.length / 100) / 10} KB, from ${AGENT_LABEL[s.agent]} session ${s.id.slice(0, 8)})`);
      if (b.warnings.length) console.log(`
The script found:
${b.warnings.map((w) => `- ${w}`).join("\n")}`);
      console.log(`
In the next agent, open this folder and say: "pick up the handoff" (with the skill), or "read ${path} and continue".`);
    }
    return 0;
  }
  if (a.cmd === "check") {
    const file = a.file ?? briefs(root)[0]?.path;
    if (!file) throw new Error("No brief in .handoff/. Pass a file, or run: handoff.mjs pickup");
    const snap = readSnapshot(readFileSync3(file, "utf8"));
    const d = drift(snap, cwd);
    console.log(`${file}
Written ${ago(Date.parse(snap.at))} from ${AGENT_LABEL[snap.agent] ?? snap.agent}.`);
    console.log(d.ok ? `Nothing has changed since: same commit, and all ${Object.keys(snap.files).length} files match.` : `Changed since:
${d.lines.map((l) => `- ${l}`).join("\n")}`);
    return d.ok ? 0 : 1;
  }
  if (a.cmd === "list") {
    const refs = findSessions(projectDirs(cwd), a.from).slice(0, 12);
    const me = currentSession(refs)?.id;
    console.log(refs.length ? "Sessions" : "No Claude Code, Codex or Gemini CLI sessions found for this folder.");
    for (const r of refs) console.log(`  ${AGENT_LABEL[r.agent].padEnd(11)} ${r.id.slice(0, 13).padEnd(14)} ${ago(r.mtime)}${r.id === me ? "  (this one)" : ""}`);
    const bs = briefs(root);
    if (bs.length) console.log(`Briefs
${bs.slice(0, 8).map((b) => `  ${b.path}  ${ago(b.mtime)}`).join("\n")}`);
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
