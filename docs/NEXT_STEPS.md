# Next steps for the owner

Everything here needs your own sign-in. Do them in this order; each one stands alone.

## 1. Put the website live (about 3 minutes) – do this first

The live site still runs the October version, which fails on ChatGPT shared chats and drops prompts on Gemini.

1. On your Mac, open Claude Code in any folder and paste:
   > Clone https://github.com/nimb-ou/App into a new folder, run npm ci, then npx wrangler login, then npx wrangler deploy. Tell me if anything fails.
2. A browser window opens. Sign in to Cloudflare and click **Allow**. If it asks for an account, pick the one with **baton-relay**.
3. Open <https://baton-relay.nimitjain-248.workers.dev/healthz>. It should say `"version":"0.5.0"`.
4. On the home page, drag the **Baton** button to your bookmarks bar again. The old bookmark keeps the old bug.

## 2. Try the handoff skill on real work (a few days)

1. In a project you're working on, run `npx skills add nimb-ou/App --skill handoff`.
2. Work in Codex, Gemini CLI or Claude Code as usual. When you stop or hit a limit, open another one in the same folder.
3. Say "pick up what Codex was doing", or start with `/handoff` in Claude Code.
4. Write down anything it got wrong or left out. That is the most useful feedback the project can get now.

## 3. Test the bookmark on signed-in chats (2 minutes, after step 1)

Click **Baton** on one of your own ChatGPT chats and one of your Claude chats. These have never been tested.
If a message appears instead of a handoff, keep the exact text.

## 4. Make `main` the default branch (1 minute)

GitHub → nimb-ou/App → **Settings** → **General** → **Default branch** → switch to `main`.

## 5. Publish the extension (optional, $5 and about 15 minutes)

Follow [`docs/store/CHROME_WEB_STORE.md`](store/CHROME_WEB_STORE.md). The text, screenshots and answers are ready to paste. Do step 3 first.

## What runs by itself

- **Real sites** (GitHub → Actions) checks ChatGPT and Gemini every morning. If it turns red, one of them changed its page.
- **CI** tests every change.
