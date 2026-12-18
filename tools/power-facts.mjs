// Fact sheet for the power rankings (data/power-rankings.json): one dossier per team for the current season.
// Record, points, every weekly score and the recent form, where the team sits in the playoffs or Toilet Bowl,
// the roster with each player's season numbers, positional rank, age, injury and contract years,
// the cap, and the team's 2027 draft picks. The writer uses only what's in here (plus cited news).
//   NODE_USE_ENV_PROXY=1 node tools/power-facts.mjs --out <scratch>/power.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'league.json'), 'utf8'));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const API = 'https://api.sleeper.app/v1';
async function get(p, tries = 3){
  for (let i = 0; ; i++){
    try { const r = await fetch(API + p); if (!r.ok) throw new Error(r.status + ' ' + p); return await r.json(); }
    catch (e){ if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, 1000 * (i + 1))); }
  }
}
const r1 = x => Math.round(x * 10) / 10;
const label = uid => CFG.cap?.owners?.[uid]?.tab || CFG.formerOwners?.[uid] || uid;

const [L, users, rosters, wb, lb, state, players, tp] = await Promise.all([get(`/league/${CFG.leagueId}`), get(`/league/${CFG.leagueId}/users`),
  get(`/league/${CFG.leagueId}/rosters`), get(`/league/${CFG.leagueId}/winners_bracket`), get(`/league/${CFG.leagueId}/losers_bracket`),
  get('/state/nfl'), get('/players/nfl'), get(`/league/${CFG.leagueId}/traded_picks`)]);
const season = +L.season, sc = L.scoring_settings || {}, poStart = L.settings.playoff_week_start || 15;
const lastScored = L.settings.last_scored_leg || 0;
const weeks = Array.from({length: lastScored}, (_, i) => i + 1);
const mups = await Promise.all(weeks.map(w => get(`/league/${CFG.leagueId}/matchups/${w}`)));
const stats = await get(`/stats/nfl/regular/${season}`);
const fp = st => { let p = 0; for (const k in st || {}) if (sc[k]) p += st[k] * sc[k]; return p; };

// positional ranks by season total, and per game for anyone with 4+ games
const rows = Object.entries(stats).map(([pid, st]) => ({pid, pos: players[pid]?.position, pts: fp(st), gp: st.gp || 0})).filter(x => ['QB','RB','WR','TE','K','DEF'].includes(x.pos));
const rank = {}, rankPg = {};
for (const pos of ['QB','RB','WR','TE','K','DEF']){
  rows.filter(x => x.pos === pos).sort((a, b) => b.pts - a.pts).forEach((x, i) => rank[x.pid] = pos + (i + 1));
  rows.filter(x => x.pos === pos && x.gp >= 4).sort((a, b) => b.pts / b.gp - a.pts / a.gp).forEach((x, i) => rankPg[x.pid] = pos + (i + 1));
}

// projections (Sleeper's, which already account for injuries and role changes), scored with this league's settings,
// for this week through the end of the fantasy season
const lastFantasyWeek = poStart + Math.max(0, ...(wb || []).map(m => m.r)) - 1;
const inSeason = +state.season === season && ['regular', 'post'].includes(state.season_type);
const projWeeks = inSeason ? Array.from({length: Math.max(0, lastFantasyWeek - state.week + 1)}, (_, i) => state.week + i) : [];
const projs = await Promise.all(projWeeks.map(w => get(`/projections/nfl/regular/${season}/${w}`).catch(() => ({}))));
const projOf = (pid, k) => r1(fp(projs[k]?.[pid]));
const projRankWk = {};
if (projs.length) for (const pos of ['QB','RB','WR','TE','K','DEF'])
  Object.keys(projs[0]).filter(pid => players[pid]?.position === pos).map(pid => [pid, fp(projs[0][pid])]).filter(x => x[1] > 0)
    .sort((a, b) => b[1] - a[1]).forEach(([pid], i) => projRankWk[pid] = pos + (i + 1));
