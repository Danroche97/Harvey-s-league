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
 *
 * Game-day alerts: phones that sign up for alerts in the app are saved in this
 * script's private storage (Project Settings → Script properties), never in the
 * sheet, since the sheet is viewable by anyone with the link. Set ALERTS_KEY
 * below to the same phrase as the ALERTS_KEY secret in the GitHub repo: the
 * alerts Action uses it to read the sign-ups.
 *
 * Harvey's League Insider: storyline tips owners send from the app's #insider chat,
 * also in Script properties. The Fake News writer reads the queue (?insider=queue)
 * and turns the tip at the top of the queue into a story. The commish can reorder the queue
 * (insiderOrder) and delete tips with the passcode. Tips are short and meant to be published as
 * satire, so the queue is readable by anyone with this URL; anonymous tips carry no name.
 * Tips expire after 45 days. The commish can delete one with the passcode.
 *
 * Usage stats: the app reports which screen each phone opens (a random phone id,
 * the team the phone picked for alerts or the Insider if any, the kind of device and
 * the screen's name: nothing else). They're counted per day in Script properties and
 * kept 60 days. Only the commish can read them (usageSummary needs the passcode).
 *
 * Locker Room (the app's #chat): a league-wide message board. Posts and replies go in a "Chat"
 * tab that the script makes on the first post. A post carries the username the phone chose, or
 * none (anonymous), and a scrambled id for the phone (a hash, so it can't be traced back) that
 * lets that phone delete its own posts and vote once per post. A post voted down to -5 disappears.
 * The commish can delete any post with the passcode. Anyone can read the feed (?chat=feed).
 */
const PASSCODE = 'change-me';
const ALERTS_KEY = 'change-me-too';
const MAX_PHONES = 150;
const MAX_TIPS = 60, TIP_DAYS = 45;
const USE_DAYS = 60, USE_MAX_BYTES = 8000;
const CHAT_TAB = 'Chat', CHAT_HEAD = ['Id', 'When', 'Name', 'Text', 'Reply to', 'Phone', 'Votes', 'Gone'];
const CHAT_MAX = 280, CHAT_NAME_MAX = 20, CHAT_DAYS = 30, CHAT_GAP_SECONDS = 10, CHAT_BURY = -5;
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

function doGet(e) {
  if (e && e.parameter && e.parameter.alerts === 'summary') return out_({ ok: true, phones: alertSummary_() });
  if (e && e.parameter && e.parameter.insider === 'queue') return out_({ ok: true, tips: tips_() });
  if (e && e.parameter && e.parameter.chat === 'feed') return out_({ ok: true, posts: chatFeed_(String(e.parameter.me || '')) });
  return out_({ ok: true, rows: rows_() });
}

/* ---------- game-day alerts ---------- */
function props_() { return PropertiesService.getScriptProperties(); }
function phones_() {
  const all = props_().getProperties(), out = [];
  for (const k in all) if (k.indexOf('phone:') === 0) { try { out.push(JSON.parse(all[k])); } catch (err) {} }
  return out;
}
function phoneId_(endpoint) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, endpoint)).slice(0, 16);
}
// what the Commish page shows: who signed up for what, no addresses
function alertSummary_() {
  return phones_().map(p => ({ id: p.id, team: p.team, lineup: p.lineup, cap: p.cap, news: !!p.news, newsTag: p.newsTag || '', since: p.since }));
}
function alerts_(b) {
  const P = props_();
  if (b.action === 'alertsSave') {
    const s = b.sub || {}, ep = String(s.endpoint || '');
    if (!/^https:\/\//.test(ep) || ep.length > 1000 || !s.keys || !s.keys.p256dh || !s.keys.auth) return out_({ ok: false, error: 'That phone did not give a usable alert address' });
    if (!/^\d{5,25}$/.test(String(b.team || ''))) return out_({ ok: false, error: 'Pick a team' });
    const id = phoneId_(ep), was = P.getProperty('phone:' + id);
    if (!was && phones_().length >= MAX_PHONES) return out_({ ok: false, error: 'Too many phones signed up. Ask the commish.' });
    const old = was ? JSON.parse(was) : {};
    P.setProperty('phone:' + id, JSON.stringify({ id, team: String(b.team), lineup: !!b.lineup, cap: !!b.cap, news: !!b.news,
      newsTag: /^[A-Za-z0-9 .'-]{1,20}$/.test(String(b.newsTag || '')) ? String(b.newsTag) : '',
      sub: { endpoint: ep, keys: { p256dh: String(s.keys.p256dh), auth: String(s.keys.auth) } },
      since: old.since || new Date().toISOString(), sent: old.sent || {} }));
    return out_({ ok: true, id });
  }
  if (b.action === 'alertsRemove') {
    const id = b.id || (b.endpoint ? phoneId_(String(b.endpoint)) : '');
    if (b.id && b.key !== ALERTS_KEY) return out_({ ok: false, error: 'Wrong key' });   // removing by id is for the commish/Action
    P.deleteProperty('phone:' + id);
    return out_({ ok: true });
  }
  // the rest is for the alerts Action only
  if (ALERTS_KEY === 'change-me-too' || b.key !== ALERTS_KEY) return out_({ ok: false, error: 'Wrong key' });
  if (b.action === 'alertsList') return out_({ ok: true, phones: phones_() });
  if (b.action === 'alertsSent') {
    // b.sent: {phoneId: {issueKey: isoTime}}; b.gone: phone ids the push service says no longer exist
    const lock = LockService.getScriptLock(); lock.waitLock(10000);
    try {
      const cutoff = Date.now() - 3 * 864e5;
      for (const id in (b.sent || {})) {
        const raw = P.getProperty('phone:' + id); if (!raw) continue;
        const p = JSON.parse(raw), sent = Object.assign(p.sent || {}, b.sent[id]);
        for (const k in sent) if (Date.parse(sent[k]) < cutoff) delete sent[k];
        p.sent = sent; P.setProperty('phone:' + id, JSON.stringify(p));
      }
      (b.gone || []).forEach(id => P.deleteProperty('phone:' + id));
    } finally { lock.releaseLock(); }
    return out_({ ok: true });
  }
  return out_({ ok: false, error: 'Unknown action' });
}

/* ---------- Harvey's League Insider ---------- */
function tips_() {
  const all = props_().getProperties(), out = [], cutoff = Date.now() - TIP_DAYS * 864e5;
  for (const k in all) if (k.indexOf('tip:') === 0) {
    try { const t = JSON.parse(all[k]); if (Date.parse(t.at) >= cutoff) out.push(t); else props_().deleteProperty(k); } catch (err) {}
  }
  // the commish's order first (set with insiderOrder), then anything newer, oldest first
  const ord = t => typeof t.order === 'number' ? t.order : 1e9;
  return out.sort((a, b) => ord(a) - ord(b) || (a.at < b.at ? -1 : 1));
}
function insider_(b) {
  if (b.action === 'insiderDelete') {
    if (b.pass !== PASSCODE || PASSCODE === 'change-me') return out_({ ok: false, error: 'Wrong passcode' });
    props_().deleteProperty('tip:' + String(b.id || ''));
    return out_({ ok: true });
  }
  if (b.action === 'insiderOrder') {                    // b.ids: tip ids in the order they should run
    if (b.pass !== PASSCODE || PASSCODE === 'change-me') return out_({ ok: false, error: 'Wrong passcode' });
    const want = (b.ids || []).map(String), lock = LockService.getScriptLock(); lock.waitLock(10000);
    try {
      for (const t of tips_()) { const i = want.indexOf(t.id); if (i < 0) continue; t.order = i; props_().setProperty('tip:' + t.id, JSON.stringify(t)); }
    } finally { lock.releaseLock(); }
    return out_({ ok: true, tips: tips_() });
  }
  if (b.action !== 'insiderTip') return out_({ ok: false, error: 'Unknown action' });
  const text = String(b.text || '').replace(/\s+/g, ' ').trim();
  if (text.length < 10) return out_({ ok: false, error: 'Give the insider a little more than that' });
  if (text.length > 500) return out_({ ok: false, error: 'Keep it under 500 characters' });
  const from = b.from ? String(b.from).slice(0, 30) : null;
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const q = tips_();
    if (q.length >= MAX_TIPS) return out_({ ok: false, error: 'The insider\'s inbox is full. Try again in a few days.' });
    if (q.some(t => t.text === text)) return out_({ ok: false, error: 'The insider already has that one' });
    const id = 't' + Utilities.getUuid().slice(0, 8), tip = { id, at: new Date().toISOString(), text, from };
    props_().setProperty('tip:' + id, JSON.stringify(tip));
    return out_({ ok: true, id, queued: q.length + 1 });
  } finally { lock.releaseLock(); }
}

/* ---------- Locker Room chat ---------- */
// One row per post or reply: Id, When (ISO), Name ('' = anonymous), Text, Reply to (a post id or ''),
// Phone (a hash of the phone's random id, never the id itself), Votes (JSON {phoneHash: 1 or -1}), Gone ('' or who deleted it).
function chatSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(CHAT_TAB);
  if (!sh) {
    sh = ss.insertSheet(CHAT_TAB);
    sh.getRange(1, 1, 1, CHAT_HEAD.length).setValues([CHAT_HEAD]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:H').setNumberFormat('@');           // plain text, so a post starting with "=" is never a formula
  }
  return sh;
}
function chatHash_(phone) {
  if (!/^[a-z0-9]{8,16}$/.test(phone)) return '';
  let salt = props_().getProperty('chatSalt');
  if (!salt) { salt = Utilities.getUuid(); props_().setProperty('chatSalt', salt); }
  const d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + phone);
  return Utilities.base64EncodeWebSafe(d).slice(0, 16);
}
function chatRows_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(CHAT_TAB);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, CHAT_HEAD.length).getValues().map((r, i) => {
    let votes = {};
    try { votes = JSON.parse(r[6] || '{}'); } catch (err) {}
    return { row: i + 2, id: String(r[0]), at: String(r[1]), name: String(r[2]), text: String(r[3]), parent: String(r[4]), phone: String(r[5]), votes, gone: String(r[7]) };
  }).filter(p => p.id);
}
const chatScore_ = p => Object.keys(p.votes).reduce((a, k) => a + (p.votes[k] > 0 ? 1 : -1), 0);
function chatFeed_(me) {
  const mine = chatHash_(me), cutoff = new Date(Date.now() - CHAT_DAYS * 864e5).toISOString();
  const all = chatRows_(), live = {};
  for (const p of all) if (!p.parent && !p.gone && p.at >= cutoff && chatScore_(p) > CHAT_BURY) live[p.id] = true;
  return all.filter(p => !p.gone && chatScore_(p) > CHAT_BURY && (p.parent ? live[p.parent] : live[p.id]))
    .map(p => ({ id: p.id, at: p.at, name: p.name || null, text: p.text, parent: p.parent || null, score: chatScore_(p),
      my: mine ? (p.votes[mine] || 0) : 0, mine: !!mine && p.phone === mine }));
}
function chat_(b) {
  const me = chatHash_(String(b.phone || ''));
  if (!me) return out_({ ok: false, error: 'Bad phone id' });
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const sh = chatSheet_();
    if (b.action === 'chatPost') {
      const text = String(b.text || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
      if (!text) return out_({ ok: false, error: 'Say something first' });
      if (text.length > CHAT_MAX) return out_({ ok: false, error: 'Keep it under ' + CHAT_MAX + ' characters' });
      const name = String(b.name || '').replace(/\s+/g, ' ').trim().slice(0, CHAT_NAME_MAX);
      const parent = String(b.parent || '');
      if (parent && !chatRows_().some(p => p.id === parent && !p.parent && !p.gone)) return out_({ ok: false, error: 'That post is gone' });
      const cache = CacheService.getScriptCache();
      if (cache.get('chatgap:' + me)) return out_({ ok: false, error: 'Easy there. Wait a few seconds between posts.' });
      cache.put('chatgap:' + me, '1', CHAT_GAP_SECONDS);
      const id = 'c' + Utilities.getUuid().slice(0, 8);
      sh.getRange(sh.getLastRow() + 1, 1, 1, CHAT_HEAD.length).setNumberFormat('@')
        .setValues([[id, new Date().toISOString(), name, text, parent, me, '{}', '']]);
      return out_({ ok: true, id, posts: chatFeed_(String(b.phone)) });
    }
    const p = chatRows_().find(x => x.id === String(b.id || ''));
    if (!p || p.gone) return out_({ ok: false, error: 'That post is gone' });
    if (b.action === 'chatVote') {
      const v = Number(b.v);
      if (v !== 1 && v !== -1 && v !== 0) return out_({ ok: false, error: 'Bad vote' });
      if (v) p.votes[me] = v; else delete p.votes[me];
      sh.getRange(p.row, 7).setValue(JSON.stringify(p.votes));
      return out_({ ok: true, score: chatScore_(p), my: v });
    }
    if (b.action === 'chatDelete') {
      const boss = b.pass && b.pass === PASSCODE && PASSCODE !== 'change-me';
      if (p.phone !== me && !boss) return out_({ ok: false, error: 'You can only delete your own posts' });
      sh.getRange(p.row, 8).setValue(p.phone === me ? 'poster' : 'commish');
      return out_({ ok: true });
    }
    return out_({ ok: false, error: 'Unknown action' });
  } finally { lock.releaseLock(); }
}

