#!/usr/bin/env node
// Imports an old copy of the cap sheet (from the sheet's version history) as one cap-history phase.
// The copy must be viewable by anyone with the link.
//
//   NODE_USE_ENV_PROXY=1 node tools/import-cap-sheet.mjs --sheet <link or id> --season 2023 --phase w1
//       [--asof 2023-09-10] [--alias "Mike=793537340185374720"] [--dry-run]
//
// Each team tab looks like: Player | Pos | Age | <season> | <season+1> ... | with a "Total" row.
// "+" after a name marks an extension. The column for --season gives the years left that season.
// Tabs are matched to owners by league.json (cap owner tabs, then formerOwners); use --alias for
// any other tab name (repeatable). Unmatched tabs are listed and skipped.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PHASES, saveSnapshot } from './cap-history-lib.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'league.json'), 'utf8'));
const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const sheet = (opt('--sheet') || '').match(/[-\w]{25,}/)?.[0], season = +opt('--season'), phase = opt('--phase');
if (!sheet || !season || !PHASES.includes(phase)){
  console.error(`Usage: --sheet <link or id> --season <year> --phase <${PHASES.join('|')}> [--asof YYYY-MM-DD] [--alias Tab=uid]`); process.exit(1);
}
const alias = {}; args.forEach((a, i) => { if (a === '--alias'){ const [t, u] = args[i + 1].split('='); alias[t.trim().toLowerCase()] = u.trim(); } });

