#!/usr/bin/env node
// Game-day alerts. Run every 15 minutes in season by the alerts Action. About 90 minutes and again
// about 45 minutes before each NFL kickoff, it checks every team and sends a phone notification to
// owners who signed up in the app (Home → Get alerts):
//   - lineup: an empty starting spot, a starter on bye or not on an NFL team, or a starter who is
//     Out, Doubtful, on IR, PUP or suspended, with the best bench player to swap in;
//   - cap: the team is over the salary cap.
// Phones that picked DR or Ryan (league.json alerts.allTeams) hear about every team.
//
// Sign-ups live in the commish's Apps Script (apps-script.gs); the Action reads them with ALERTS_KEY.
// The notification signing key is worked out from ALERTS_KEY too, so it is the only secret.
//
//   node tools/alerts.mjs                     check and send (needs ALERTS_KEY)
//   node tools/alerts.mjs --public-key        write data/alerts-key.json for the app (needs ALERTS_KEY)
//   node tools/alerts.mjs --dry-run [--now 2026-12-20T16:40:00Z] [--team <uid>|all]
//                                             print what would be sent, as one phone that picked a team
//          [--pretend "Gibbs=Out,Allen=bye"]   (dry runs only) treat players as hurt or on bye, to test the wording
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'league.json'), 'utf8'));
const BASE = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts.json'), 'utf8'));
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const flag = k => process.argv.includes(k);
const SL = 'https://api.sleeper.app/v1', ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';
const get = async u => { const r = await fetch(u); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };
const A = CFG.alerts || {};
const KEY = process.env.ALERTS_KEY || '';
const DRY = flag('--dry-run');
const NOW = arg('--now') ? Date.parse(arg('--now')) : Date.now();
const MIN = 6e4;

// ---- the signing key (VAPID), worked out from ALERTS_KEY so there's only one secret to keep ----
const b64u = b => Buffer.from(b).toString('base64url');
function vapid(){
  const d = crypto.createHash('sha256').update('harveys-league-vapid|' + KEY).digest();
  const ecdh = crypto.createECDH('prime256v1'); ecdh.setPrivateKey(d);
  return {publicKey:b64u(ecdh.getPublicKey()), privateKey:b64u(d)};
}
if (flag('--public-key')){
  if (!KEY) throw new Error('Set ALERTS_KEY first');
  const out = path.join(ROOT, 'data', 'alerts-key.json'), publicKey = vapid().publicKey;
  const was = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')).publicKey : null;
  if (was !== publicKey){ fs.writeFileSync(out, JSON.stringify({publicKey}, null, 2) + '\n'); console.log('Wrote', out); }
  else console.log('Public key unchanged');
  process.exit(0);
}

// ---- the week's games ----
const id = CFG.leagueId;
const [state, league, users, rosters, playersRaw] = await Promise.all([
  get(`${SL}/state/nfl`), get(`${SL}/league/${id}`), get(`${SL}/league/${id}/users`), get(`${SL}/league/${id}/rosters`), get(`${SL}/players/nfl`)]);
const season = +league.season, week = state.display_week || state.week;
const lastWeek = (league.settings.playoff_week_start || 15) + 2;
if (+state.season !== season || state.season_type !== 'regular' || week < 1 || week > lastWeek){
  console.log(`Nothing to check: Sleeper is in ${state.season} ${state.season_type} week ${week}, the league runs weeks 1-${lastWeek} of ${season}.`);
  process.exit(0);
}
const board = await get(`${ESPN}/scoreboard?dates=${season}&seasontype=2&week=${week}`);
const ab = a => ({WSH:'WAS'}[a] || a);
const kickoff = {}, gameName = {};          // NFL team → kickoff time, game label
for (const ev of board.events || []){
  const comp = ev.competitions?.[0]; if (!comp) continue;
  const t = Date.parse(ev.date);
  for (const c of comp.competitors){ kickoff[ab(c.team.abbreviation)] = t; gameName[ab(c.team.abbreviation)] = ev.shortName; }
}
const slots = [...new Set(Object.values(kickoff))].sort((a, b) => a - b);