const ELIG = {QB:['QB'], RB:['RB'], WR:['WR'], TE:['TE'], K:['K'], DEF:['DEF'], FLEX:['RB','WR','TE'], WRRB_FLEX:['RB','WR'], REC_FLEX:['WR','TE'], SUPER_FLEX:['QB','RB','WR','TE']};
const SLOTS = (L.roster_positions || []).filter(x => ELIG[x]);
function bestLineup(pool){ // fixed slots first, then the narrowest flex
  const order = SLOTS.map((x, i) => [x, i]).sort((a, b) => ELIG[a[0]].length - ELIG[b[0]].length);
  const left = pool.slice().sort((a, b) => b.pts - a.pts), out = [];
  for (const [slot] of order){ const k = left.findIndex(p => ELIG[slot].includes(p.pos)); if (k >= 0) out.push({slot, ...left.splice(k, 1)[0]}); }
  return out;
}

// cap: the latest daily copy
const capH = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'cap-history', season + '.json'), 'utf8'));
const capLast = Object.values(capH.snapshots).at(-1);
const capOf = uid => capLast?.teams.find(t => t.uid === uid);

const uidOf = Object.fromEntries(rosters.map(r => [r.roster_id, r.owner_id]));
const teams = rosters.map(r => {
  const uid = r.owner_id, u = users.find(x => x.user_id === uid), s = r.settings;
  const scores = mups.map(list => r1(list.find(m => m.roster_id === r.roster_id)?.points || 0));
  const reg = scores.slice(0, poStart - 1);
  // weekly rank of this team's score, to show form against the league
  const wkRank = mups.map(list => { const sorted = list.map(m => m.points || 0).sort((a, b) => b - a); const me = list.find(m => m.roster_id === r.roster_id)?.points || 0; return sorted.indexOf(me) + 1; });
  const cap = capOf(uid), years = Object.fromEntries((cap?.players || []).map(p => [p[0], p[3]]));
  const roster = (r.players || []).map(pid => { const p = players[pid] || {}, st = stats[pid] || {};
    const pts = fp(st), gp = st.gp || 0;
    return {pid, name: p.full_name || (p.position === 'DEF' ? pid + ' D/ST' : pid), pos: p.position || (/^[A-Z]+$/.test(pid) ? 'DEF' : ''), nfl: p.team || (/^[A-Z]+$/.test(pid) ? pid : 'FA'),
      age: p.age || null, yearsExp: p.years_exp ?? null, pts: r1(pts), gp, ppg: gp ? r1(pts / gp) : 0, rank: rank[pid] || null, rankPerGame: rankPg[pid] || null,
      injury: p.injury_status ? `${p.injury_status}${p.injury_body_part ? ' (' + p.injury_body_part + ')' : ''}` : null,
      contractYears: years[pid] ?? null, onIR: (r.reserve || []).includes(pid), taxi: (r.taxi || []).includes(pid),
      ...(projs.length ? {projThisWeek: projOf(pid, 0), projRankThisWeek: projRankWk[pid] || null,
        projRestOfSeason: r1(projs.reduce((a, _, k) => a + projOf(pid, k), 0)), projByWeek: projWeeks.map((w, k) => projOf(pid, k))} : {})}; })
    .sort((a, b) => b.pts - a.pts);
  const picks = [];
  for (const yr of [season + 1, season + 2]) for (const round of [1, 2, 3, 4]){
    const moved = tp.filter(t => +t.season === yr && t.round === round);
    const own = moved.find(t => t.roster_id === r.roster_id);
    if (!own || own.owner_id === r.roster_id) picks.push(`${yr} R${round} (own)`);
    for (const t of moved) if (t.owner_id === r.roster_id && t.roster_id !== r.roster_id) picks.push(`${yr} R${round} (from ${label(uidOf[t.roster_id])})`);
  }
  return {owner: label(uid), uid, rid: r.roster_id, team: (u?.metadata?.team_name || u?.display_name || '').trim(),
    record: `${s.wins}-${s.losses}${s.ties ? '-' + s.ties : ''} (H2H and median combined)`, pointsFor: r1(s.fpts + (s.fpts_decimal || 0) / 100), pointsAgainst: r1(s.fpts_against + (s.fpts_against_decimal || 0) / 100),
    weeklyScores: scores, weeklyRankOf10: wkRank, avgRegular: r1(reg.reduce((a, b) => a + b, 0) / (reg.length || 1)),
    last4Avg: r1(scores.slice(-4).reduce((a, b) => a + b, 0) / Math.min(4, scores.length || 1)),
    cap: cap ? {used: cap.used, limit: capLast.limit, over: cap.over, expiring: cap.players.filter(p => p[3] === 1).map(p => p[1])} : null,
    picks, roster,
    ...(projs.length ? (() => {
      const wkLine = bestLineup(roster.map(p => ({name: p.name, pos: p.pos, pts: p.projThisWeek || 0})));
      const rosLine = bestLineup(roster.map(p => ({name: p.name, pos: p.pos, pts: p.projRestOfSeason || 0})));
      return {projection: {
        thisWeek: r1(wkLine.reduce((a, p) => a + p.pts, 0)), thisWeekLineup: wkLine.map(p => `${p.slot}: ${p.name} ${p.pts}`),
        restOfSeason: r1(rosLine.reduce((a, p) => a + p.pts, 0)),
        // players whose outlook has moved a lot from what they've done: a new starting role, an injury, a return
        outlookChanges: roster.filter(p => p.projRestOfSeason != null && projWeeks.length && Math.abs(p.projRestOfSeason / projWeeks.length - p.ppg) >= 5 && (p.ppg >= 8 || p.projRestOfSeason / projWeeks.length >= 8))
          .map(p => `${p.name}: ${p.ppg} a game so far, projected ${r1(p.projRestOfSeason / projWeeks.length)} a week from here (${p.projByWeek.join(', ')})`)}};
    })() : {})};
});
if (projs.length) for (const key of ['thisWeek', 'restOfSeason']){
  const sorted = teams.map(t => t.projection[key]).sort((a, b) => b - a);
  for (const t of teams) t.projection[key + 'Rank'] = sorted.indexOf(t.projection[key]) + 1;
}
// standings: wins incl. median, then points for
teams.sort((a, b) => parseInt(b.record) - parseInt(a.record) || b.pointsFor - a.pointsFor).forEach((t, i) => t.seed = i + 1);
const pfSorted = [...teams].sort((a, b) => b.pointsFor - a.pointsFor); teams.forEach(t => t.pointsForRank = pfSorted.indexOf(t) + 1);
const ridName = rid => label(uidOf[rid]);
const br = (b, name) => (b || []).map(m => ({bracket: name, round: m.r, week: poStart + m.r - 1, teams: [m.t1, m.t2].map(x => x ? ridName(x) : 'TBD'), winner: m.w ? ridName(m.w) : null, place: m.p || null}));