const text = async u => { const r = await fetch(u); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.text(); };
const unesc = s => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').trim();
const grid = html => [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(r => [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => unesc(c[1])));

// owners: tab label → uid
const owners = {};
for (const [uid, o] of Object.entries(CFG.cap.owners)) owners[o.tab.toLowerCase()] = uid;
for (const [uid, name] of Object.entries(CFG.formerOwners || {})) owners[String(name).toLowerCase()] = uid;
Object.assign(owners, alias);
const label = uid => CFG.cap.owners[uid]?.tab || CFG.formerOwners?.[uid] || uid;

// players: name → pid (prefer a matching position)
const playersRaw = await (await fetch('https://api.sleeper.app/v1/players/nfl')).json();
const norm = s => String(s || '').toLowerCase().replace(/\+/g, '').replace(/[.'’\-]/g, '').replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '').replace(/\s+/g, ' ').trim();
const byName = {};
for (const [pid, p] of Object.entries(playersRaw)){
  const names = p.position === 'DEF' ? [p.last_name, `${p.first_name} ${p.last_name}`, pid] : [p.full_name || `${p.first_name} ${p.last_name}`];
  for (const n of names) (byName[norm(n)] ||= []).push(pid);
}
const fuzzy = [];
const POSMAP = {DST:'DEF', 'D/ST':'DEF', DEF:'DEF'};
const NICK = {bucs:'TB', niners:'SF', pats:'NE', jags:'JAX', commies:'WAS', commanders:'WAS', 'football team':'WAS', washington:'WAS'};
const FIRST = {matt:'matthew', mike:'michael', derek:'derrick', chris:'christopher', josh:'joshua', ken:'kenneth', ad:'adonai', aj:'aj', pat:'pat'};
const grams = s => { const g = new Map(); for (let i = 0; i < s.length - 1; i++){ const k = s.slice(i, i + 2); g.set(k, (g.get(k) || 0) + 1); } return g; };
const dice = (a, b) => { const A = grams(a), B = grams(b); let n = 0; for (const [k, v] of A) n += Math.min(v, B.get(k) || 0); return 2 * n / Math.max(1, a.length - 1 + b.length - 1); };
const findPid = (name, pos) => {
  const want = POSMAP[pos] || pos, n = norm(name);
  if (want === 'DEF' && NICK[n]){ fuzzy.push(`${name} → ${NICK[n]} D/ST`); return NICK[n]; }
  const pick = c => c.length <= 1 ? c[0] || null
    : c.find(id => playersRaw[id].position === want && playersRaw[id].team) || c.find(id => playersRaw[id].position === want) || c[0];
  let c = byName[n] || [];
  if (!c.length){ const [f, ...rest] = n.split(' '); if (FIRST[f]) c = byName[[FIRST[f], ...rest].join(' ')] || []; }
  if (c.length) return pick(c);
  // typos: closest name at the same position
  let best = null, score = 0;
  for (const [nm, ids] of Object.entries(byName)) for (const id of ids){
    if (want && playersRaw[id].position !== want) continue;
    const d = dice(n, nm); if (d > score){ score = d; best = id; }
  }
  if (score >= 0.7){ fuzzy.push(`${name} → ${playersRaw[best].full_name || best}`); return best; }
  return null;
};

// tabs
const home = await text(`https://docs.google.com/spreadsheets/d/${sheet}/htmlview`);
const tabs = [...home.matchAll(/\{name: "([^"]*)"[^}]*?gid: "(\d+)"/g)].map(m => ({name:unesc(m[1]), gid:m[2]}));
if (!tabs.length){ console.error('No tabs found. Is the copy shared as "anyone with the link can view"?'); process.exit(1); }

const teams = [], skipped = [], unknownPlayers = [];
for (const tab of tabs){
  const g = grid(await text(`https://docs.google.com/spreadsheets/d/${sheet}/htmlview/sheet?headers=false&gid=${tab.gid}`));
  const hi = g.findIndex(r => r.some(c => /^player$/i.test(c)));
  if (hi < 0) continue;                                     // not a team tab
  const head = g[hi], cName = head.findIndex(c => /^player$/i.test(c)), cPos = head.findIndex(c => /^pos/i.test(c));
  const cYr = head.findIndex(c => +c === season);
  if (!g.slice(hi + 1).some(r => /^total/i.test(r[cName] || ''))) continue;   // team tabs end in a Total row
  const uid = owners[tab.name.trim().toLowerCase()];
  if (!uid || cYr < 0){ skipped.push(`${tab.name}${!uid ? ' (no owner match, use --alias)' : ` (no ${season} column)`}`); continue; }
  const players = []; let total = null;
  for (const r of g.slice(hi + 1)){
    const name = r[cName] || '';
    if (/^total/i.test(name)){ total = +r[cYr] || null; break; }
    if (!name) continue;
    const yrs = parseInt(r[cYr]); if (!(yrs > 0)) continue;  // FA, blank or 0: no contract this season
    const pos = POSMAP[r[cPos]] || r[cPos] || '', pid = findPid(name.replace(/\+/g, ''), r[cPos]);
    if (!pid) unknownPlayers.push(`${tab.name}: ${name}`);
    players.push([pid, name.replace(/\s*\+\s*$/, '').trim(), pos, yrs, /\+\s*$/.test(name) ? 1 : 0, 0]);
  }
  const sum = players.reduce((a, p) => a + p[3], 0);
  teams.push({uid, tab:label(uid), used:sum, over:Math.max(0, sum - CFG.cap.limit),
    players:players.sort((a, b) => b[3] - a[3] || a[1].localeCompare(b[1])), dead:[], sheetTab:tab.name, ...(total != null && total !== sum ? {note:`sheet total ${total}, rows add to ${sum}`} : {})});
}

console.log(`${teams.length} team tabs read: ${teams.map(t => `${t.sheetTab}→${t.tab} ${t.used}`).join(', ')}`);
if (skipped.length) console.log(`Skipped: ${skipped.join('; ')}`);
if (fuzzy.length) console.log(`Matched by spelling (check these): ${[...new Set(fuzzy)].join('; ')}`);
if (unknownPlayers.length) console.log(`No Sleeper match (saved by name only): ${unknownPlayers.join('; ')}`);
for (const t of teams) if (t.note) console.log(`Note ${t.tab}: ${t.note} (using the rows)`);
const snap = {asOf:opt('--asof') || null, source:'sheet', sheet, limit:CFG.cap.limit, teams:teams.sort((a, b) => a.tab.localeCompare(b.tab))};
if (args.includes('--dry-run')){ console.log('[dry run] nothing saved'); process.exit(0); }
console.log(saveSnapshot(ROOT, season, phase, snap, {force:true}));
