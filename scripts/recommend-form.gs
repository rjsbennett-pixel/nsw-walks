/**
 * Receives "Recommend a walk" submissions from the WalkOn page and adds them to a Google Sheet.
 *
 * Setup (about 5 minutes):
 * 1. Create a Google Sheet called "WalkOn recommendations". Leave it private.
 * 2. In the sheet: Extensions > Apps Script. Delete the sample code and paste this file in.
 * 3. Deploy > New deployment > type "Web app".
 *      Execute as: Me.   Who has access: Anyone.
 *    Approve the permissions when Google asks.
 * 4. Copy the web app address (it ends in /exec). That address is not a secret, but don't post it widely.
 * 5. Put it in docs/index.html as RECOMMEND_URL.
 *
 * The same web app also takes star votes (sheet "Votes") and returns averages for the page to show.
 * To update an existing deployment: paste this file over the old code, then Deploy > Manage deployments >
 * the pencil > Version: New version > Deploy. The /exec address stays the same.
 *
 * Only the sheet's owner can read what is stored. The page sends: walk, area, why, email (optional),
 * a hidden "website" field that people never see (bots fill it in), and the page-load time.
 */
function clean_(v, max) {
  v = String(v || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
  // Stop spreadsheet formulas: a leading = + - @ becomes plain text.
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

function doPost(e) {
  const p = (e && e.parameter) || {};
  const ok = ContentService.createTextOutput('ok');
  if (p.kind === 'vote') { saveVote_(p); return ok; }
  if (p.website) return ok;                                   // bot filled the hidden field
  if (Date.now() - Number(p.t || 0) < 3000) return ok;        // submitted faster than a person can
  const walk = clean_(p.walk, 120);
  if (!walk) return ok;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName('Recommendations');
    if (!sh) {
      sh = ss.insertSheet('Recommendations');
      sh.appendRow(['Received', 'Walk', 'Park or area', 'Why it belongs', 'Email (optional)', 'Status']);
    }
    if (sh.getLastRow() > 2000) return ok;                    // safety cap against floods
    sh.appendRow([new Date(), walk, clean_(p.area, 120), clean_(p.why, 600), clean_(p.email, 120), 'New']);
  } finally {
    lock.releaseLock();
  }
  return ok;
}

// ---- Star votes -------------------------------------------------------------------------------
// One row per (walk, voter). Voting again from the same browser replaces the earlier vote.
// Returns true only when the vote was written to the sheet.
function saveVote_(p) {
  if (p.website) return false;
  if (Date.now() - Number(p.t || 0) < 2000) return false;
  const walk = String(p.walk || '');
  const voter = String(p.voter || '');
  const stars = Number(p.stars);
  if (!/^[a-z0-9-]{1,60}$/.test(walk) || !/^[a-f0-9]{16,40}$/.test(voter)) return false;
  if (!(stars >= 1 && stars <= 5) || stars % 1 !== 0) return false;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName('Votes');
    if (!sh) {
      sh = ss.insertSheet('Votes');
      sh.appendRow(['Updated', 'Walk', 'Stars', 'Voter']);
    }
    const last = sh.getLastRow();
    if (last > 20000) return false;                           // safety cap against floods
    let row = 0;
    if (last > 1) {
      const vals = sh.getRange(2, 2, last - 1, 3).getValues(); // walk, stars, voter
      for (let i = 0; i < vals.length; i++) {
        if (vals[i][0] === walk && vals[i][2] === voter) { row = i + 2; break; }
      }
    }
    if (row) sh.getRange(row, 1, 1, 3).setValues([[new Date(), walk, stars]]);
    else sh.appendRow([new Date(), walk, stars, voter]);
    CacheService.getScriptCache().remove('ratings');
  } finally {
    lock.releaseLock();
  }
  return true;
}

// The page asks for ?ratings=1 and gets { ok: true, ratings: { "walk-id": { n: 12, avg: 4.25 } } }.
// Votes arrive as ?kind=vote&walk=...&stars=...&voter=... and are answered with { ok: true, saved: true }
// only once the vote is in the sheet, so the page can say "saved" truthfully.
function doGet(e) {
  const out = ContentService.createTextOutput().setMimeType(ContentService.MimeType.JSON);
  if (e && e.parameter && e.parameter.kind === 'vote') {
    let saved = false;
    try { saved = saveVote_(e.parameter); } catch (err) { saved = false; }
    return out.setContent(JSON.stringify({ ok: true, saved: saved }));
  }
  if (!(e && e.parameter && e.parameter.ratings)) return out.setContent(JSON.stringify({ ok: true }));
  const cache = CacheService.getScriptCache();
  const hit = cache.get('ratings');
  if (hit) return out.setContent(hit);
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Votes');
  const ratings = {};
  if (sh && sh.getLastRow() > 1) {
    const vals = sh.getRange(2, 2, sh.getLastRow() - 1, 2).getValues();
    vals.forEach(function (r) {
      const id = r[0], n = Number(r[1]);
      if (!id || !(n >= 1 && n <= 5)) return;
      const t = ratings[id] || (ratings[id] = { n: 0, sum: 0 });
      t.n += 1; t.sum += n;
    });
  }
  Object.keys(ratings).forEach(function (id) {
    const t = ratings[id];
    ratings[id] = { n: t.n, avg: Math.round((t.sum / t.n) * 100) / 100 };
  });
  const json = JSON.stringify({ ok: true, ratings: ratings });
  cache.put('ratings', json, 600);
  return out.setContent(json);
}
