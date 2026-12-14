// Opens alert pages in a real (headless) browser, because NPWS builds its alerts with JavaScript.
import { chromium } from 'playwright';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 NSWWalksRefresh/0.1 (+https://github.com/rjsbennett-pixel/nsw-walks)';
const MAX_CHARS = 12000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function trimToAlerts(text) {
  const clean = text.replace(/\n{3,}/g, '\n\n').trim();
  const m = clean.search(/current alerts/i);
  const start = m > 300 ? Math.max(0, m - 400) : 0;
  return clean.slice(start, start + MAX_CHARS);
}

function looksBlocked(text) {
  return /access denied|just a moment|verify you are human|enable javascript and cookies/i.test(text.slice(0, 800));
}

const ALERTS_MARKER = /current alerts|no current alerts|last reviewed|applies from/i;

// The alert list is built after the page loads, and the heading appears before the list does.
// So wait until the page text has stopped changing, not just until the heading is there.
async function waitForStableText(page, { quietMs = 1500, maxMs = 15000 } = {}) {
  const read = () => page.evaluate(() => (document.querySelector('main') || document.body).innerText.length);
  const start = Date.now();
  let last = await read();
  let lastChange = Date.now();
  while (Date.now() - start < maxMs) {
    await sleep(400);
    const now = await read();
    if (now !== last) { last = now; lastChange = Date.now(); }
    else if (Date.now() - lastChange >= quietMs && now > 0) return;
  }
}

async function fetchOne(context, url, log) {
  let last = { ok: false, error: 'not attempted' };
  for (let attempt = 1; attempt <= 2; attempt++) {
    const page = await context.newPage();
    try {
      const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const httpStatus = resp?.status() ?? 0;
      if (httpStatus >= 400) {
        await page.close();
        last = { ok: false, error: `HTTP ${httpStatus}`, httpStatus };
        // A missing page will not appear on a second try, a busy server might.
        if (httpStatus === 404 || httpStatus === 410) return last;
        log(`  attempt ${attempt} failed for ${url}: ${last.error}`);
        await sleep(3000);
        continue;
      }
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await waitForStableText(page);
      const text = await page.evaluate(() => (document.querySelector('main') || document.body).innerText);
      const finalUrl = page.url();
      await page.close();

      if (looksBlocked(text)) { last = { ok: false, error: 'Blocked by the site', httpStatus }; }
      else if (!ALERTS_MARKER.test(text)) { last = { ok: false, error: 'Alerts section not found on the page', httpStatus }; }
      else return { ok: true, text: trimToAlerts(text), finalUrl, httpStatus };
    } catch (e) {
      last = { ok: false, error: String(e.message ?? e).split('\n')[0] };
      await page.close().catch(() => {});
    }
    log(`  attempt ${attempt} failed for ${url}: ${last.error}`);
    await sleep(3000);
  }
  return last;
}

export async function fetchAll(urls, { delayMs = 1500, log = console.log } = {}) {
  // CHROMIUM_PATH is only for testing on a machine that already has a browser.
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const context = await browser.newContext({
    userAgent: UA, locale: 'en-AU', timezoneId: 'Australia/Sydney', viewport: { width: 1280, height: 900 },
  });
  const out = new Map();
  try {
    for (const url of urls) {
      out.set(url, await fetchOne(context, url, log));
      await sleep(delayMs);
    }
  } finally {
    await browser.close();
  }
  return out;
}