/* ---------- usage stats ---------- */
// one Script property per day, 'use:YYYY-MM-DD' (Eastern time) → {phoneId: {t: team uid, d: device, n: views, s: {screen: views}, l: last ISO time}}
function usage_(b) {
  const P = props_();
  if (b.action === 'usageSummary') {
    if (b.pass !== PASSCODE || PASSCODE === 'change-me') return out_({ ok: false, error: 'Wrong passcode' });
    const all = P.getProperties(), days = {};
    for (const k in all) if (k.indexOf('use:') === 0) { try { days[k.slice(4)] = JSON.parse(all[k]); } catch (err) {} }
    return out_({ ok: true, days });
  }
  if (b.action !== 'usageHit') return out_({ ok: false, error: 'Unknown action' });
  const phone = String(b.phone || ''), screen = String(b.screen || ''), team = String(b.team || ''), device = String(b.device || '');
  if (!/^[a-z0-9]{8,16}$/.test(phone) || !/^[a-z]{2,20}$/.test(screen) || (team && !/^\d{5,25}$/.test(team)) || !/^[A-Za-z ]{0,24}$/.test(device))
    return out_({ ok: false, error: 'Bad hit' });
  const day = Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd'), key = 'use:' + day;
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const raw = P.getProperty(key), d = raw ? JSON.parse(raw) : {};
    if (!raw) {                                         // a new day: drop days older than USE_DAYS
      const cutoff = Utilities.formatDate(new Date(Date.now() - USE_DAYS * 864e5), 'America/New_York', 'yyyy-MM-dd');
      for (const k of P.getKeys()) if (k.indexOf('use:') === 0 && k.slice(4) < cutoff) P.deleteProperty(k);
    }
    const p = d[phone] || (d[phone] = { n: 0, s: {} });
    if (team) p.t = team;
    if (device) p.d = device;
    p.n++; p.s[screen] = (p.s[screen] || 0) + 1; p.l = new Date().toISOString();
    const json = JSON.stringify(d);
    if (json.length > USE_MAX_BYTES) return out_({ ok: false, error: 'Full for today' });
    P.setProperty(key, json);
    return out_({ ok: true });
  } finally { lock.releaseLock(); }
}

function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'Bad request' }); }
  if (String(b.action || '').indexOf('alerts') === 0) return alerts_(b);
  if (String(b.action || '').indexOf('insider') === 0) return insider_(b);
  if (String(b.action || '').indexOf('usage') === 0) return usage_(b);
  if (String(b.action || '').indexOf('chat') === 0) return chat_(b);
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