const out = {season, generated: new Date().toISOString(), nflWeek: state.week, lastScoredWeek: lastScored, playoffWeekStart: poStart,
  projectionWeeks: projWeeks, phase: lastScored >= poStart - 1 ? 'playoffs' : 'regular season', capLimit: capLast?.limit, capAsOf: capLast?.asOf,
  notes: ['Contract years: 1 means the deal ends after this season (he goes into the 2027 draft pool unless extended; each team gets one extension).',
    'rank is the season total at his position with this league\'s scoring; rankPerGame needs 4+ games.',
    'Projections are Sleeper\'s, scored with this league\'s settings: they price in injuries (an Out player projects 0) and new roles (a backup who just became the starter). projection.thisWeek / restOfSeason are each team\'s best possible lineup by projection, ranked 1 to 10. Weigh them alongside what has happened, especially for players whose outlook changed.',
    'Toilet Bowl teams play to WIN: the Toilet Bowl champion gets the best draft lottery odds.'],
  brackets: [...br(wb, 'playoffs'), ...br(lb, 'toilet bowl')], teams};
const file = arg('--out', 'power-facts.json');
fs.writeFileSync(file, JSON.stringify(out, null, 1));
console.log(`Wrote ${file}: ${teams.length} teams, through week ${lastScored}`);
for (const t of teams) console.log(`  ${t.seed}. ${t.owner} ${t.record.split(' ')[0]}  PF ${t.pointsFor} (#${t.pointsForRank})  last4 ${t.last4Avg}  cap ${t.cap?.used}/${t.cap?.limit}${t.projection ? `  proj wk ${t.projection.thisWeek} (#${t.projection.thisWeekRank}) ROS ${t.projection.restOfSeason} (#${t.projection.restOfSeasonRank})` : ''}`);
