// Builds data/history.json: every season of the league, all-time records, head-to-head games,
// start/sit grades and the trade archive. Past seasons never change, so phones read one file
// instead of making hundreds of Sleeper requests.
//   node tools/build-history.mjs
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'league.json'), 'utf8'));
const API = 'https://api.sleeper.app/v1';

async function get(p, tries = 4){
  for (let i = 0; ; i++){
    try { const r = await fetch(API + p); if (r.ok) return r.json(); if (r.status === 404) return null; throw new Error(r.status); }
    catch (e){ if (i >= tries) throw new Error(`${p}: ${e.message}`); await new Promise(r => setTimeout(r, 500 * 2 ** i)); }
  }
}
async function pool(items, n, fn){ const out = []; let i = 0;
  await Promise.all(Array.from({length:n}, async () => { while (i < items.length){ const k = i++; out[k] = await fn(items[k], k); } })); return out; }
const r2 = x => Math.round(x * 100) / 100;

/* ---------- best possible lineup, for start/sit grades ---------- */
const ELIG = {QB:['QB'], RB:['RB'], WR:['WR'], TE:['TE'], K:['K'], DEF:['DEF'],
  FLEX:['RB','WR','TE'], WRRB_FLEX:['RB','WR'], REC_FLEX:['WR','TE'], SUPER_FLEX:['QB','RB','WR','TE']};
// Fixed slots take the best at their position, then the flexes take the best left, narrowest flex first.
// Ties go to the player the manager actually started, so nobody is marked down for a coin flip.
function bestLineup(slots, pool){
  const order = slots.map((s, i) => [s, i]).filter(([s]) => ELIG[s]).sort((a, b) => ELIG[a[0]].length - ELIG[b[0]].length);
  const left = pool.slice().sort((a, b) => b.pts - a.pts || b.started - a.started);
  const chosen = [];
  for (const [s] of order){
    const k = left.findIndex(p => ELIG[s].includes(p.pos));
    if (k >= 0) chosen.push(left.splice(k, 1)[0]);
  }
  return chosen;
}

/* ---------- main ---------- */
const playersRaw = await get('/players/nfl');
const P = id => { const x = playersRaw[id]; return x ? {name:x.full_name || `${x.first_name} ${x.last_name}`, pos:x.position || (x.fantasy_positions||[])[0] || '', team:x.team || 'FA', born:x.birth_date || null}
  : /^[A-Z]{2,3}$/.test(id) ? {name:id+' D/ST', pos:'DEF', team:id, born:null} : {name:'Player '+id, pos:'', team:'', born:null}; };

const state = await get('/state/nfl');
const chain = []; for (let id = cfg.leagueId; id && id !== '0';){ const L = await get('/league/' + id); chain.push(L); id = L.previous_league_id; }
chain.reverse();                                    // oldest first