// a pass is due ~90 minutes before a kickoff (sent between 95 and 50 minutes out) and again ~45
// minutes before (between 50 minutes out and kickoff). Runs come every 15 minutes, sometimes late.
const due = [];
for (const T of slots){
  const m = (T - NOW) / MIN;
  if (m <= 95 && m > 50) due.push({T, pass:90});
  else if (m <= 50 && m > 0) due.push({T, pass:45});
}
if (!due.length && !flag('--force')){ console.log(`No kickoff in the next 95 minutes (week ${week}).`); process.exit(0); }
if (!due.length) due.push({T:slots.find(t => t > NOW) || slots.at(-1), pass:90});

// ---- projections in league scoring, for the bench suggestion ----
const S = league.scoring_settings || {};
const proj = {};
try {
  const rows = await get(`https://api.sleeper.app/projections/nfl/${season}/${week}?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF`);
  for (const r of rows){ const pos = playersRaw[r.player_id]?.position || (/^[A-Z]{2,3}$/.test(r.player_id) ? 'DEF' : '');
    let p = 0; if (pos === 'K' || pos === 'DEF') p = r.stats?.pts_ppr ?? 0;
    else for (const [k, v] of Object.entries(r.stats || {})) if (typeof v === 'number' && S[k] != null) p += S[k] * v;
    proj[r.player_id] = Math.max(0, p); }
} catch (e){ console.log('No projections:', e.message); }

// ---- each team's problems ----
const BAD = {Out:'is Out', Doubtful:'is Doubtful', IR:'is on IR', PUP:'is on the PUP list', Sus:'is suspended', NA:'is not active'};
const PRETEND = DRY && arg('--pretend') ? Object.fromEntries(arg('--pretend').split(',').map(x => x.split('='))) : {};
const info = pid => { const p = playersRaw[pid], f = p && PRETEND[p.last_name];
  if (f) return {name:p.full_name, pos:p.position, team:f === 'bye' ? 'BYE' : p.team, inj:f === 'bye' ? '' : f};
  if (!p) return /^[A-Z]{2,3}$/.test(pid) ? {name:`${pid} D/ST`, pos:'DEF', team:pid, inj:''} : {name:pid, pos:'', team:'', inj:''};
  return {name:p.position === 'DEF' ? `${p.first_name} ${p.last_name}` : (p.full_name || `${p.first_name} ${p.last_name}`),
    pos:p.position || '', team:p.position === 'DEF' ? pid : (p.team || ''), inj:p.injury_status || ''}; };
const SLOT_OK = {QB:['QB'], RB:['RB'], WR:['WR'], TE:['TE'], K:['K'], DEF:['DEF'], FLEX:['RB','WR','TE'], WRRB_FLEX:['RB','WR'], REC_FLEX:['WR','TE'], SUPER_FLEX:['QB','RB','WR','TE']};
const SLOT_NAME = {SUPER_FLEX:'superflex', FLEX:'flex', WRRB_FLEX:'W/R flex', REC_FLEX:'W/T flex'};
const posList = league.roster_positions || [];
const et = t => new Date(t).toLocaleTimeString('en-US', {timeZone:'America/New_York', hour:'numeric', minute:'2-digit'});
const day = t => new Date(t).toLocaleDateString('en-US', {timeZone:'America/New_York', weekday:'short'});
const notStarted = pid => { const k = kickoff[info(pid).team]; return k && k > NOW; };
const healthy = pid => { const x = info(pid); return !BAD[x.inj] && kickoff[x.team]; };

