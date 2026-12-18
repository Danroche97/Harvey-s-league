// Builds data/seasons/<year>.json for each finished season, for the season pages (#season-<year>, from the
// History tab's trophy cards): both brackets with scores, the final records, and each team's usual lineup with
// every player's positional rank for that fantasy season and the weeks he missed.
// Run after tools/build-history.mjs (it reads data/history.json). A finished season never changes, so its file
// is only built once; --all rebuilds them, --season <year> rebuilds one.
//   NODE_USE_ENV_PROXY=1 node tools/build-seasons.mjs [--all | --season 2023]
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'data', 'seasons');
const H = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'history.json'), 'utf8'));
const args = process.argv.slice(2), ALL = args.includes('--all'), ONE = args.includes('--season') ? +args[args.indexOf('--season') + 1] : null;

async function get(url, tries = 4){
  for (let i = 0; ; i++){
    try { const r = await fetch(url); if (r.ok) return r.json(); if (r.status === 404) return null; throw new Error(r.status); }
    catch (e){ if (i >= tries) throw new Error(`${url}: ${e.message}`); await new Promise(r => setTimeout(r, 500 * 2 ** i)); }
  }
}
const V1 = p => get('https://api.sleeper.app/v1' + p);
async function pool(items, n, fn){ const out = []; let i = 0;
  await Promise.all(Array.from({length:n}, async () => { while (i < items.length){ const k = i++; out[k] = await fn(items[k], k); } })); return out; }
const r2 = x => Math.round(x * 100) / 100;
const POS_ORDER = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];

const todo = H.seasons.filter(s => s.status === 'complete' && (ONE ? s.season === ONE : ALL || !fs.existsSync(path.join(OUT, s.season + '.json'))));
if (!todo.length){ console.log('Season pages are up to date.'); process.exit(0); }
fs.mkdirSync(OUT, {recursive: true});
const players = await V1('/players/nfl');
const P = id => { const x = players[id]; return x ? {name: x.full_name || `${x.first_name} ${x.last_name}`, pos: x.position || (x.fantasy_positions || [])[0] || ''}
  : /^[A-Z]{2,3}$/.test(id) ? {name: id + ' D/ST', pos: 'DEF'} : {name: 'Unknown', pos: ''}; };

