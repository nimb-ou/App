// Daily check that the bookmark still works on the real ChatGPT and Gemini pages. Unit tests run on saved pages, so they
// stayed green for weeks after both sites changed (docs/journal/11). This one opens the real sites.
//   node scripts/canary.mjs [chatgpt|gemini]
// Exit 0: works. Exit 1: broken, fix it. Exit 78: the site showed a bot check or no chat box, so nothing was learned.
import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bookmarkletSource } from '../src/relay/ingest.ts';
import { startRelay } from '../src/relay/server.ts';
import { RelayStore } from '../src/relay/store.ts';

const { chromium } = createRequire(import.meta.url)(execSync('npm root -g').toString().trim() + '/playwright');
const SHARE = 'https://chatgpt.com/share/6acbc222-2500-83ee-b38c-dcfe2b46e388'; // the project's own public example
const PROMPT = 'Name two uses of a relay baton. One line each.';
class Skip extends Error {}

const SITES = {
  async chatgpt(page) {
    const r = await page.goto(SHARE, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(6000);
    const text = await page.evaluate(() => document.body.innerText);
    if (r.status() === 403 || /just a moment|verify you are human/i.test((await page.title()) + text.slice(0, 300))) throw new Skip(`bot check (HTTP ${r.status()})`);
    if (r.status() === 404) throw new Error('the example share link is gone; use another one');
    return { users: 8, assistants: 8, contains: 'Model and plan full research paper' };
  },
  async gemini(page) {
    await page.goto('https://gemini.google.com/app', { waitUntil: 'domcontentloaded', timeout: 45000 });
    const box = page.locator('rich-textarea .ql-editor, div[contenteditable="true"]').first();
    await box.click({ timeout: 20000 }).catch(() => { throw new Skip('no chat box for signed-out visitors'); });
    await page.keyboard.type(PROMPT);
    await page.keyboard.press('Enter');
    const before = await page.evaluate(() => document.body.innerText.length);
    await page.waitForTimeout(15000);
    if ((await page.evaluate(() => document.body.innerText.length)) < before + 40) throw new Skip('Gemini did not answer');
    return { users: 1, assistants: 1, contains: PROMPT };
  },
};

async function check(browser, relay, name) {
  const ctx = await browser.newContext({ locale: 'en-US', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36' });
  try {
    const page = await ctx.newPage();
    const want = await SITES[name](page);
    const before = relay.uploads();
    await page.evaluate(decodeURIComponent(bookmarkletSource(relay.url).slice('javascript:'.length)));
    await page.waitForTimeout(2000);
    const popup = ctx.waitForEvent('page', { timeout: 15000 });
    await page.keyboard.press('4'); // "Just give me a link"
    const tab = await popup;
    await tab.waitForURL(/\/h\/BTN-/, { timeout: 20000 }).catch(() => { throw new Error('the bookmark never produced a handoff'); });
    await page.waitForTimeout(3000); // long enough for a duplicate upload to show up
    const code = tab.url().match(/BTN-[0-9A-Z-]{14}/)[0];
    const { bundle } = await (await fetch(`${relay.url}/api/handoffs/${code}`)).json();
    const msgs = bundle.events.filter((e) => e.kind === 'message');
    const users = msgs.filter((m) => m.role === 'user');
    const problems = [];
    if (users.length !== want.users) problems.push(`expected ${want.users} user message(s), captured ${users.length}`);
    if (msgs.length - users.length < want.assistants) problems.push(`expected ${want.assistants} replies, captured ${msgs.length - users.length}`);
    if (!users.some((m) => m.text.includes(want.contains))) problems.push('the first prompt is missing or garbled');
    if (relay.uploads() - before !== 1) problems.push(`one click stored ${relay.uploads() - before} handoffs`);
    if (problems.length) throw new Error(problems.join('; '));
    return `works: ${users.length} prompt(s), ${msgs.length - users.length} replies`;
  } finally {
    await ctx.close();
  }
}

const dir = mkdtempSync(join(tmpdir(), 'baton-canary-'));
let uploads = 0;
const server = await startRelay({ port: 0, host: '127.0.0.1', store: new RelayStore({ dir }), log: (m) => { if (/^ingest/.test(m)) uploads++; } });
const relay = { url: server.url, uploads: () => uploads };
const browser = await chromium.launch({ ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }), args: ['--no-sandbox', '--disable-features=LocalNetworkAccessChecks'] });
let exit = 0;
for (const name of process.argv[2] ? [process.argv[2]] : Object.keys(SITES)) {
  try {
    console.log(`${name}: ${await check(browser, relay, name)}`);
  } catch (err) {
    const skip = err instanceof Skip;
    if (!skip) exit = 1;
    else if (!exit) exit = 78;
    console.log(`${process.env.GITHUB_ACTIONS ? (skip ? '::warning::' : '::error::') : ''}${name}: ${skip ? 'could not check' : 'BROKEN'}: ${err.message.split('\n')[0]}`);
  }
}
await browser.close();
await server.close();
rmSync(dir, { recursive: true, force: true });
process.exit(exit);
