#!/usr/bin/env node
// Builds the fact sheet for the weekly league email: everything the writer may
// use, and nothing it has to guess. Writes JSON and prints a writing brief.
//
//   NODE_USE_ENV_PROXY=1 node tools/weekly-facts.mjs [--week N] [--out facts.json]
//
// The week defaults to the last scored week. Sources: Sleeper (league, matchups,
// player stats, injuries) and ESPN (game recaps). No weather feed exists, so
// weather only appears if a recap mentions it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'league.json'), 'utf8'));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const S = 'https://api.sleeper.app/v1', SX = 'https://api.sleeper.app';
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';

async function get(url, tries = 3){
  for (let i = 0; ; i++){
    try { const r = await fetch(url); if (!r.ok) throw new Error(r.status + ' ' + url); return await r.json(); }
    catch (e){ if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, 1000 * (i + 1))); }
  }
}
const r1 = x => Math.round(x * 10) / 10;

const league = await get(`${S}/league/${CFG.leagueId}`);
const season = +league.season;
const W = +arg('--week', league.settings.last_scored_leg || 1);
const [users, rosters, winners, losers, playersRaw] = await Promise.all([
  get(`${S}/league/${CFG.leagueId}/users`), get(`${S}/league/${CFG.leagueId}/rosters`),
  get(`${S}/league/${CFG.leagueId}/winners_bracket`), get(`${S}/league/${CFG.leagueId}/losers_bracket`),
  get(`${S}/players/nfl`),
]);
const weeks = Array.from({length: W}, (_, i) => i + 1);
const matchups = Object.fromEntries(await Promise.all(weeks.map(async w => [w, await get(`${S}/league/${CFG.leagueId}/matchups/${w}`)])));
const stats = Object.fromEntries(await Promise.all(weeks.map(async w => [w, await get(`${SX}/stats/nfl/${season}/${w}?season_type=regular`)])));

const label = uid => CFG.cap.owners[uid]?.tab || CFG.formerOwners?.[uid] || users.find(u => u.user_id === uid)?.display_name || '?';
const byRid = Object.fromEntries(rosters.map(r => [r.roster_id, r]));
const teamOf = rid => { const r = byRid[rid], u = users.find(x => x.user_id === r.owner_id);
  return {rid, owner: label(r.owner_id), uid: r.owner_id, name: u?.metadata?.team_name || u?.display_name}; };
const P = pid => playersRaw[pid] || {};
const pname = pid => { const p = P(pid); return p.position === 'DEF' ? `${p.first_name} ${p.last_name} D/ST` : (p.full_name || `${p.first_name || ''} ${p.last_name || ''}`.trim() || pid); };
const pos = pid => P(pid).position || '?';

// ---- season averages in this league's scoring (from matchups) ----
const hist = {};   // pid -> [pts by week]
for (const w of weeks) for (const m of matchups[w]) for (const [pid, pts] of Object.entries(m.players_points || {})) (hist[pid] ||= {})[w] = pts;
const avgBefore = pid => { const v = Object.entries(hist[pid] || {}).filter(([w, p]) => +w < W && p !== 0).map(([, p]) => p);
  return v.length >= 2 ? r1(v.reduce((a, b) => a + b, 0) / v.length) : null; };

// ---- NFL context from Sleeper stats ----
const st = Object.fromEntries((stats[W] || []).map(r => [r.player_id, r]));
// fantasy points allowed per position by each NFL defense, ranked (1 = stingiest)
const allow = {};
for (const w of weeks) for (const r of stats[w] || []) if (playersRaw[r.player_id]?.position === 'DEF' || /^[A-Z]{2,3}$/.test(r.player_id)) {
  const t = r.player_id; for (const k of ['qb','rb','wr','te']){ const v = r.stats?.['fan_pts_allow_' + k]; if (v != null) ((allow[t] ||= {})[k] ||= []).push(v); }
}
const defRank = {};
for (const k of ['qb','rb','wr','te']){
  const list = Object.entries(allow).filter(([, a]) => a[k]?.length).map(([t, a]) => [t, a[k].reduce((x, y) => x + y, 0) / a[k].length]).sort((a, b) => a[1] - b[1]);
  list.forEach(([t, v], i) => (defRank[t] ||= {})[k] = {rank: i + 1, of: list.length, perGame: r1(v)});
}
// who got to each QB: defenders with sacks against the QB's team this week
const sackers = (team) => Object.values(st).filter(r => r.opponent === team && r.stats?.idp_sack > 0)
  .map(r => ({name: pname(r.player_id), team: r.team, sacks: r.stats.idp_sack, qbHits: r.stats.idp_qb_hit || 0})).sort((a, b) => b.sacks - a.sacks);
