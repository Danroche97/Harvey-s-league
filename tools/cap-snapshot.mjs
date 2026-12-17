#!/usr/bin/env node
// Saves a copy of the salary cap as it stands right now into data/cap-history/<season>.json,
// under the phase of the year: predraft, postdraft, or w1..w17. Run daily by the history Action.
//
// Each phase is overwritten every day until the next phase starts, so its last copy is how the cap
// stood at the end of that phase (wN = end of week N, after that week's waivers and trades).
// A phase is never overwritten once a later one exists, and imported copies (source "sheet")
// are never overwritten by this script.
//
//   NODE_USE_ENV_PROXY=1 node tools/cap-snapshot.mjs [--phase w5] [--dry-run]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { PHASES, saveSnapshot } from './cap-history-lib.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'league.json'), 'utf8'));
const BASE = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts.json'), 'utf8'));
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const S = 'https://api.sleeper.app/v1';
const get = async u => { const r = await fetch(S + u); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };

// cap.js is the same engine the app runs in the browser
globalThis.window = globalThis;
createRequire(import.meta.url)(path.join(ROOT, 'cap.js'));
const Cap = globalThis.Cap;

const id = CFG.leagueId;
const [state, league, users, rosters, drafts, playersRaw] = await Promise.all([
  get('/state/nfl'), get(`/league/${id}`), get(`/league/${id}/users`), get(`/league/${id}/rosters`), get(`/league/${id}/drafts`), get('/players/nfl')]);
const season = +league.season;

// which phase of the year is it?
function phaseNow(){
  if (+state.season > season && state.season_type !== 'off')
    return {skip:`Sleeper is in the ${state.season} season but league.json still points at the ${season} league. Update leagueId.`};
  const draft = drafts.find(d => +d.season === season) || drafts[0];
  if (!draft || draft.status !== 'complete') return {phase:'predraft'};
  const inSeason = +state.season === season && ['regular', 'post'].includes(state.season_type) && state.week >= 1;
  if (!inSeason) return +state.season > season || (league.settings.last_scored_leg || 0) >= 17 ? {phase:'w17', late:true} : {phase:'postdraft'};
  return {phase:'w' + Math.min(17, state.week)};
}
const forced = arg('--phase');
const ph = forced ? {phase:forced} : phaseNow();
if (ph.skip){ console.log(ph.skip); process.exit(0); }
if (!PHASES.includes(ph.phase)){ console.error(`Unknown phase ${ph.phase}. Use one of: ${PHASES.join(', ')}`); process.exit(1); }

// the same inputs the app gives the engine
const leagues = [{id, league}];
while (leagues.at(-1).league.previous_league_id && +leagues.at(-1).league.season > BASE.season){
  const pid = leagues.at(-1).league.previous_league_id; leagues.push({id:pid, league:await get(`/league/${pid}`)});
}
for (const L of leagues) L.txs = (await Promise.all(Array.from({length:19}, (_, w) => get(`/league/${L.id}/transactions/${w}`).catch(() => [])))).flat();
const player = pid => { const p = playersRaw[pid];
  return p ? [p.position === 'DEF' ? `${p.first_name} ${p.last_name}` : (p.full_name || `${p.first_name} ${p.last_name}`), p.position || '', p.team || '', '']
    : /^[A-Z]{2,3}$/.test(pid) ? [pid + ' D/ST', 'DEF', pid, ''] : [pid, '', '', '']; };
const led = await Cap.readLedger(CFG.cap).catch(() => ({rows:[], via:'none'}));
const cap = Cap.build({cfg:CFG, base:BASE, leagues, rosters, users, player, ledger:led.rows, allIds:Object.keys(playersRaw)});

const uidOfRid = Object.fromEntries(rosters.map(r => [r.roster_id, r.owner_id]));
const teams = Object.entries(cap.teams).map(([rid, t]) => ({
  uid:uidOfRid[rid], tab:t.tab, used:t.used[season], over:t.over,
  players:t.rows.map(x => { const [name, pos] = player(x.pid); return [x.pid, name, pos, x.y[season], x.ext ? 1 : 0, x.ir ? 1 : 0]; })
    .sort((a, b) => b[3] - a[3] || a[1].localeCompare(b[1])),
  dead:t.dead.map(d => [d.pid || null, d.pid ? player(d.pid)[0] : (d.note || 'Dead cap'), d.y[season]]).filter(d => d[2] > 0),
})).sort((a, b) => a.tab.localeCompare(b.tab));

const snap = {asOf:new Date().toISOString(), source:'sleeper', limit:cap.limit, ledger:led.via, teams};
if (process.argv.includes('--dry-run')){
  console.log(`[dry run] ${season} ${ph.phase}: ${teams.map(t => `${t.tab} ${t.used}`).join(', ')}`); process.exit(0);
}
console.log(saveSnapshot(ROOT, season, ph.phase, snap, {force:!!forced, onlyIfMissing:!!ph.late}));