function lineupIssues(r){
  const out = [], starters = r.starters || [], used = new Set(starters);
  const bench = (r.players || []).filter(p => !used.has(p) && !(r.reserve || []).includes(p) && !(r.taxi || []).includes(p));
  const swap = slot => { const ok = SLOT_OK[slot] || [slot];
    const b = bench.filter(p => ok.includes(info(p).pos) && notStarted(p) && healthy(p)).sort((x, y) => (proj[y] || 0) - (proj[x] || 0))[0];
    if (!b) return '';
    used.add(b); bench.splice(bench.indexOf(b), 1);
    return ` Start ${info(b).name}${proj[b] ? ` (${proj[b].toFixed(1)} projected)` : ''}.`; };
  starters.forEach((pid, i) => {
    const slot = posList[i]; if (!slot || slot === 'BN') return;
    if (!pid || pid === '0'){ out.push({key:`empty:${week}:${i}`, slot:null, text:`Your ${SLOT_NAME[slot] || slot} spot is empty.${swap(slot)}`}); return; }
    const x = info(pid), k = kickoff[x.team];
    if (!x.team){ out.push({key:`noteam:${week}:${pid}`, slot:null, text:`${x.name} isn't on an NFL team.${swap(slot)}`}); return; }
    if (!k){ out.push({key:`bye:${week}:${pid}`, slot:null, text:`${x.name} (${x.team}) is on bye.${swap(slot)}`}); return; }
    if (k <= NOW) return;                                       // his game has started: locked
    if (BAD[x.inj]) out.push({key:`inj:${week}:${pid}:${x.inj}`, slot:k, text:`${x.name} ${BAD[x.inj]} (${day(k)} ${et(k)}).${swap(slot)}`});
  });
  return out;
}

// the cap, from the same engine the app runs
let capOver = {};
try {
  globalThis.window = globalThis;
  createRequire(import.meta.url)(path.join(ROOT, 'cap.js'));
  const leagues = [{id, league}];
  while (leagues.at(-1).league.previous_league_id && +leagues.at(-1).league.season > BASE.season){
    const pid = leagues.at(-1).league.previous_league_id; leagues.push({id:pid, league:await get(`${SL}/league/${pid}`)});
  }
  for (const L of leagues) L.txs = (await Promise.all(Array.from({length:19}, (_, w) => get(`${SL}/league/${L.id}/transactions/${w}`).catch(() => [])))).flat();
  const player = pid => { const x = info(pid); return [x.name, x.pos, x.team, x.inj]; };
  const led = await globalThis.Cap.readLedger(CFG.cap).catch(() => ({rows:[]}));
  const cap = globalThis.Cap.build({cfg:CFG, base:BASE, leagues, rosters, users, player, ledger:led.rows, allIds:Object.keys(playersRaw)});
  for (const [rid, t] of Object.entries(cap.teams)) if (t.over > 0) capOver[rid] = {over:t.over, used:t.used[season], limit:cap.limit};
} catch (e){ console.log('Cap check skipped:', e.message); }

const teamName = r => { const u = users.find(x => x.user_id === r.owner_id) || {};
  return ((u.metadata && u.metadata.team_name) || u.display_name || `Team ${r.roster_id}`).trim(); };
const label = r => CFG.cap?.owners?.[r.owner_id]?.tab || teamName(r);
const byUid = Object.fromEntries(rosters.map(r => [r.owner_id, r]));
const issues = {};                          // roster id → {lineup:[...], cap:[...]}
for (const r of rosters){
  const c = capOver[r.roster_id];
  issues[r.roster_id] = {lineup:lineupIssues(r),
    cap:c ? [{key:`cap:${season}:w${week}:${c.over}`, slot:null, text:`You're over the cap by ${c.over} (${c.used} of ${c.limit} years). Cut or trade to get under.`}] : []};
}

// ---- who gets what ----
let phones;
if (DRY){
  const t = arg('--team') || A.allTeams?.[0];
  phones = [{id:'dry-run', team:t === 'all' ? A.allTeams?.[0] : t, lineup:true, cap:true, sent:{}}];
} else {
  if (!KEY || !CFG.cap?.appsScriptUrl) throw new Error('Alerts need ALERTS_KEY and league.json cap.appsScriptUrl');
  const r = await (await fetch(CFG.cap.appsScriptUrl, {method:'POST', headers:{'Content-Type':'text/plain'}, body:JSON.stringify({action:'alertsList', key:KEY})})).json();
  if (!r.ok) throw new Error('Apps Script: ' + r.error);
  phones = r.phones;
}
console.log(`Week ${week}: ${due.map(d => `${d.pass}-minute check for ${day(d.T)} ${et(d.T)}`).join(', ')} · ${phones.length} phone(s)`);

