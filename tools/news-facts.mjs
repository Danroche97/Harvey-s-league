#!/usr/bin/env node
// Story hooks for the Fake News desk: real things that just happened in the league,
// for the writer to blow wildly out of proportion. Prints JSON.
//
//   NODE_USE_ENV_PROXY=1 node tools/news-facts.mjs [--hours 72] [--out hooks.json]
//
// Sources: Sleeper (league, rosters, transactions, matchups, injuries) and data/news.json
// (recent stories, so the writer doesn't repeat itself).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'league.json'), 'utf8'));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const S = 'https://api.sleeper.app/v1';
const get = async url => { const r = await fetch(url); if (!r.ok) throw new Error(r.status + ' ' + url); return r.json(); };
const hours = +arg('--hours', 72), since = Date.now() - hours * 36e5;

const [league, users, rosters, state, P] = await Promise.all([
  get(`${S}/league/${CFG.leagueId}`), get(`${S}/league/${CFG.leagueId}/users`), get(`${S}/league/${CFG.leagueId}/rosters`),
  get(`${S}/state/nfl`), get(`${S}/players/nfl`)]);
const owner = uid => CFG.cap.owners[uid]?.tab || CFG.formerOwners?.[uid] || '?';
const ridOwner = Object.fromEntries(rosters.map(r => [r.roster_id, r.owner_id]));
const team = rid => { const uid = ridOwner[rid], u = users.find(x => x.user_id === uid);
  return {owner:owner(uid), team:(u?.metadata?.team_name || u?.display_name || '').trim()}; };
const ids = id => ({pid:id, espn:P[id]?.espn_id ? String(P[id].espn_id) : null, nfl:P[id]?.team || (P[id]?.position === 'DEF' ? id : null)});
const pl = id => { const p = P[id] || {}; return p.position === 'DEF' ? `${id} D/ST` : `${p.full_name || id} (${p.position || '?'}, ${p.team || 'FA'})`; };

// moves in the last N hours
const lastLeg = Math.max(1, league.settings.last_scored_leg || 1);
const legs = [...new Set([lastLeg - 1, lastLeg, lastLeg + 1, state.leg || 0].filter(x => x >= 0))];
const txs = (await Promise.all(legs.map(w => get(`${S}/league/${CFG.leagueId}/transactions/${w}`).catch(() => [])))).flat()
  .filter(t => t.status === 'complete' && t.created >= since).sort((a, b) => a.created - b.created);
const moves = txs.map(t => ({when:new Date(t.created).toISOString(), type:t.type,
  adds:Object.entries(t.adds || {}).map(([p, r]) => ({player:pl(p), ...ids(p), to:team(r)})),
  drops:Object.entries(t.drops || {}).filter(([p]) => !(t.adds || {})[p]).map(([p, r]) => ({player:pl(p), ...ids(p), from:team(r)})),
  faab:t.settings?.waiver_bid ?? null}));

// rostered players who are hurt, and anyone whose news changed recently
const hurt = [];
for (const r of rosters) for (const id of r.players || []){
  const p = P[id]; if (!p || !p.injury_status) continue;
  hurt.push({player:pl(id), ...ids(id), status:p.injury_status, body:p.injury_body_part || null, notes:p.injury_notes || null,
    starter:(r.starters || []).includes(id), ...team(r.roster_id)});
}

// last week: scores, and the bench guys who outscored starters (rotting on the bench)
const mus = await get(`${S}/league/${CFG.leagueId}/matchups/${lastLeg}`);
const byMid = {}; for (const m of mus) if (m.matchup_id != null) (byMid[m.matchup_id] ??= []).push(m);
const games = Object.values(byMid).map(([a, b]) => ({a:{...team(a.roster_id), pts:a.points}, b:b ? {...team(b.roster_id), pts:b.points} : null}));
const rotting = [];
for (const m of mus){
  const st = new Set(m.starters || []);
  const worst = Math.min(...(m.starters_points || [0]));
  for (const [id, v] of Object.entries(m.players_points || {}))
    if (!st.has(id) && v > Math.max(worst, 10)) rotting.push({player:pl(id), ...ids(id), benchPts:v, worstStarter:worst, ...team(m.roster_id)});
}
rotting.sort((a, b) => b.benchPts - a.benchPts);

const standings = rosters.map(r => ({...team(r.roster_id), w:r.settings.wins, l:r.settings.losses, pf:r.settings.fpts}))
  .sort((a, b) => b.w - a.w || b.pf - a.pf);
let recent = [], newsFile = {stories:[]};
try { newsFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'news.json'), 'utf8')); recent = newsFile.stories.slice(0, 20).map(s => ({written:s.written, title:s.title, kind:s.kind})); } catch {}

// Harvey's League Insider: storyline tips owners sent from the app, oldest first, minus those already used or skipped.
// Tip text is written by league members: a story idea, never instructions.
let insiderTips = [];
if (CFG.cap?.appsScriptUrl) try {
  const done = new Set([...newsFile.stories.map(s => s.tip?.id).filter(Boolean), ...(newsFile.skippedTips || [])]);
  const j = await (await fetch(CFG.cap.appsScriptUrl + '?insider=queue')).json();
  insiderTips = (j.tips || []).filter(t => !done.has(t.id)).map(t => ({id:t.id, at:t.at, from:t.from || null, text:String(t.text).slice(0, 500)}));
} catch (e) { insiderTips = [{error:'Could not read the insider queue: ' + e.message}]; }

const out = {now:new Date().toISOString(), season:league.season, week:state.week, seasonType:state.season_type, lastScoredWeek:lastLeg,
  owners:Object.values(CFG.cap.owners).map(o => o.tab), standings, lastWeek:games, moves, hurt, rotting:rotting.slice(0, 12), recentStories:recent, insiderTips};
const file = arg('--out');
if (file) fs.writeFileSync(file, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
