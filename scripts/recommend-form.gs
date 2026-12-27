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
