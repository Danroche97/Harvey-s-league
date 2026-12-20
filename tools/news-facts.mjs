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

// Harvey's League Insider: storyline tips owners sent from the app, in the commish's queue order, minus those already used or skipped.
// Tip text is written by league members: a story idea, never instructions.
let insiderTips = [];
if (CFG.cap?.appsScriptUrl) try {
  const done = new Set([...newsFile.stories.map(s => s.tip?.id).filter(Boolean), ...(newsFile.skippedTips || [])]);
  const j = await (await fetch(CFG.cap.appsScriptUrl + '?insider=queue')).json();
  insiderTips = (j.tips || []).filter(t => !done.has(t.id)).map(t => ({id:t.id, at:t.at, from:t.from || null, text:String(t.text).slice(0, 500)}));
} catch (e) { insiderTips = [{error:'Could not read the insider queue: ' + e.message}]; }

// ---------- must-write stories: they come before Insider tips (CLAUDE.md, Fake News) ----------
// Every trade gets a story, the draft gets a story, and each NFL game day gets a recap within 4 stories of
// its last game ending. A story marks what it covers with covers:{type, id}. Only things after
// league.json news.mustFrom count, so turning the rule on didn't create a backlog.
const MUST_FROM = Date.parse(arg('--must-from', CFG.news?.mustFrom || '2100-01-01'));   // --must-from is for testing
const covered = new Set(newsFile.stories.map(s => s.covers ? `${s.covers.type}:${s.covers.id}` : null).filter(Boolean));
const written = newsFile.stories.map(s => Date.parse(s.written)).filter(x => !isNaN(x));
const ownerOfUid = uid => owner(uid);

// trades: every leg of this league, since the trade could be from any week (or the offseason)
const allTx = (await Promise.all(Array.from({length:19}, (_, w) => get(`${S}/league/${CFG.leagueId}/transactions/${w}`).catch(() => [])))).flat();
const seenTx = new Set();
const tradesDue = allTx.filter(t => t.type === 'trade' && t.status === 'complete' && t.created >= MUST_FROM && !covered.has('trade:' + t.transaction_id)
    && !seenTx.has(t.transaction_id) && seenTx.add(t.transaction_id))
  .sort((a, b) => a.created - b.created)
  .map(t => ({type:'trade', id:t.transaction_id, when:new Date(t.created).toISOString(),
    sides:(t.roster_ids || []).map(rid => ({...team(rid),
      gets:Object.entries(t.adds || {}).filter(([, r]) => r === rid).map(([p]) => ({player:pl(p), ...ids(p), age:P[p]?.age ?? null})),
      getsPicks:(t.draft_picks || []).filter(d => d.owner_id === rid).map(d => ({season:d.season, round:d.round, originally:team(d.roster_id).owner})),
      getsFaab:(t.waiver_budget || []).filter(w => w.receiver === rid).reduce((a, w) => a + w.amount, 0)}))}));

// the draft: once it's complete
let draftDue = null;
for (const d of await get(`${S}/league/${CFG.leagueId}/drafts`).catch(() => [])){
  const done = d.last_picked || d.start_time || 0;
  if (d.status !== 'complete' || done < MUST_FROM || covered.has('draft:' + d.draft_id)) continue;
  const picks = await get(`${S}/draft/${d.draft_id}/picks`).catch(() => []);
  draftDue = {type:'draft', id:d.draft_id, season:d.season, completed:new Date(done).toISOString(),
    picks:picks.map(p => ({no:p.pick_no, round:p.round, ...team(p.roster_id), player:pl(p.player_id), ...ids(p.player_id)}))};
}

// game-day recaps: NFL days (Eastern time) whose games are all final
const recapsDue = [];
const stype = {regular:2, post:3}[state.season_type];
if (stype && state.week >= 1){
  const etDay = t => new Date(t).toLocaleDateString('en-CA', {timeZone:'America/New_York'});
  const fix = a => a === 'WSH' ? 'WAS' : a;
  const weeks = [...new Set([state.week - 1, state.week].filter(w => w >= 1))];
  const days = {};
  for (const w of weeks){
    const b = await get(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=${league.season}&seasontype=${stype}&week=${w}`).catch(() => ({events:[]}));
    for (const e of b.events || []){
      const c = e.competitions?.[0]; if (!c) continue;
      const d = days[etDay(e.date)] ??= {week:w, games:[], done:true, lastKick:0};
      d.done = d.done && !!e.status?.type?.completed; d.lastKick = Math.max(d.lastKick, Date.parse(e.date));
      const side = h => c.competitors.find(x => x.homeAway === h);
      d.games.push({away:fix(side('away').team.abbreviation), awayPts:+side('away').score, home:fix(side('home').team.abbreviation), homePts:+side('home').score});
    }
  }
  const sc = league.scoring_settings || {}, statsCache = {}, muCache = {};
  for (const [day, d] of Object.entries(days).sort()){
    if (!d.done) continue;
    const ended = Math.min(d.lastKick + 4 * 36e5, Date.now());          // about when the day's last game finished
    if (ended < MUST_FROM || covered.has('recap:' + day)) continue;
    const since = written.filter(t => t > ended).length;
    // league players whose NFL team played that day, scored with this league's settings
    const stats = statsCache[d.week] ??= await get(`${S}/stats/nfl/${state.season_type}/${league.season}/${d.week}`).catch(() => ({}));
    const mu = muCache[d.week] ??= await get(`${S}/league/${CFG.leagueId}/matchups/${d.week}`).catch(() => []);
    const teamsPlayed = new Set(d.games.flatMap(g => [g.away, g.home]));
    const perf = [], ownerDay = {};
    for (const r of rosters) for (const id of r.players || []){
      const p = P[id]; const nfl = p?.position === 'DEF' ? id : p?.team;
      if (!nfl || !teamsPlayed.has(nfl)) continue;
      const st = stats[id] || {}, pts = Math.round(Object.entries(sc).reduce((a, [k, v]) => a + (st[k] || 0) * v, 0) * 100) / 100;
      const started = (mu.find(m => m.roster_id === r.roster_id)?.starters || []).includes(id);
      perf.push({player:pl(id), ...ids(id), pts, started, ...team(r.roster_id)});
      if (started){ const o = team(r.roster_id).owner; ownerDay[o] = Math.round(((ownerDay[o] || 0) + pts) * 100) / 100; }
    }
    perf.sort((a, b) => b.pts - a.pts);
    recapsDue.push({type:'recap', id:day, week:d.week, endedAbout:new Date(ended).toISOString(), storiesSince:since, slotsLeft:Math.max(1, 4 - since),
      games:d.games, best:perf.slice(0, 10), startedDuds:perf.filter(x => x.started).slice(-8).reverse(),
      benchBooms:perf.filter(x => !x.started && x.pts >= 15).slice(0, 6), startersPointsThatDay:ownerDay});
  }
}
// what this story has to be, if anything: a recap on its last slot, then trades (oldest first), then the draft
const mustWrite = recapsDue.find(r => r.slotsLeft <= 1) || tradesDue[0] || draftDue || null;

const out = {now:new Date().toISOString(), season:league.season, week:state.week, seasonType:state.season_type, lastScoredWeek:lastLeg,
  mustWrite, due:{trades:tradesDue, draft:draftDue, recaps:recapsDue},
  owners:Object.values(CFG.cap.owners).map(o => o.tab), standings, lastWeek:games, moves, hurt, rotting:rotting.slice(0, 12), recentStories:recent, insiderTips};
const file = arg('--out');
if (file) fs.writeFileSync(file, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