for (const s of todo){
  const S = s.season, id = s.leagueId;
  const [L, wb, lb] = await Promise.all([V1('/league/' + id), V1(`/league/${id}/winners_bracket`), V1(`/league/${id}/losers_bracket`)]);
  const sc = L.scoring_settings || {}, poStart = s.playoffStart, lastWk = s.weeksDone;
  const weeks = Array.from({length: lastWk}, (_, i) => i + 1);
  const mups = await pool(weeks, 6, w => V1(`/league/${id}/matchups/${w}`));
  // fantasy points for every NFL player over the fantasy season, with this season's scoring, for positional ranks
  const stats = await pool(weeks, 4, w => V1(`/stats/nfl/regular/${S}/${w}`));
  const tot = {};
  for (const wk of stats) for (const [pid, st] of Object.entries(wk || {})){
    let p = 0; for (const k in st) if (sc[k]) p += st[k] * sc[k];
    if (p) tot[pid] = (tot[pid] || 0) + p;
  }
  const rankOf = {}, byPos = {};
  for (const [pid, pts] of Object.entries(tot)){ const pos = P(pid).pos; if (POS_ORDER.includes(pos)) (byPos[pos] ??= []).push([pid, pts]); }
  for (const [pos, list] of Object.entries(byPos)) list.sort((a, b) => b[1] - a[1]).forEach(([pid], i) => rankOf[pid] = pos + (i + 1));

  // starts per team over the regular season
  const rid2uid = Object.fromEntries(s.teams.map(t => [t.rid, t.uid]));
  const T = {};
  mups.forEach((list, i) => { const wk = i + 1; if (wk >= poStart) return;
    for (const m of list || []){
      const t = T[m.roster_id] ??= {weeks: 0, starts: {}, pts: {}, onRoster: {}};
      t.weeks++;
      (m.starters || []).forEach((pid, k) => { if (!pid || pid === '0') return;
        t.starts[pid] = (t.starts[pid] || 0) + 1; t.pts[pid] = (t.pts[pid] || 0) + (m.starters_points?.[k] || 0); });
      for (const pid of m.players || []) (t.onRoster[pid] ??= []).push(wk);
    }
  });
  // the usual lineup: started more weeks than not, or (for someone who missed time) started in most of the weeks he played
  const coreOf = {}, need = new Set();
  for (const [rid, t] of Object.entries(T)){
    const list = Object.entries(t.starts).map(([pid, n]) => ({pid, n}));
    coreOf[rid] = list.filter(x => x.n > t.weeks / 2 || x.n >= 4).map(x => x.pid);
    for (const pid of coreOf[rid]) if (P(pid).pos !== 'DEF') need.add(pid);
  }
  // each player's own weekly log tells a bye (no entry) apart from a game he missed (an entry without a game played)
  const logs = {};
  await pool([...need], 6, async pid => { logs[pid] = await get(`https://api.sleeper.app/stats/nfl/player/${pid}?season_type=regular&season=${S}&grouping=week`).catch(() => null); });
  // Sleeper leaves a missed game as blank as a bye, so which NFL teams played each week comes from ESPN's schedule
  const ESPN = {WSH:'WAS'};
  const teamsPlayed = await pool(Array.from({length: 18}, (_, i) => i + 1), 4, async w => {
    const j = await get(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=${S}&seasontype=2&week=${w}`).catch(() => null);
    return new Set((j?.events || []).flatMap(e => e.competitions?.[0]?.competitors || []).map(c => ESPN[c.team?.abbreviation] || c.team?.abbreviation));
  });
  const haveSchedule = teamsPlayed.filter(x => x.size).length >= 17;
  const teamAt = (pid, wk) => { const g = logs[pid] || {};
    for (let d = 0; d < 18; d++) for (const w of [wk - d, wk + d]) if (g[w]?.team) return g[w].team; return null; };
  // true: played; false: his team played and he didn't; null: bye, not on a team, or unknown
  const played = (pid, wk) => { const g = logs[pid]?.[wk]; if (g?.stats?.gp) return true; if (!logs[pid]) return null;
    const tm = teamAt(pid, wk); if (!tm) return null;
    if (haveSchedule) return teamsPlayed[wk - 1].has(tm) ? false : null;
    return g ? false : null; };

  const lineups = {};
  for (const [rid, t] of Object.entries(T)){
    const regWeeks = Array.from({length: Math.min(poStart - 1, lastWk)}, (_, i) => i + 1);
    let core = coreOf[rid].map(pid => {
      const on = new Set(t.onRoster[pid] || []);
      const missed = P(pid).pos === 'DEF' ? [] : regWeeks.filter(w => on.has(w) && played(pid, w) === false);
      const games = regWeeks.filter(w => on.has(w) && played(pid, w)).length;
      const team = Object.values(logs[pid] || {}).map(g => g?.team).filter(Boolean).at(-1) || (P(pid).pos === 'DEF' ? pid : null);
      return {pid, name: P(pid).name, pos: P(pid).pos, nfl: team, starts: t.starts[pid], ppg: r2(t.pts[pid] / t.starts[pid]),
        pts: r2(tot[pid] || 0), rank: rankOf[pid] || null, missed, weeksOn: on.size, games};
    });
    // keep the "or most of the weeks he played" ones only if he really was a regular when healthy
    core = core.filter(c => c.starts > t.weeks / 2 || (c.games && c.starts >= 0.75 * Math.min(c.games, c.weeksOn)));
    core.sort((a, b) => POS_ORDER.indexOf(a.pos) - POS_ORDER.indexOf(b.pos) || b.starts - a.starts);
    const inCore = new Set(core.map(c => c.pid));
    const others = Object.entries(t.starts).filter(([pid, n]) => !inCore.has(pid) && n >= 2).sort((a, b) => b[1] - a[1])
      .map(([pid, n]) => ({pid, name: P(pid).name, pos: P(pid).pos, starts: n, rank: rankOf[pid] || null}));
    lineups[rid2uid[rid]] = {weeks: t.weeks, core, others};
  }

  // playoff scores by week
  const scores = {};
  mups.forEach((list, i) => { const wk = i + 1; if (wk < poStart) return;
    scores[wk] = Object.fromEntries((list || []).filter(m => m.points).map(m => [m.roster_id, r2(m.points)])); });
  const slim = b => (b || []).map(m => Object.fromEntries(Object.entries(m).filter(([k, v]) => ['r', 'm', 't1', 't2', 'w', 'l', 'p', 't1_from', 't2_from'].includes(k) && v != null)));

  const out = {season: S, generated: new Date().toISOString(), playoffStart: poStart, weeksDone: lastWk, median: s.median,
    teams: s.teams.map(t => ({...t, team: H.owners[t.uid]?.seasons?.[S]?.team || null})), wb: slim(wb), lb: slim(lb), scores, lineups};
  fs.writeFileSync(path.join(OUT, S + '.json'), JSON.stringify(out));
  console.log(`${S}: ${Object.keys(lineups).length} teams, ${need.size} player logs, ${Object.values(lineups).reduce((n, l) => n + l.core.length, 0)} regulars`);
}
