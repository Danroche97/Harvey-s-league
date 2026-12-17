/**
 * Harvey's League: commish edit log for the app.
 *
 * Setup (once, about 5 minutes):
 *  1. Open the contract Google Sheet → Extensions → Apps Script.
 *  2. Delete what's there, paste this whole file, and change PASSCODE below.
 *  3. Pick "setup" in the function menu and click Run. Approve the permissions.
 *     This creates the "App Ledger" tab.
 *  4. Click Deploy → New deployment → type "Web app".
 *     Execute as: Me. Who has access: Anyone. Click Deploy.
 *  5. Copy the Web app URL into league.json → cap → "appsScriptUrl".
 *
 * Anyone can READ the log (the app shows it to everyone). Only someone with
 * the passcode can add or delete rows from the app. You can always type rows
 * straight into the App Ledger tab too.
 */
const PASSCODE = 'change-me';
const TAB = 'App Ledger';
const HEAD = ['When', 'Type', 'Team', 'Player', 'Years', 'Season', 'Note', 'Id'];

function setup() {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(TAB) || ss.insertSheet(TAB);
  sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold');
  ['A:A', 'B:B', 'C:C', 'D:D', 'G:G', 'H:H'].forEach(r => sh.getRange(r).setNumberFormat('@'));
  sh.setFrozenRows(1);
  sh.getRange('B2:B').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(['Contract', 'Extension', 'Dead cap', 'Clear dead cap', 'Void'], true).setAllowInvalid(false).build());
}

function rows_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(TAB);
  if (!sh) return [];
  const v = sh.getDataRange().getDisplayValues();
  return v.slice(1).filter(r => r[1]).map(r => Object.fromEntries(HEAD.map((h, i) => [h, r[i]])));
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return out_({ ok: true, rows: rows_() });
}

function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'Bad request' }); }
  if (b.pass !== PASSCODE || PASSCODE === 'change-me') return out_({ ok: false, error: 'Wrong passcode' });
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const sh = SpreadsheetApp.getActive().getSheetByName(TAB);
    if (!sh) return out_({ ok: false, error: 'Run setup first' });
    if (b.action === 'check') return out_({ ok: true, rows: rows_() });
    if (b.action === 'add') {
      const id = 'e' + Utilities.getUuid().slice(0, 8);
      sh.appendRow([new Date().toISOString(), String(b.type || ''), String(b.team || ''), String(b.player || ''),
        b.years === '' || b.years == null ? '' : Number(b.years), b.season ? Number(b.season) : '', String(b.note || ''), id]);
    } else if (b.action === 'delete') {
      const ids = sh.getRange(2, 8, Math.max(1, sh.getLastRow() - 1), 1).getDisplayValues().map(r => r[0]);
      const i = ids.indexOf(String(b.id));
      if (i < 0) return out_({ ok: false, error: 'That edit is already gone' });
      sh.deleteRow(i + 2);
    } else return out_({ ok: false, error: 'Unknown action' });
    return out_({ ok: true, rows: rows_() });
  } finally { lock.releaseLock(); }
}
