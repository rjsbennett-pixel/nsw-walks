#!/usr/bin/env node
// Daily refresh: read each walk's alert pages, ask Claude to classify the alerts,
// work out a status with fixed rules, and write docs/data/walks.json for the public page.
//
// Environment:
//   ANTHROPIC_API_KEY  required (unless MOCK=1)
//   MODEL              default claude-haiku-5-5
//   MAX_CALLS          most Claude calls in one run, default 80
//   ONLY               comma-separated walk ids, for testing. Writes data/partial-run.json instead
//   MOCK=1             no network. Uses test/fixtures. For testing the pipeline
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { judgeUnit, worstStatus, sydneyToday, coverageNote, textForHash, STATUS_RANK } from './status.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED = path.join(ROOT, 'data/walks.seed.json');
const STATE = path.join(ROOT, 'data/state.json');
const OUT = path.join(ROOT, 'docs/data/walks.json');
const PARTIAL = path.join(ROOT, 'data/partial-run.json');
const RAW = path.join(ROOT, 'data/raw');
const FIXTURES = path.join(ROOT, 'test/fixtures/extractions.json');

const MODEL = process.env.MODEL || 'claude-haiku-5-5';
const MAX_CALLS = Number(process.env.MAX_CALLS || 80);
const MOCK = process.env.MOCK === '1';
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',').map((s) => s.trim())) : null;
const REUSE_DAYS = 7;
const MAX_UNREADABLE_SHARE = 0.6;

const log = (...a) => console.log(...a);
const readJson = (p, fallback) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const daysBetween = (iso, now) => (now - new Date(iso)) / 86400000;