const owners = {}, seasons = [], games = [], weekly = {}, rosterAt = {}, trades = [];
for (const L of chain){
  const S = +L.season, st = L.settings, id = L.league_id, poStart = st.playoff_week_start || 15;
  const [users, rosters, wb, lb] = await Promise.all([get(`/league/${id}/users`), get(`/league/${id}/rosters`),
    get(`/league/${id}/winners_bracket`), get(`/league/${id}/losers_bracket`)]);
  const current = L.league_id === cfg.leagueId;
  // weeks that are finished: everything for past seasons, up to last week for this one
  const lastDone = current ? Math.min(st.last_scored_leg || 0, (state.season === L.season ? (state.week || 1) - 1 : 18)) : (st.last_scored_leg || 17);
  const weeks = Array.from({length: lastDone}, (_, i) => i + 1);
  const mups = await pool(weeks, 6, w => get(`/league/${id}/matchups/${w}`));
  const txs = (await pool(Array.from({length: 19}, (_, i) => i), 6, w => get(`/league/${id}/transactions/${w}`))).flat().filter(Boolean);

  const uidOf = Object.fromEntries(rosters.map(r => [r.roster_id, r.owner_id]));
  for (const u of users){
    const o = owners[u.user_id] ??= {uid:u.user_id, seasons:{}};
    o.name = u.display_name; o.avatar = u.avatar || o.avatar || null;
    o.seasons[S] = {team:(u.metadata?.team_name || u.display_name).trim()};
  }
  const T = {};
  for (const r of rosters) T[r.roster_id] = {uid:r.owner_id, rid:r.roster_id, w:0, l:0, t:0, mw:0, ml:0, pf:0, pa:0,
    ss:{correct:0, slots:0, lost:0, weeks:0}};

  // games, median games, start/sit
  mups.forEach((list, i) => {
    const wk = i + 1; if (!list?.length) return;
    const reg = wk < poStart;
    weekly[`${S}-${wk}`] = list.map(m => ({rid:m.roster_id, uid:uidOf[m.roster_id], players:m.players || [], pp:m.players_points || {}, starters:m.starters || [], sp:m.starters_points || [], pts:m.points || 0}));
    for (const m of list) rosterAt[`${S}-${wk}-${m.roster_id}`] = m.players || [];
    const by = {}; for (const m of list) if (m.matchup_id != null) (by[m.matchup_id] ??= []).push(m);
    for (const [a, b] of Object.values(by)){
      if (!a || !b) continue;
      games.push([S, wk, uidOf[a.roster_id], r2(a.points), uidOf[b.roster_id], r2(b.points), reg ? 0 : 1]);
      if (!reg) continue;
      const A = T[a.roster_id], B = T[b.roster_id];
      A.pf += a.points; A.pa += b.points; B.pf += b.points; B.pa += a.points;
      if (a.points > b.points){ A.w++; B.l++; } else if (b.points > a.points){ B.w++; A.l++; } else { A.t++; B.t++; }
    }
    if (reg && st.league_average_match){
      const sc = list.map(m => m.points || 0).sort((x, y) => y - x), half = Math.floor(sc.length / 2);
      const cut = (sc[half - 1] + sc[half]) / 2;
      for (const m of list){ if (m.points > cut) T[m.roster_id].mw++; else if (m.points < cut) T[m.roster_id].ml++; }
    }
    if (reg) for (const m of list){
      const slots = L.roster_positions.filter(s => s !== 'BN' && s !== 'IR' && s !== 'TAXI');
      const started = new Set((m.starters || []).filter(x => x && x !== '0'));
      const poolP = (m.players || []).filter(p => !(m.reserve || []).includes(p)).map(p => ({id:p, pos:P(p).pos, pts:m.players_points?.[p] || 0, started:started.has(p) ? 1 : 0}));
      const best = bestLineup(slots, poolP), bestIds = new Set(best.map(p => p.id));
      const optimal = best.reduce((a, p) => a + p.pts, 0);
      const t = T[m.roster_id].ss;
      t.correct += [...started].filter(p => bestIds.has(p)).length; t.slots += slots.length;
      t.lost += Math.max(0, optimal - (m.points || 0)); t.weeks++;
    }
  });

  // seeds: record including median games, then points for (by-laws tiebreaker)
  const seeds = Object.values(T).sort((a, b) => ((b.w + b.mw) - (a.w + a.mw)) || b.pf - a.pf);
  seeds.forEach((t, i) => t.seed = i + 1);
  const fin = (wb || []).find(m => m.p === 1), third = (wb || []).find(m => m.p === 3), tb = (lb || []).find(m => m.p === 1);
  const done = L.status === 'complete';
  seasons.push({season:S, leagueId:id, status:L.status, median:!!st.league_average_match, playoffStart:poStart, weeksDone:lastDone,
    champion: done && fin?.w ? uidOf[fin.w] : null, runnerUp: done && fin?.l ? uidOf[fin.l] : null, third: done && third?.w ? uidOf[third.w] : null,
    toiletWinner: done && tb?.w ? uidOf[tb.w] : null, toiletLoser: done && tb?.l ? uidOf[tb.l] : null,
    topSeed: seeds[0]?.uid, lowestSeed: lastDone >= poStart - 1 ? seeds.at(-1)?.uid : null,
    teams: seeds.map(t => ({uid:t.uid, rid:t.rid, seed:t.seed, w:t.w, l:t.l, t:t.t, mw:t.mw, ml:t.ml, pf:r2(t.pf), pa:r2(t.pa),
      ss: t.ss.slots ? {pct: r2(t.ss.correct / t.ss.slots * 100), correct:t.ss.correct, slots:t.ss.slots, lostPerWeek: r2(t.ss.lost / t.ss.weeks), weeks:t.ss.weeks} : null}))});

  // trades
  for (const t of txs.filter(t => t.type === 'trade' && t.status === 'complete')){
    const side = {}; const S0 = rid => side[rid] ??= {uid:uidOf[rid], players:[], picks:[], faab:0};
    for (const rid of t.roster_ids || []) S0(rid);
    for (const [p, rid] of Object.entries(t.adds || {})) S0(rid).players.push(p);
    for (const pk of t.draft_picks || []) S0(pk.owner_id).picks.push({season:+pk.season, round:pk.round, from:uidOf[pk.roster_id] || null, fromRid:pk.roster_id});
    for (const f of t.waiver_budget || []){ S0(f.receiver).faab += f.amount; S0(f.sender).faab -= f.amount; }
    trades.push({id:t.transaction_id, season:S, week:t.leg, created:t.created, sides:Object.entries(side).map(([rid, v]) => ({rid:+rid, ...v}))});
  }
}

