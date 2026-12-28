import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeUnit, worstStatus, sydneyToday, textForHash } from '../scripts/status.mjs';

const today = '2026-12-14';
const ok = (alerts, extra = {}) => ({ page_readable: true, page_header_status: 'Open, check current alerts', alerts, ...extra });
const alert = (o) => ({ title: 'T', scope: 'walk', severity: 'closed', summary: 'S', quote: 'Q', confidence: 'high', start_date: null, end_date: null, ...o });

test('no alerts is Open', () => {
  assert.equal(judgeUnit(ok([]), { today }).status, 'Open');
});

test('a current closure naming the walk is Closed', () => {
  assert.equal(judgeUnit(ok([alert({ end_date: '2027-01-31' })]), { today }).status, 'Closed');
});

test('a closure with no end date is current', () => {
  assert.equal(judgeUnit(ok([alert({})]), { today }).status, 'Closed');
});

test('part closed beats a notice', () => {
  const r = judgeUnit(ok([alert({ severity: 'caution' }), alert({ severity: 'part_closed' })]), { today });
  assert.equal(r.status, 'Part closed');
});

test('park-wide and nearby alerts are context only', () => {
  const r = judgeUnit(ok([alert({ scope: 'park' }), alert({ scope: 'nearby' })]), { today });
  assert.equal(r.status, 'Open');
  assert.equal(r.evidence.length, 2);
  assert.ok(r.evidence.every((e) => e.counts === false));
});

test('a trailhead closure counts', () => {
  assert.equal(judgeUnit(ok([alert({ scope: 'trailhead' })]), { today }).status, 'Closed');
});

test('a closure past its end date but still listed gives Check', () => {
  const r = judgeUnit(ok([alert({ end_date: '2026-09-24' })]), { today });
  assert.equal(r.status, 'Check');
  assert.match(r.reason, /24 Sep 2026/);
});

test('an expired notice is ignored', () => {
  assert.equal(judgeUnit(ok([alert({ severity: 'info', end_date: '2026-09-24' })]), { today }).status, 'Open');
});

test('a notice gives Open with notices', () => {
  assert.equal(judgeUnit(ok([alert({ severity: 'caution' })]), { today }).status, 'Open with notices');
});

test('an upcoming closure is Open with notices, not Closed', () => {
  const r = judgeUnit(ok([alert({ start_date: '2027-02-01', end_date: '2027-03-01' })]), { today });
  assert.equal(r.status, 'Open with notices');
  assert.match(r.reason, /1 Feb 2027/);
});

test('low confidence gives Check and is flagged for review', () => {
  const r = judgeUnit(ok([alert({ severity: 'caution', confidence: 'low' })]), { today });
  assert.equal(r.status, 'Check');
  assert.equal(r.needsReview, true);
});

test('a header that says closed with no matching alert gives Check', () => {
  const r = judgeUnit(ok([], { page_header_status: 'Closed' }), { today });
  assert.equal(r.status, 'Check');
});

test('a header that says affected by closures does not change an open walk', () => {
  // The header summarises closures anywhere in the area, so on its own it proves nothing about this walk.
  const r = judgeUnit(ok([], { page_header_status: 'Affected by closures, check current alerts' }), { today });
  assert.equal(r.status, 'Open');
});

test('an unreadable page is Could not read', () => {
  assert.equal(judgeUnit({ page_readable: false, alerts: [] }, { today }).status, 'Could not read');
  assert.equal(judgeUnit(null, { today }).status, 'Could not read');
});

test('a walk NPWS does not cover is never shown as Open', () => {
  const r = judgeUnit(ok([]), { today, coverage: 'none' });
  assert.equal(r.status, 'Check');
});

test('a walk NPWS does not cover can still be Closed', () => {
  const r = judgeUnit(ok([alert({})]), { today, coverage: 'none' });
  assert.equal(r.status, 'Closed');
});

test('route status is the worst section', () => {
  assert.equal(worstStatus(['Open', 'Open with notices', 'Part closed']), 'Part closed');
  assert.equal(worstStatus(['Open', 'Could not read']), 'Could not read');
  assert.equal(worstStatus(['Could not read', 'Check']), 'Check');
  assert.equal(worstStatus(['Open', 'Closed', 'Check']), 'Closed');
});

test('bad dates from the model are dropped, not trusted', () => {
  const r = judgeUnit(ok([alert({ end_date: 'next week', severity: 'closed' })]), { today });
  assert.equal(r.status, 'Closed');
});

test('Sydney date uses the Sydney calendar day', () => {
  // 13:30 UTC on 13 Dec is 00:30 on 14 Dec in Sydney (UTC+11)
  assert.equal(sydneyToday(new Date('2026-12-13T13:30:00Z')), '2026-12-14');
  assert.equal(sydneyToday(new Date('2026-12-13T12:30:00Z')), '2026-12-13');
});

test('a vehicle-only restriction classed as caution leaves the walk Open with notices', () => {
  const r = judgeUnit(ok([alert({ scope: 'section', severity: 'caution', summary: 'No vehicle access on the beach' })]), { today });
  assert.equal(r.status, 'Open with notices');
});

test('the statewide alert count in the site header does not change the cache key', () => {
  const page = (n) => `Skip to content\nAbout NPWS\nAlerts ${n}\nShow Search\nSearch results\nNPWS fire ban\nLocal alerts\n2`;
  assert.equal(textForHash(page(389)), textForHash(page(386)));
  assert.notEqual(textForHash(page(389)), textForHash(page(389).replace('fire ban', 'closure')));
  assert.match(textForHash(page(386)), /Local alerts\n2/);
});

test('a vehicle-only closure explains a "Some parts closed" header, so the walk is Open with notices', () => {
  const r = judgeUnit(ok([alert({ severity: 'caution', scope: 'section', title: 'Emergency closure', summary: 'Vehicle access is closed on Samurai Beach; walkers are not stopped.' })], { page_header_status: 'Some parts closed' }), { today });
  assert.equal(r.status, 'Open with notices');
});
test('a "Some parts closed" header with only an unrelated notice still needs checking', () => {
  const r = judgeUnit(ok([alert({ severity: 'caution', scope: 'walk', title: 'Fire ban', summary: 'A fire ban applies.' })], { page_header_status: 'Some parts closed' }), { today });
  assert.equal(r.status, 'Check');
});

test('an "Upcoming closure in N days" alert with no dates is not a closure today', () => {
  const r = judgeUnit(ok([alert({ severity: 'closed', scope: 'section', title: 'Upcoming closure in 315 days due to aerial shooting', summary: 'Closure from 8 Nov 2027.' })], { page_header_status: 'Some parts closed' }), { today });
  assert.equal(r.status, 'Open with notices');
  assert.match(r.reason, /Upcoming from/);
});
test('a closure that has dates and is current still closes the walk', () => {
  const r = judgeUnit(ok([alert({ severity: 'closed', scope: 'walk', title: 'Track closed', start_date: '2026-12-01', end_date: '2027-03-01' })]), { today });
  assert.equal(r.status, 'Closed');
});