// a warning about a player in a game at this kickoff goes out at both checks; anything else
// (byes, empty spots, injuries in later games, the cap) at most once every 20 hours
const messages = [];
for (const ph of phones){
  const r0 = byUid[ph.team]; if (!r0) continue;
  const all = (A.allTeams || []).includes(ph.team);
  const teams = all ? [r0, ...rosters.filter(r => r !== r0)] : [r0];
  const sent = ph.sent || {}, mark = {}, lines = [];
  for (const r of teams){
    const list = [...(ph.lineup ? issues[r.roster_id].lineup : []), ...(ph.cap ? issues[r.roster_id].cap : [])];
    const keep = list.filter(x => {
      const forThis = due.find(d => x.slot === d.T), k = forThis ? `${x.key}@${forThis.T}:${forThis.pass}` : x.key;
      const last = sent[k] ? Date.parse(sent[k]) : 0;
      if (forThis ? last : NOW - last < 20 * 60 * MIN) return false;
      mark[k] = new Date(NOW).toISOString(); return true;
    });
    if (keep.length) lines.push({r, mine:r === r0, items:keep});
  }
  if (!lines.length) continue;
  const one = lines.length === 1;
  const title = one ? `${lines[0].mine ? '' : label(lines[0].r) + ': '}${lines[0].items.some(x => x.key.startsWith('cap')) && lines[0].items.length === 1 ? 'Cap alert' : 'Lineup alert'} · ${teamName(lines[0].r)}`
    : `Alerts for ${lines.length} teams`;
  const body = one ? lines[0].items.map(x => x.text).join('\n')
    : lines.map(l => `${label(l.r)}: ${l.items.map(x => x.text).join(' ')}`).join('\n');
  messages.push({ph, mark, payload:{title, body:body.slice(0, 900), url:one ? `#mu-${lines[0].r.roster_id}` : '#matchups', tag:`alerts-${week}`}});
}

if (DRY){
  for (const m of messages) console.log(`\n→ ${m.payload.title}\n${m.payload.body}\n(opens ${m.payload.url})`);
  if (!messages.length) console.log('Nothing to send.');
  process.exit(0);
}

const webpush = (await import('web-push')).default;
const v = vapid();
webpush.setVapidDetails(A.subject || 'https://danroche97.github.io/Harvey-s-league/', v.publicKey, v.privateKey);
const sentOut = {}, gone = [];
for (const m of messages){
  try { await webpush.sendNotification(m.ph.sub, JSON.stringify(m.payload), {TTL:3600, urgency:'high'}); sentOut[m.ph.id] = m.mark;
    console.log(`Sent to a ${label(byUid[m.ph.team])} phone: ${m.payload.title}`); }
  catch (e){ if (e.statusCode === 404 || e.statusCode === 410){ gone.push(m.ph.id); console.log('A phone turned alerts off; removing it.'); }
    else console.log(`Couldn't send to a ${label(byUid[m.ph.team])} phone: ${e.statusCode || ''} ${e.body || e.message}`); }
}
if (Object.keys(sentOut).length || gone.length){
  const r = await (await fetch(CFG.cap.appsScriptUrl, {method:'POST', headers:{'Content-Type':'text/plain'}, body:JSON.stringify({action:'alertsSent', key:KEY, sent:sentOut, gone})})).json();
  if (!r.ok) console.log('Could not record what was sent:', r.error);
}
console.log(`${Object.keys(sentOut).length} sent, ${gone.length} removed, ${phones.length - messages.length} had nothing to hear.`);
