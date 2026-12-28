// Turns what Claude read from an alert page into a status.
// Pure functions, no network, so they can be tested.
//
// Rules (these are the ones agreed with Richard):
//  - An alert counts only if it names the walk, one of its sections, or its trailhead.
//  - Park-wide and nearby alerts are context only.
//  - An alert past its end date no longer counts. A closure that is past its end date
//    but still listed gives "Check".
//  - Statuses: Closed, Part closed, Check, Open with notices, Open, plus Could not read.

export const STATUS_RANK = {
  'Open': 0,
  'Open with notices': 1,
  'Could not read': 2,
  'Check': 3,
  'Part closed': 4,
  'Closed': 5,
};

const COUNTS = new Set(['walk', 'section', 'trailhead']);
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function sydneyToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

export function worstStatus(statuses) {
  let best = 'Open';
  for (const s of statuses) {
    if ((STATUS_RANK[s] ?? 0) > STATUS_RANK[best]) best = s;
  }
  return best;
}

// NPWS titles a closure that hasn't begun like "Upcoming closure in 315 days". If the reading step
// missed the start date, work it out from that countdown so a future closure never shows as Closed now.
function startFromTitle(title, today) {
  if (!/\bupcoming\b/i.test(title)) return null;
  const m = String(title).match(/\bin (\d{1,4}) days?\b/i);
  if (!m) return null;
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Number(m[1]));
  return d.toISOString().slice(0, 10);
}
function cleanDate(d) {
  return typeof d === 'string' && ISO.test(d) ? d : null;
}

export function formatDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d} ${months[m - 1]} ${y}`;
}

// extraction: { page_readable, page_header_status, alerts: [...] } or null
// ctx: { today: 'YYYY-MM-DD', coverage: 'full'|'partial'|'none' }
export function judgeUnit(extraction, ctx) {
  const { today, coverage = 'full' } = ctx;

  if (!extraction || extraction.page_readable !== true) {
    return { status: 'Could not read', reason: 'The alert page could not be read.', evidence: [], needsReview: false };
  }

  const evidence = [];
  let needsReview = false, explainsHeader = false;
  let closed = null, part = null, stale = null, notice = null, upcoming = null;

  for (const raw of extraction.alerts ?? []) {
    const a = {
      title: String(raw.title ?? '').slice(0, 200),
      scope: raw.scope,
      severity: raw.severity,
      summary: String(raw.summary ?? '').slice(0, 600),
      quote: String(raw.quote ?? '').slice(0, 300),
      start: cleanDate(raw.start_date) ?? startFromTitle(String(raw.title ?? ''), today),
      end: cleanDate(raw.end_date),
      confidence: raw.confidence ?? 'medium',
    };
    const counts = COUNTS.has(a.scope);
    const expired = !!a.end && a.end < today;
    const future = (!!a.start && a.start > today) || (!a.start && /^\s*upcoming\b/i.test(a.title));
    evidence.push({ ...a, counts, expired, upcoming: future });

    if (!counts) continue;
    if (a.confidence === 'low') needsReview = true;
    const serious = a.severity === 'closed' || a.severity === 'part_closed';

    if (expired) { if (serious) stale ??= a; continue; }
    if (future) { upcoming ??= a; if (/clos/i.test(`${a.title} ${a.summary}`)) explainsHeader = true; continue; }

    if (a.severity === 'closed') closed ??= a;
    else if (a.severity === 'part_closed') part ??= a;
    else notice ??= a;
    if (!serious && /clos/i.test(`${a.title} ${a.summary}`)) explainsHeader = true; // e.g. a vehicle-only closure
  }

  // Counting alerts first, then context, newest end date last.
  evidence.sort((x, y) => Number(y.counts) - Number(x.counts));

  let status, reason;
  if (closed) {
    status = 'Closed'; reason = closed.summary || closed.title;
  } else if (part) {
    status = 'Part closed'; reason = part.summary || part.title;
  } else if (stale) {
    status = 'Check';
    reason = `A closure is still listed but its end date (${formatDate(stale.end)}) has passed: ${stale.title}`;
  } else if (needsReview) {
    status = 'Check'; reason = 'An alert could not be read with confidence and has been queued for review.';
  } else if (notice || upcoming) {
    status = 'Open with notices';
    reason = notice
      ? (notice.summary || notice.title)
      : `Upcoming from ${formatDate(upcoming.start)}: ${upcoming.title}`;
  } else {
    status = 'Open'; reason = 'No current alerts name this walk.';
  }

  // The page's own header is a second signal.
  const header = String(extraction.page_header_status ?? '');
  if ((status === 'Open' || (status === 'Open with notices' && !explainsHeader)) && /closed/i.test(header) && !/open/i.test(header)) {
    status = 'Check';
    reason = `The page header says "${header}" but no alert explains it.`;
  }

  if (coverage === 'none' && STATUS_RANK[status] < STATUS_RANK['Check']) {
    status = 'Check';
    reason = 'NPWS alerts do not cover this walk. Check the manager’s website.';
  }

  return { status, reason, evidence, needsReview };
}

export function coverageNote(coverage, note) {
  if (note) return note;
  if (coverage === 'partial') return 'NPWS alerts only. Other managers are not covered.';
  if (coverage === 'none') return 'Not covered by NPWS alerts. Check the manager’s website.';
  return null;
}

// The NPWS site header shows a count of alerts across the whole state (a line like "Alerts 386"), and
// it changes most days. It isn't part of this walk's alerts, so it is left out of the cache key.
// Without this, every page looked "changed" every day and nothing was ever reused.
export function textForHash(text) {
  return String(text).replace(/^Alerts \d+$/gm, 'Alerts');
}
