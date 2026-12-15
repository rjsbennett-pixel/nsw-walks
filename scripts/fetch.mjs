// Opens alert pages in a real (headless) browser, because NPWS builds its alerts with JavaScript
// and draws them inside web components (shadow DOM), which plain innerText cannot see.
import { chromium } from 'playwright';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 NSWWalksRefresh/0.1 (+https://github.com/rjsbennett-pixel/nsw-walks)';
const MAX_CHARS = 14000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs inside the page. Collects the visible text, including text inside shadow roots.
function deepText() {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'PATH']);
  const BLOCK = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'NAV', 'MAIN', 'ASIDE', 'TR', 'BR', 'BUTTON', 'LABEL', 'DETAILS', 'SUMMARY']);
  const out = [];
  function walk(node) {
    if (node.nodeType === 3) {
      const t = node.textContent.replace(/\s+/g, ' ').trim();
      if (t) out.push(t);
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    if (node.nodeType === 1) {
      if (SKIP.has(node.tagName.toUpperCase())) return;
      const cs = getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
    }
    const block = node.nodeType === 1 && BLOCK.has(node.tagName);
    if (block) out.push('\n');
    if (node.shadowRoot) walk(node.shadowRoot);
    for (const c of node.childNodes) walk(c);
    if (block) out.push('\n');
  }
  walk(document.body);
  return out.join(' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
}

// A page with alerts has a results list; a page with none says so in one of a few ways.
const RESULTS_MARKER = /search results|matching locations|no current (or future )?alerts|no alerts|applies from|when:/i;

function trimToAlerts(text) {
  const m = text.search(/search results/i);
  const start = m > 0 ? Math.max(0, m - 700) : 0; // keep the walk's own title and status line above the list
  return text.slice(start, start + MAX_CHARS);
}

function looksBlocked(text) {
  return /access denied|just a moment|verify you are human|enable javascript and cookies|request blocked/i.test(text.slice(0, 1000));
}

// The alert list is built after the page loads, so wait until the page text has stopped changing.
async function waitForStableText(page, { quietMs = 2500, maxMs = 25000 } = {}) {
  const read = () => page.evaluate(deepText).then((t) => t.length);
  const start = Date.now();
  let last = await read();
  let lastChange = Date.now();
  while (Date.now() - start < maxMs) {
    await sleep(500);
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
        if (httpStatus === 404 || httpStatus === 410) return last; // will not appear on a second try
        log(`  attempt ${attempt} failed for ${url}: ${last.error}`);
        await sleep(3000);
        continue;
      }
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await waitForStableText(page);
      const text = await page.evaluate(deepText);
      const title = await page.title();
      const finalUrl = page.url();
      await page.close();

      if (looksBlocked(text)) {
        last = { ok: false, error: 'Blocked by the site', httpStatus, debug: `${title}\n${text.slice(0, 1500)}` };
      } else if (!RESULTS_MARKER.test(text)) {
        last = { ok: false, error: 'Alerts section not found on the page', httpStatus, debug: `${title}\n(${text.length} chars)\n${text.slice(0, 1500)}` };
      } else {
        return { ok: true, text: trimToAlerts(text), finalUrl, httpStatus };
      }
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
      const r = await fetchOne(context, url, log);
      out.set(url, r);
      log(`${r.ok ? 'ok     ' : 'FAILED '} ${url.replace('https://www.nationalparks.nsw.gov.au', '')}${r.ok ? ` (${r.text.length} chars)` : ` (${r.error})`}`);
      await sleep(delayMs);
    }
  } finally {
    await browser.close();
  }
  return out;
}
