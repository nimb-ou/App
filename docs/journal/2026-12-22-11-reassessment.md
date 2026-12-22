# Journal 11: reassessment after ten weeks

The owner came back after ten weeks and asked for a full review before choosing a direction. (Their message quoted a private
business email, so it is not reproduced in this public repo.)

## The live product had stopped working

Checked on 2026-12-22 with the live bookmark in Chromium on the real sites:

| Site | What happened | Cause | Fix |
|---|---|---|---|
| ChatGPT share page | No handoff at all | OpenAI rebuilt the page. The React Router stream our parser read is gone; messages now sit in a `__WEB_MOBILE_DATA__` JSON block | New parser, old format still supported; fixture from the real page |
| Gemini | The user's prompt was missing | Gemini now marks the visible prompt `aria-hidden` (a screen-reader copy carries the label), and our cleanup removed anything with that attribute | Keep `.query-text-line` |
| ChatGPT (any page) | One click stored two handoffs, the second one invisible to the user | ChatGPT sends a **report-only** `form-action 'self'` policy. The bookmark took the notice for a block and sent the chat again | Ignore report-only notices |

After the fixes, the same runs against a local server: ChatGPT 8 prompts and 8 replies, Gemini 1 and 1, one handoff per click.

**Lost for good from share links:** tool calls, code and outputs are no longer in the page, so files cannot be rebuilt from a
ChatGPT share link. The October result (13 files) cannot be repeated today. The site copy now dates that measurement. Signed-in
captures and data exports are separate paths; the signed-in one is still unverified.

**Lesson:** tests passed the whole time because they ran on saved pages. Nothing watched the real sites.

## State

- Not deployed: this needs a Cloudflare token, and the relay's local state file is gone. The deploy script would mint a new MCP
  secret unless the old one is restored first, which would break any connector already set up.
- 0 stars, 0 forks, 0 issues. Extension never submitted to the Chrome Web Store. Default branch is still the work branch.

## Market, December 2026

- **Consumer chat transfer is crowded and small:** ThreadPort 1K users at 2.0 stars, ChatPassport 66 users; most are free or a few euros.
  Gemini imports ChatGPT history itself.
- **Coding-agent handoff has the demand:** skills.sh shows 1.3M installs for one free handoff skill, and `cli-continues` has 1.6k stars
  but no commit since May. Codex reportedly imports Claude Code sessions with `/import` (third-party source).
- **Paid skills:** no source publishes sales figures.

`baton session` on this project's own Claude Code log (9 MB) worked: 256 tool calls, latest instruction correct. Two rough edges:
the title came from the compaction notice, and `HANDOFF.md` was 57 KB, too long for a brief.
