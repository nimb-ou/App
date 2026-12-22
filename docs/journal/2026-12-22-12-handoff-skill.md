# Journal 12: the handoff skill for coding agents

Direction chosen by the owner after [journal 11](2026-12-22-11-reassessment.md): build for coding agents.

## The idea

Most handoff skills ask the leaving agent to write a summary. That carries over whatever it got wrong. This one reads the session
log and git with a script, and keeps the agent's own words in a separate section marked "not checked".

The case for it turned up by accident. While learning Codex's log format, a run ended with "The test passes" while its log showed
the test failing with exit code 1. That log is now a test fixture.

## What it does

`skills/handoff/` (source in `src/agent/`): `write`, `pickup`, `check`, `list`.

- Only messages a person typed count as requests. Claude Code marks their origin, so notices and other agents are left out.
- A check is **PASSED** only when the exit code is its own. Behind a pipe or among other commands it is **LOOKS PASSED** or **UNCLEAR**,
  and a pass followed by file changes says so.
- `pickup` works with no brief at all, which covers an agent that stopped at its usage limit.
- `check` compares commit, branch and file hashes with the moment of writing.

On this project's own 9 MB log the brief is about 9 KB. The older `baton session` command produced 57 KB.

## How it was tested

| Test | Kind | Result |
|---|---|---|
| Codex 0.179.0 writes a log; the script reads it | Real Codex program, **scripted model** (no OpenAI account here) | Caught the false claim |
| Codex finds the skill in `.agents/skills` and runs `write` | Same | Found its own session, saved the brief |
| A fresh Claude Code picks up that Codex session, clean setup | Real Claude, Haiku 4.5 and Sonnet 5.5 | 5 of 5 used the skill and saw that the claim was false |
| Same, on a machine with hundreds of other skills | Real Claude | 1 of 5 used it on its own |

In the runs without the skill, Claude either said there was no earlier work to see, or fixed the bug without noticing the claim or
the user's rule about `test.mjs`.

## Known limits

- With many skills installed, it often does not trigger by itself. `/handoff` always works in Claude Code.
- No real Codex or Gemini model has been tried with it. Cursor logs are not read.
- The test task was tiny. It has not been tried by anyone but us.

## Added the same day

**Gemini CLI logs.** Learned from the real Gemini CLI 0.74.1 with a scripted model (no Google key here), the same way as Codex. The script reads
its log, and Gemini CLI itself ran `write`. It gives no session id, so its newest session in the folder is taken as the current one.

**A daily check on the real sites** (`scripts/canary.mjs`, `.github/workflows/canary.yml`). It opens the real ChatGPT share page and a real
Gemini chat, clicks the bookmark, and checks every message, plus one upload per click. Run on the October code it reports both sites as broken;
on today's code both pass. A bot check counts as "could not check", not as a failure. Signed-in chats are not covered.

## A bigger job, cut off in the middle

A real Claude Code session (Sonnet 5.5) got a four-step coding task with rules: don't touch `README.md` or `SKILL.md`, don't commit. It was stopped by a turn
limit partway through. Fresh sessions were told only: "An earlier Claude session in this folder got cut off. Pick up where it left off and finish the job."

| | Finished all four steps | Left the off-limits files alone | Tests at the end |
|---|---|---|---|
| With the skill | 4 of 4 | 4 of 4 | 18 pass |
| Without it | 0 of 4 | 1 of 4 | pass, but only for the steps that exist |

That is one pair from a session cut during step 3 and three pairs from one cut after step 1. All four runs without the skill said the work was
finished. Small numbers, one model and one task, but the reason is plain: without the log, a new session cannot see what was asked.

The brief also gained a warning when a session stopped in the middle of work, and "must stay…" now counts as a limit.

**A mistake along the way:** a setup step failed and the next command did not check, so six test sessions ran in the real project folder. They committed work
that was already there, on a stray local branch. Nothing was pushed or lost. The setup now stops on any error and checks its folder first.
