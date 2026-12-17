#!/usr/bin/env node
// Imports the pick 'em sheet into pickem/data/<season>.json (lines, picks, mortal locks,
// the sheet's own totals) and adds real kickoffs and final scores from ESPN.
//
//   NODE_USE_ENV_PROXY=1 node pickem/tools/import-sheet.mjs [--season 2026]
//
// Run it again whenever you want the app's stored copy refreshed. The live app reads current
// weeks straight from the sheet through the Apps Script; this file is the season archive and the
// fallback when the script isn't set up.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tabs, tab, readWeek } from './sheet-lib.mjs';
import S from '../scoring.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const season = +(opt('--season') || CFG.season), sheet = CFG.sheetId;
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';

const list = await tabs(sheet);
const out = {season, sheetId: sheet, imported: new Date().toISOString(), names: [], weeks: [], survivor: null, standings: null};

for (const t of list){
  const m = t.name.match(/^week\s*(\d+)$/i);
  if (!m) continue;
  const w = +m[1], wk = readWeek(await tab(sheet, t.gid));
  if (!out.names.length) out.names = wk.names;
  const ev = await fetch(`${ESPN}/scoreboard?dates=${season}&seasontype=2&week=${w}`).then(r => r.json()).catch(() => ({events: []}));
  const espn = (ev.events || []).map(e => {
    const c = e.competitions[0], a = c.competitors.find(x => x.homeAway === 'away'), h = c.competitors.find(x => x.homeAway === 'home');
    return {id: e.id, kickoff: e.date, away: S.team(a.team.abbreviation), home: S.team(h.team.abbreviation),
      awayScore: c.status.type.completed ? +a.score : null, homeScore: c.status.type.completed ? +h.score : null};
  });
  const games = wk.games.map(g => {
    const away = S.team(g.away), home = S.team(g.home), L = S.parseLine(g.lineText) || {fav: null, line: null};
    const e = espn.find(x => x.away === away && x.home === home) || espn.find(x => (x.away === home && x.home === away));
    return {...g, away, home, fav: L.fav, line: L.line, espnId: e?.id || null, kickoff: e?.kickoff || null,
      awayScore: e ? (e.away === away ? e.awayScore : e.homeScore) : null, homeScore: e ? (e.away === away ? e.homeScore : e.awayScore) : null};
  });
  // Early picks stay private: the archive never holds a pick for a game that hasn't kicked off.
  const now = Date.now();
  for (const n of Object.keys(wk.picks)) wk.picks[n] = wk.picks[n].map((p, i) =>
    games[i].kickoff && Date.parse(games[i].kickoff) > now && p.text ? {text: '', lock: false, mark: null} : p);
  out.weeks.push({week: w, games, picks: wk.picks, sheet: wk.sheet});
}

// Survivor tab (kept as a record)
const sv = list.find(t => /survivor/i.test(t.name));
if (sv){
  const g = await tab(sheet, sv.gid), hi = g.findIndex(r => r.filter(c => out.names.includes(c.v)).length >= 5);
  const cols = g[hi].map((c, i) => [i, c.v]).filter(([, v]) => out.names.includes(v));
  out.survivor = {weeks: g.slice(hi + 1).filter(r => /^week\s*\d+/i.test(r[0]?.v || '')).map(r => ({
    week: +r[0].v.match(/\d+/)[0], picks: Object.fromEntries(cols.map(([i, n]) => [n, r[i]?.v || '']))}))};
}

// Standings tab: sheet totals and the preseason playoff picks
const st = list.find(t => /standings/i.test(t.name));
if (st){
  const g = await tab(sheet, st.gid), hi = g.findIndex(r => r.filter(c => out.names.includes(c.v)).length >= 5);
  const cols = g[hi].map((c, i) => [i, c.v]).filter(([i, v]) => out.names.includes(v) && i < 12);
  const row = re => { const r = g.find(rr => re.test(rr[0]?.v || '')); return r ? Object.fromEntries(cols.map(([i, n]) => [n, r[i]?.v || ''])) : {}; };
  const pcols = g[hi].map((c, i) => [i, c.v]).filter(([i, v]) => out.names.includes(v) && i > 12);
  const spots = [];
  let conf = 'AFC';
  for (const r of g){
    const label = r[12]?.v || '';
    if (/^(AFC|NFC)$/.test(label)) conf = label;
    if (/^(AFC|NFC) (East|North|South|West)$|^wild ?card$/i.test(label))
      spots.push({conf, spot: /wild/i.test(label) ? 'Wild Card' : label, picks: Object.fromEntries(pcols.map(([i, n]) => [n, S.team(r[i]?.v || '')]))});
  }
  out.standings = {weekly: Object.fromEntries(g.filter(r => /^week\s*\d+$/i.test(r[0]?.v || '')).map(r => [+r[0].v.match(/\d+/)[0], Object.fromEntries(cols.map(([i, n]) => [n, r[i]?.v || '']))])),
    total: row(/^total points/i), lockRecord: row(/^mortal lock record/i), lockPoints: row(/^points won on mortals/i), playoffPicks: spots};
}

const file = path.join(ROOT, 'data', `${season}.json`);
fs.writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
console.log(`Wrote ${path.relative(process.cwd(), file)}: ${out.weeks.length} weeks, ${out.names.length} players (${out.names.join(', ')})`);