async function main() {
  const now = new Date();
  const today = sydneyToday(now);
  const seed = readJson(SEED, null);
  if (!seed) throw new Error(`Missing ${SEED}`);
  const state = readJson(STATE, { units: {} });
  const previousOut = readJson(OUT, null);
  const walks = seed.walks.filter((w) => !ONLY || ONLY.has(w.id));
  if (!walks.length) throw new Error('No walks selected');

  // 1. Fetch every distinct address once.
  // Walks that NPWS does not cover (council land) have no alert page to read, so they are not fetched.
  const urls = [...new Set(walks.filter((w) => w.coverage !== 'none').flatMap((w) => w.sections.flatMap((s) => s.urls)))];
  log(`Reading ${urls.length} alert pages for ${walks.length} walks (today ${today})`);
  let pages;
  if (MOCK) {
    pages = new Map(urls.map((u) => [u, { ok: true, text: `MOCK PAGE ${u}`, finalUrl: u }]));
  } else {
    const { fetchAll } = await import('./fetch.mjs');
    pages = await fetchAll(urls, { log });
  }
  const failedPages = [...pages.values()].filter((p) => !p.ok).length;
  log(`Fetched ${pages.size - failedPages} pages, ${failedPages} failed`);
  // Keep what the browser saw on failed pages, so a failure can be diagnosed from the run's saved files.
  fs.mkdirSync(RAW, { recursive: true });
  for (const [u, p] of pages) {
    if (!p.ok && p.debug) fs.writeFileSync(path.join(RAW, `failed-${sha(u)}.txt`), `${u}\n${p.error}\n\n${p.debug}\n`);
  }

  // 2. Classify and judge each unit (a walk, or a section of a route).
  let client = null, extractUnit = null, promptSig = '';
  const fixtures = MOCK ? readJson(FIXTURES, {}) : {};
  if (!MOCK) {
    const mod = await import('./extract.mjs');
    extractUnit = mod.extractUnit;
    promptSig = mod.SYSTEM;
    client = mod.makeClient();
  }

  const usage = { calls: 0, input: 0, output: 0, reused: 0 };
  const reviewQueue = [];
  const outWalks = [];
  fs.mkdirSync(RAW, { recursive: true });

  for (const walk of walks) {
    const units = [];
    for (let i = 0; i < walk.sections.length; i++) {
      const unit = walk.sections[i];
      const key = `${walk.id}#${i}`;
      const prev = state.units[key];
      const ctx = { today, coverage: walk.coverage };
      const sources = unit.urls.map((u) => ({ url: u, ok: !!pages.get(u)?.ok, error: pages.get(u)?.error ?? null }));
      const result = {
        name: unit.name, status: 'Could not read', reason: '', sources,
        checkedAt: now.toISOString(), stale: false, staleSince: null, cached: false, evidence: [],
      };

      const fallback = (why) => {
        if (prev?.extraction) {
          const j = judgeUnit(prev.extraction, ctx);
          Object.assign(result, j, { stale: true, staleSince: prev.lastGoodAt ?? prev.extractedAt });
          result.reason = `Showing the last good reading (${(prev.lastGoodAt ?? prev.extractedAt).slice(0, 10)}). ${why} ${j.reason}`.trim();
        } else {
          result.status = 'Could not read';
          result.reason = why;
        }
      };

      const okPages = unit.urls.map((u) => ({ u, p: pages.get(u) })).filter((x) => x.p?.ok);

      if (walk.coverage === 'none') {
        // Never shown as Open: nothing reads this walk's closures for us.
        result.status = 'Check';
        result.reason = `Run by ${walk.managedBy}, so National Parks alerts don’t cover it. Check their websites before you go.`;
        result.sources = sources.map((x) => ({ url: x.url, ok: true, error: null }));
      } else if (!unit.urls.length) {
        result.reason = 'No alert page address has been set for this walk yet.';
      } else if (!okPages.length) {
        const err = sources.map((s) => s.error).filter(Boolean)[0] ?? 'unknown error';
        fallback(`The alert page could not be read (${err}).`);
      } else {
        const text = okPages.map(({ u, p }) => `=== ${u} ===\n${p.text}`).join('\n\n');
        fs.writeFileSync(path.join(RAW, `${key.replace('#', '-')}.txt`), text);
        const hash = sha(promptSig + '\n' + textForHash(text));
        let extraction = null, fresh = false;

        if (prev?.hash === hash && prev.extraction && daysBetween(prev.extractedAt, now) < REUSE_DAYS) {
          extraction = prev.extraction; result.cached = true; usage.reused++;
        } else if (MOCK) {
          extraction = fixtures[walk.id] ?? { page_readable: true, page_header_status: 'Open, check current alerts', alerts: [] };
          fresh = true;
        } else if (usage.calls >= MAX_CALLS) {
          fallback('The daily limit on Claude calls was reached.');
        } else {
          try {
            const r = await extractUnit(client, { model: MODEL, walk, unit, text, today });
            extraction = r.extraction; fresh = true;
            usage.calls++; usage.input += r.usage.input; usage.output += r.usage.output;
          } catch (e) {
            log(`  Claude call failed for ${key}: ${e.message}`);
            fallback(`The reading step failed (${String(e.message).slice(0, 80)}).`);
          }
        }

        if (extraction) {
          Object.assign(result, judgeUnit(extraction, ctx));
          const stamp = now.toISOString();
          state.units[key] = {
            hash: fresh ? hash : prev.hash,
            extraction,
            extractedAt: fresh ? stamp : prev.extractedAt,
            lastGoodAt: extraction.page_readable ? stamp : prev?.lastGoodAt,
          };
        }
      }

      if (result.needsReview) reviewQueue.push({ walkId: walk.id, walk: walk.name, unit: unit.name, why: 'Low-confidence alert', reason: result.reason });
      if (result.status === 'Could not read') reviewQueue.push({ walkId: walk.id, walk: walk.name, unit: unit.name, why: 'Could not read', reason: result.reason });
      delete result.needsReview;
      units.push(result);
    }

    const status = worstStatus(units.map((u) => u.status));
    const worst = units.find((u) => u.status === status) ?? units[0];
    outWalks.push({
      id: walk.id, name: walk.name, region: walk.region, park: walk.park, managedBy: walk.managedBy,
      type: walk.type, tier: walk.tier, distanceKm: walk.distanceKm, grade: walk.grade, lat: walk.lat, lng: walk.lng, locConf: walk.locConf, rating: walk.rating ?? null, distanceKind: walk.distanceKind ?? null,
      coverage: walk.coverage, coverageNote: coverageNote(walk.coverage, walk.note),
      status,
      reason: units.length > 1 && status !== 'Open' ? `${worst.name}: ${worst.reason}` : worst.reason,
      checkedAt: now.toISOString(),
      stale: units.some((u) => u.stale),
      sections: units,
    });
  }

  // 3. Don't replace good data with a mostly failed run.
  const withAddress = outWalks.flatMap((w) => w.sections).filter((s) => s.sources.length);
  const unreadable = withAddress.filter((s) => s.status === 'Could not read').length;
  const share = withAddress.length ? unreadable / withAddress.length : 0;
  const counts = {};
  for (const w of outWalks) counts[w.status] = (counts[w.status] ?? 0) + 1;

  const out = {
    meta: {
      generatedAt: now.toISOString(), today, model: MOCK ? 'mock' : MODEL,
      walkCount: outWalks.length, statusCounts: counts,
      unreadableSections: unreadable, usage,
      listUpdated: seed.listUpdated, tierNote: seed.tierNote,
    },
    walks: outWalks,
    reviewQueue,
  };

  const dest = ONLY ? PARTIAL : OUT;
  // Never publish a run that mostly failed, even the first one: a wall of "Could not read" is worse than no page.
  if (!MOCK && !ONLY && share > MAX_UNREADABLE_SHARE) {
    console.error(`${unreadable} of ${withAddress.length} sections could not be read. ${previousOut ? 'Keeping the last good data.' : 'Nothing was published.'}`);
    process.exit(1);
  }

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(out, null, 2) + '\n');
  if (!MOCK) fs.writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n');

  log('\nStatus counts:', counts);
  log(`Claude calls: ${usage.calls} (reused ${usage.reused}), tokens in ${usage.input}, out ${usage.output}`);
  log(`Review queue: ${reviewQueue.length}. Wrote ${path.relative(ROOT, dest)}`);
  const order = Object.keys(STATUS_RANK);
  for (const s of order.reverse()) {
    const names = outWalks.filter((w) => w.status === s).map((w) => w.name);
    if (names.length && s !== 'Open') log(`  ${s}: ${names.join(', ')}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