/* ---------- trade outcomes ---------- */
// what each piece did for its new team over the next 52 weeks, and how the player was doing before the trade
const weekList = seasons.flatMap(s => Array.from({length:s.weeksDone}, (_, i) => [s.season, i + 1]));
const ageAt = (born, t) => born ? r2((t - Date.parse(born)) / 31557600000) : null;
const WEEK_MS = 7 * 864e5;
function outlook(pid, uid, created, season, week){
  // before: this season up to the trade, on whatever team he was on
  let bPts = 0, bG = 0;
  for (let w = 1; w <= week - 1; w++) for (const m of weekly[`${season}-${w}`] || []) if (m.pp[pid] != null && m.players.includes(pid)){ bPts += m.pp[pid]; if (m.pp[pid] > 0) bG++; }
  // after: the next 52 weeks of league play, only while on the new owner's roster
  let aPts = 0, aStart = 0, aG = 0, onTeam = 0;
  const idx = weekList.findIndex(([s, w]) => s === season && w >= week);
  for (const [s, w] of weekList.slice(Math.max(0, idx), Math.max(0, idx) + 999)){
    const approx = Date.UTC(s, 8, 5) + (w - 1) * WEEK_MS;             // rough game date, early Sept start
    if (approx - created > 365 * 864e5) break;
    const m = (weekly[`${s}-${w}`] || []).find(x => x.uid === uid && x.players.includes(pid));
    if (!m) continue;
    onTeam++; const pts = m.pp[pid] || 0; aPts += pts; if (pts > 0) aG++;
    const k = m.starters.indexOf(pid); if (k >= 0) aStart += m.sp[k] || 0;
  }
  return {before:{pts:r2(bPts), games:bG, ppg: bG ? r2(bPts / bG) : 0}, after:{weeksOnTeam:onTeam, pts:r2(aPts), startedPts:r2(aStart), games:aG}};
}
for (const t of trades){
  t.date = new Date(t.created).toISOString().slice(0, 10);
  t.reviewDue = new Date(t.created + 365 * 864e5).toISOString().slice(0, 10);
  for (const s of t.sides){
    s.players = s.players.map(pid => { const p = P(pid); return {pid, name:p.name, pos:p.pos, nflTeamNow:p.team, age:ageAt(p.born, t.created), ...outlook(pid, s.uid, t.created, t.season, t.week || 1)}; });
    // Sleeper doesn't hold the league's real (offline) drafts, so picks stay as picks
  }
}

/* ---------- write ---------- */
const out = {generated:new Date().toISOString(), leagueId:cfg.leagueId, seasons, owners, games, trades};
fs.mkdirSync(path.join(ROOT, 'data'), {recursive:true});
fs.writeFileSync(path.join(ROOT, 'data', 'history.json'), JSON.stringify(out));
console.log(`history.json: ${seasons.length} seasons, ${games.length} games, ${trades.length} trades, ${(JSON.stringify(out).length / 1024).toFixed(0)} KB`);