const line = pid => {
  const r = st[pid]; if (!r) return {played: false};
  const s = r.stats || {}, o = {team: r.team, opp: r.opponent, played: !!s.gp || !!s.gms_active, offSnaps: s.off_snp, teamSnaps: s.tm_off_snp};
  const pick = ks => Object.fromEntries(ks.filter(k => s[k]).map(k => [k, s[k]]));
  const p = pos(pid);
  if (p === 'QB') Object.assign(o, pick(['pass_cmp','pass_att','pass_yd','pass_td','pass_int','pass_sack','rush_att','rush_yd','rush_td','fum_lost']));
  else if (p === 'RB') Object.assign(o, pick(['rush_att','rush_yd','rush_td','rec_tgt','rec','rec_yd','rec_td','fum_lost']));
  else if (p === 'WR' || p === 'TE') Object.assign(o, pick(['rec_tgt','rec','rec_yd','rec_td','rec_drop','rush_yd','rush_td','fum_lost']));
  else if (p === 'K') Object.assign(o, pick(['fgm','fga','fgmiss','xpm','xpmiss','fgm_lng']));
  else if (p === 'DEF') Object.assign(o, pick(['sack','int','fum_rec','def_td','pts_allow','yds_allow']));
  const k = p.toLowerCase();
  const d = r.opponent && defRank[r.opponent]?.[k];
  if (d) o.oppDefense = `${r.opponent} is the ${d.rank <= d.of / 2 ? ordinal(d.rank) + '-toughest' : ordinal(d.of - d.rank + 1) + '-softest'} defense vs ${p}s (${d.perGame} fantasy pts allowed per game)`;
  if (p === 'QB' && s.pass_sack) o.sackedBy = sackers(r.team);
  return o;
};
function ordinal(n){ const s = ['th','st','nd','rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }

// ---- best possible lineup (slots are nested, so fill strict slots first, then FLEX, then SUPER_FLEX) ----
const SLOTS = league.roster_positions.filter(s => s !== 'BN' && s !== 'IR' && s !== 'TAXI');
const ELIG = {FLEX: ['RB','WR','TE'], SUPER_FLEX: ['QB','RB','WR','TE'], WRRB_FLEX: ['RB','WR'], REC_FLEX: ['WR','TE']};
function best(pool, pts){
  const used = new Set(), out = [];
  const order = [...SLOTS].sort((a, b) => (ELIG[a]?.length || 1) - (ELIG[b]?.length || 1));
  for (const slot of order){
    const ok = ELIG[slot] || [slot];
    const c = pool.filter(p => !used.has(p) && ok.some(x => (P(p).fantasy_positions || [pos(p)]).includes(x))).sort((a, b) => (pts[b] || 0) - (pts[a] || 0))[0];
    if (c){ used.add(c); out.push(c); }
  }
  return {pids: out, pts: r1(out.reduce((a, p) => a + (pts[p] || 0), 0))};
}

// ---- this week's games ----
const M = matchups[W];
const games = Object.values(M.reduce((g, m) => ((g[m.matchup_id ?? ('bye' + m.roster_id)] ||= []).push(m), g), {}));
const playerRow = (pid, pts, started) => ({pid, name: pname(pid), pos: pos(pid), nfl: P(pid).team || 'FA', pts: r1(pts || 0), avg: avgBefore(pid), started,
  injury: P(pid).injury_status ? `${P(pid).injury_status}${P(pid).injury_body_part ? ' (' + P(pid).injury_body_part + ')' : ''}` : null, game: line(pid)});

const teams = {};
for (const m of M){
  const t = teamOf(m.roster_id), ros = byRid[m.roster_id];
  const reserve = new Set([...(ros.reserve || []), ...(ros.taxi || [])]);
  const starters = (m.starters || []).filter(p => p && p !== '0');
  const bench = (m.players || []).filter(p => !starters.includes(p) && !reserve.has(p));
  const pts = m.players_points || {};
  const b = best([...starters, ...bench], pts);
  teams[t.owner] = {
    ...t, points: r1(m.points), record: `${ros.settings.wins}-${ros.settings.losses}${ros.settings.ties ? '-' + ros.settings.ties : ''}`,
    pointsFor: r1(ros.settings.fpts + (ros.settings.fpts_decimal || 0) / 100),
    starters: starters.map(p => playerRow(p, pts[p], true)).sort((a, b) => b.pts - a.pts),
    bench: bench.map(p => playerRow(p, pts[p], false)).sort((a, b) => b.pts - a.pts).filter(p => p.pts > 0).slice(0, 6),
    injuredReserve: [...(ros.reserve || [])].map(pname),
    bestLineup: b.pts, leftOnBench: r1(b.pts - m.points),
    shouldHaveStarted: b.pids.filter(p => !starters.includes(p)).map(p => `${pname(p)} (${r1(pts[p] || 0)})`),
    shouldHaveSat: starters.filter(p => !b.pids.includes(p)).map(p => `${pname(p)} (${r1(pts[p] || 0)})`),
    matchupId: m.matchup_id,
  };
}
const results = [];
for (const g of games){
  if (g.length !== 2) continue;
  const [a, b] = g.map(m => teams[teamOf(m.roster_id).owner]);
  const [win, lose] = a.points >= b.points ? [a, b] : [b, a];
  for (const [me, opp] of [[a, b], [b, a]]){
    me.opponent = opp.owner; me.won = me === win && a.points !== b.points; me.margin = r1(me.points - opp.points);
    me.benchWouldHaveWon = !me.won && me.bestLineup > opp.points;
  }
  results.push({winner: win.owner, loser: lose.owner, score: `${win.points}-${lose.points}`, margin: r1(win.points - lose.points)});
}
const ranked = Object.values(teams).sort((a, b) => b.points - a.points);

// ---- playoff / toilet bowl context ----
const bracket = (list, name) => list.filter(x => x.r).map(x => ({bracket: name, round: x.r, match: x.m,
  teams: [x.t1, x.t2].map(r => r ? teamOf(r).owner : 'TBD'), winner: x.w ? teamOf(x.w).owner : null, place: x.p || null}));
const brackets = [...bracket(winners, 'playoffs'), ...bracket(losers, 'toilet bowl')];

// ---- injuries on rostered players ----
const owned = {}; for (const r of rosters) for (const p of r.players || []) owned[p] = teamOf(r.roster_id).owner;
const injuries = Object.entries(owned).map(([pid, owner]) => ({pid, owner, ...P(pid)}))
  .filter(p => ['Out','IR','Doubtful','PUP','Sus'].includes(p.injury_status) || (p.injury_status === 'Questionable' && hist[p.pid]?.[W] === 0))
  .map(p => ({name: pname(p.pid), pos: p.position, nfl: p.team, owner: p.owner, status: p.injury_status, body: p.injury_body_part, since: p.injury_start_date,
    avg: avgBefore(p.pid), startedThisWeek: teams[p.owner]?.starters.some(s => s.pid === p.pid) || false}))
  .sort((a, b) => (b.avg || 0) - (a.avg || 0));

// ---- league-wide studs and duds among starters ----
const allStarters = Object.values(teams).flatMap(t => t.starters.map(s => ({...s, owner: t.owner})));
const studs = [...allStarters].sort((a, b) => b.pts - a.pts).slice(0, 6);
const duds = allStarters.filter(s => s.avg && s.avg >= 10 && s.pts <= s.avg * 0.45).sort((a, b) => (a.pts - a.avg) - (b.pts - b.avg)).slice(0, 6);

// ---- ESPN recaps for the NFL games these players were in ----
const espn = await get(`${ESPN}/scoreboard?dates=${season}&seasontype=2&week=${W}`).catch(() => ({events: []}));
const want = new Set([...studs, ...duds, ...Object.values(teams).flatMap(t => [...t.starters.slice(0, 2), ...t.starters.filter(s => s.avg && s.pts < s.avg * 0.5)])].map(s => s.game.team).filter(Boolean));
const recaps = {};
for (const ev of espn.events || []){
  const abbrs = ev.competitions[0].competitors.map(c => c.team.abbreviation);
  if (!abbrs.some(a => want.has(a))) continue;
  const s = await get(`${ESPN}/summary?event=${ev.id}`).catch(() => null);
  const c = ev.competitions[0];
  recaps[abbrs.join('-')] = {
    game: ev.shortName, score: c.competitors.map(x => `${x.team.abbreviation} ${x.score}`).join(', '),
    indoor: s?.gameInfo?.venue?.indoor ?? null, venue: s?.gameInfo?.venue?.fullName, weather: s?.gameInfo?.weather || null,
    headline: s?.article?.headline || s?.header?.competitions?.[0]?.headlines?.[0]?.shortLinkText || null,
    recap: (s?.article?.story || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1400) || s?.article?.description || null,
  };
}

const facts = {
  season, week: W, generated: new Date().toISOString(), playoffWeekStart: league.settings.playoff_week_start,
  phase: W >= league.settings.playoff_week_start ? 'playoffs' : 'regular season',
  weeklyHighPays: W >= (CFG.money?.weeklyFrom || 1) && W <= (CFG.money?.weeklyTo || 14) ? `$${CFG.money?.weeklyHigh || 20}` : null,
  high: {owner: ranked[0].owner, points: ranked[0].points}, low: {owner: ranked.at(-1).owner, points: ranked.at(-1).points},
  results, brackets, studs, duds, injuries: injuries.slice(0, 15), teams, recaps,
};
const out = arg('--out', path.join(process.env.TMPDIR || '/tmp', `facts-${season}-w${W}.json`));
fs.writeFileSync(out, JSON.stringify(facts, null, 1));
console.log(`Wrote ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB): week ${W}, ${results.length} games, high ${facts.high.owner} ${facts.high.points}, low ${facts.low.owner} ${facts.low.points}`);
for (const t of Object.values(teams)) if (t.benchWouldHaveWon) console.log(`  ${t.owner} lost by ${-t.margin} but left ${t.leftOnBench} on the bench: start ${t.shouldHaveStarted.join(', ')}`);
