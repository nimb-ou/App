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
- A real Codex model has not been tried with it. Cursor and Gemini CLI logs are not read.
- The test task was tiny. It has not been tried by anyone but us.
