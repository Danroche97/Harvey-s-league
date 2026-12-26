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

const owners = {}, seasons = [], games = [], weekly = {}, rosterAt = {}, trades = [], drafts = [];
// every owner each player has belonged to (drafted, traded for, signed, or on the roster in a played week): pid → uid → first time
const held = {};
// every waiver claim with a bid, won or lost: for the FAAB and claim-war records
const claims = [];
// every cut an owner made (free agent and waiver drops; commissioner moves, like the season's roster setup, don't count)
const cuts = [];
const moves = []; // completed waiver and free-agent transactions, one per team per transaction
const hold = (pid, uid, when) => { if (!pid || !uid || pid === '0') return; const h = held[pid] ??= {}; if (h[uid] == null || when < h[uid]) h[uid] = when; };
const NOW_SEASON = +chain.at(-1).season;

/* ---------- drafts ----------
   The league drafts rookies and free agents, mostly off Sleeper. Each year is rebuilt from:
   1. Sleeper's draft picks, but only if they're real: most drafted players must be on the
      drafting team in week 1. (Some years Sleeper holds a 1-round placeholder of backup QBs.)
   2. The commish's draft-day roster adds: the biggest burst of commissioner adds before week 1.
      These were entered as the draft happened, so their order is the pick order. If they were
      entered team by team instead (long runs of one team), there are no pick numbers for them. */
/* The commish's draft board (data/draft-boards.json, from tools/import-draft-boards.mjs) is the
   final word on pick numbers. Where a board cell names the player, the pick is matched by name;
   otherwise each team's picks above fill that team's board slots in order. */
const BOARDS = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'draft-boards.json'), 'utf8')).seasons || {}; } catch { return {}; } })();
// commish corrections (league.json draftBoardFixes): picks the sheet's team columns leave out
for (const [S, fx] of Object.entries(cfg.draftBoardFixes || {})) if (BOARDS[S]) for (const [no, team] of Object.entries(fx)) if (+no){
  const b = BOARDS[S]; b.slots = b.slots.filter(x => x.no !== +no);
  b.slots.push({no:+no, round:Math.ceil(no / 10), slot:(no - 1) % 10 + 1, team, player:null}); b.slots.sort((x, y) => x.no - y.no); }
// players read off photos of the physical board (data/draft-board-photos.json) name the pick in each cell
try { const ph = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'draft-board-photos.json'), 'utf8')).seasons || {};
  for (const [S, x] of Object.entries(ph)) if (BOARDS[S]) for (const [no, player] of Object.entries(x.picks || {})){
    const b = BOARDS[S], s = b.slots.find(y => y.no === +no);
    if (s) s.player = player; else b.slots.push({no:+no, round:Math.ceil(no / 10), slot:(no - 1) % 10 + 1, team:null, player});
    b.slots.sort((p, q) => p.no - q.no); } } catch {}
const norm = s => (s || '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
const grams = s => { const t = norm(s).replace(/ /g, ''), m = new Map(); for (let i = 0; i < t.length - 1; i++){ const g = t.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
const dice = (a, b) => { const A = grams(a), B = grams(b); let n = 0, t = 0; for (const v of A.values()) t += v; for (const v of B.values()) t += v;
  for (const [g, v] of A) n += Math.min(v, B.get(g) || 0); return t ? 2 * n / t : 0; };
const DEF_RE = /\s*\b(d\/st|dst|def|d)\s*$/i;
// how well a board name fits a player (1 = same name). Board names are sometimes jokes ("Scam Cattebo").
function nameFit(boardName, pid){
  const pl = P(pid);
  if (DEF_RE.test(boardName) || /d\/st/i.test(boardName)){
    if (pl.pos !== 'DEF') return 0;
    const word = norm(boardName.replace(DEF_RE, '').replace(/d\/st/i, ''));
    const full = norm(`${playersRaw[pid]?.first_name || ''} ${playersRaw[pid]?.last_name || ''} ${pid}`);
    return word && full.split(' ').some(w => w === word || (word.length > 3 && w.startsWith(word))) ? 0.95 : 0;
  }
  if (pl.pos === 'DEF') return 0;
  if (norm(boardName) === norm(pl.name)) return 1;
  const w = norm(boardName).split(' '), last = norm(pl.name).split(' ').slice(1).join(' ');
  const spoon = w.length === 2 ? w[1][0] + w[0].slice(1) + ' ' + w[0][0] + w[1].slice(1) : '';   // "Dam Cicker" -> "Cam Dicker"
  return Math.max(dice(boardName, pl.name), spoon ? dice(spoon, pl.name) : 0, w.length === 1 && last ? 0.9 * dice(boardName, last) : 0);
}
const FANTASY = new Set(['QB', 'RB', 'WR', 'TE', 'K', 'DEF']);
function findPlayer(boardName){
  let best = null, fit = 0.75;
  for (const pid in playersRaw){ const x = playersRaw[pid]; if (!FANTASY.has(x.position)) continue;
    const f = nameFit(boardName, pid); if (f > fit){ fit = f; best = pid; } }
  return best;
}
// pair a team's picks (in their known order) with its board slots, both in order, skipping where needed
function align(cands, slots, fit, SKIP = 12){
  const n = cands.length, m = slots.length, INF = 1e9;
  const cost = (i, j) => fit ? fit(cands[i], slots[j]) : cands[i].est != null ? Math.abs(cands[i].est - slots[j].no) : Math.abs(i - j) * 4;
  const D = Array.from({length:n + 1}, () => new Array(m + 1).fill(INF)); D[0][0] = 0;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++){ const d = D[i][j]; if (d >= INF) continue;
    if (i < n && j < m) D[i + 1][j + 1] = Math.min(D[i + 1][j + 1], d + cost(i, j));
    if (i < n) D[i + 1][j] = Math.min(D[i + 1][j], d + SKIP);
    if (j < m) D[i][j + 1] = Math.min(D[i][j + 1], d + SKIP); }
  const pairs = []; for (let i = n, j = m; i > 0 || j > 0;){
    if (i && j && D[i][j] === D[i - 1][j - 1] + cost(i - 1, j - 1)){ pairs.push([i - 1, j - 1]); i--; j--; }
    else if (i && D[i][j] === D[i - 1][j] + SKIP) i--; else j--; }
  return pairs.reverse();
}
const boardLabel = uid => (cfg.cap?.owners?.[uid]?.tab || (cfg.formerOwners?.[uid] || '').split(/\s/)[0] || '').toLowerCase();
const sheetLabel = t => (t || '').toLowerCase().replace(/\s*\(.*$/, '').split(/\s/)[0];

async function buildDraft(L, S, txs, uidOf){
  const teams = L.settings.num_teams || 10;
  const real = [];
  for (const d of (await get(`/league/${L.league_id}/drafts`)) || []){
    const picks = ((await get(`/draft/${d.draft_id}/picks`)) || []).sort((a, b) => a.pick_no - b.pick_no);
    const kept = picks.filter(p => (rosterAt[`${S}-1-${p.roster_id}`] || []).includes(p.player_id)).length;
    if (picks.length && kept / picks.length >= 0.5) real.push(...picks.map(p => ({pid:p.player_id, rid:p.roster_id, t:d.start_time || 0, exp:p.metadata?.years_exp, round:p.round, slot:((p.pick_no - 1) % teams) + 1})));   // pick within the round (snake rounds reverse the team order)
  }
  // draft-day burst: commissioner adds in week 0/1, split where entries are more than 2 days apart
  const adds = txs.filter(t => t.type === 'commissioner' && (t.leg || 0) <= 1 && t.adds && !t.drops)
    .sort((a, b) => a.created - b.created).flatMap(t => Object.entries(t.adds).map(([pid, rid]) => ({pid, rid, t:t.created})));
  const bursts = []; for (const a of adds){ const b = bursts.at(-1); if (b && a.t - b.at(-1).t < 2 * 864e5) b.push(a); else bursts.push([a]); }
  const burst = bursts.sort((a, b) => b.length - a.length)[0] || [];
  // the commish sometimes moved a drafted player to another team afterwards (a pick traded
  // during the draft): within a week of the draft, follow those moves to the team he ended on
  if (burst.length){ const end = burst.at(-1).t + 7 * 864e5;
    for (const t of txs.filter(t => t.type === 'commissioner' && t.adds && t.drops && t.created >= burst[0].t && t.created <= end).sort((a, b) => a.created - b.created))
      for (const [pid, rid] of Object.entries(t.adds)) if (t.drops[pid] != null) for (const a of [...burst, ...real]) if (a.pid === pid) a.rid = rid; }
  // The commish's rule: a player he added to a team, still on that team in week 1, was drafted
  // by that team. So the last commissioner add (from the draft on) wins, if he was there in week 1.
  if (burst.length){ const last = {};
    for (const t of txs.filter(t => t.type === 'commissioner' && t.adds && t.created >= burst[0].t).sort((a, b) => a.created - b.created))
      for (const [pid, rid] of Object.entries(t.adds)) last[pid] = rid;
    for (const a of [...burst, ...real]) if (last[a.pid] != null && last[a.pid] !== a.rid && (rosterAt[`${S}-1-${last[a.pid]}`] || []).includes(a.pid)){ a.rid = last[a.pid]; a.moved = true; } }
  const seen = new Set(real.map(p => p.pid)), late = burst.length >= teams ? burst.filter(a => !seen.has(a.pid) && seen.add(a.pid)) : [];
  // entered team by team? (the average run of one team in a row is long)
  const runs = late.reduce((n, a, i) => n + (i && late[i - 1].rid === a.rid ? 0 : 1), 0);
  const ordered = late.length < 2 || late.length / runs < 2;
  // entered team by team: a player moved to another team afterwards goes after that team's own picks
  if (!ordered) late.sort((a, b) => !!a.moved - !!b.moved);

  const firstPts = (pid, uid) => { let pts = 0, started = 0, weeks = 0;
    for (let w = 1; w <= 18; w++){ const m = (weekly[`${S}-${w}`] || []).find(x => x.uid === uid && x.players.includes(pid)); if (!m) continue;
      weeks++; pts += m.pp[pid] || 0; const k = m.starters.indexOf(pid); if (k >= 0) started += m.sp[k] || 0; }
    return {pts:r2(pts), started:r2(started), weeks}; };
  const mk = (p, no) => { const pl = P(p.pid), uid = uidOf[p.rid];
    const exp = p.exp != null && p.exp !== '' ? +p.exp : (playersRaw[p.pid]?.years_exp != null ? playersRaw[p.pid].years_exp - (NOW_SEASON - S) : null);
    // Sleeper picks keep Sleeper's own round and slot (exact); entered picks get an estimate from the order
    return {no, exact: !!p.round, round: p.round || (no ? Math.ceil(no / teams) : null), slot: p.slot || (no ? ((no - 1) % teams) + 1 : null), rid:p.rid, uid, pid:p.pid,
      name:pl.name, pos:pl.pos, rookie: exp === 0, ...firstPts(p.pid, uid)}; };
  const board = BOARDS[S];
  if (board) return fromBoard(L, S, board, real, late, ordered, mk, uidOf, burst);
  const picks = [...real.map((p, i) => mk(p, i + 1)), ...late.map((p, i) => mk(p, ordered ? real.length + i + 1 : null))];
  const source = !picks.length ? 'none' : !late.length ? 'sleeper' : !real.length ? (ordered ? 'entered' : 'entered-by-team')
    : (ordered ? 'sleeper+entered' : 'sleeper+entered-by-team');
  const when = (real[0]?.t || burst[0]?.t) || null;
  return {season:S, date: when ? new Date(when).toISOString().slice(0, 10) : null, teams, source, sleeperRounds: Math.max(0, ...real.map(p => p.round)), numbered: picks.filter(p => p.no).length, picks};
}
function fromBoard(L, S, board, real, late, ordered, mk, uidOf, burst){
  const teams = L.settings.num_teams || 10;
  const ridOf = {}; for (const [rid, uid] of Object.entries(uidOf)) ridOf[boardLabel(uid)] = +rid;
  // a team the board calls by an old owner's name (one left over on each side): pair them up
  const sheetTeams = [...new Set(board.slots.filter(s => s.team).map(s => sheetLabel(s.team)))];
  const lostS = sheetTeams.filter(l => ridOf[l] == null), lostR = Object.keys(ridOf).filter(l => !sheetTeams.includes(l));
  if (lostS.length === 1 && lostR.length === 1) ridOf[lostS[0]] = ridOf[lostR[0]];
  const cands = [...real.map((p, i) => ({...p, est:i + 1})), ...late.map((p, i) => ({...p, round:null, slot:null, est: ordered ? real.length + i + 1 : null}))];
  const used = new Set(), out = [], warn = [];
  const place = (c, s) => { used.add(c); out.push({...mk({...c, round:s.round, slot:s.slot}, s.no), exact:true, fromBoard:true}); };
  // 1. board cells with a player's name
  for (const s of board.slots.filter(s => s.player)){
    let best = null, fit = 0;
    const own = ridOf[sheetLabel(s.team)];
    for (const c of cands) if (!used.has(c)){ const f = nameFit(s.player, c.pid); if (f > fit && f >= (c.rid === own ? 0.4 : 0.55)){ fit = f; best = c; } }
    if (best){ if (s.team && best.rid !== own) warn.push(`${S} #${s.no} ${s.player}: board says ${s.team}, Sleeper roster says ${boardLabel(uidOf[best.rid])}`); place(best, s); continue; }
    // not added on Sleeper on draft day: the board's team, else whoever had him in week 1
    const pid = findPlayer(s.player);
    const rid = ridOf[sheetLabel(s.team)] ?? (pid && +Object.keys(uidOf).find(r => [1, 2].some(w => (rosterAt[`${S}-${w}-${r}`] || []).includes(pid))));
    if (pid && rid) place({pid, rid, exp:null}, s); else warn.push(`${S} #${s.no} ${s.player} (${s.team}): no matching player`);
  }
  // 2. board cells with only the team. Picks entered as the draft happened: line up the whole
  //    entry order with the board order, team by team, keeping both in order.
  let open = board.slots.filter(s => !s.player && ridOf[sheetLabel(s.team)] != null);
  // players drafted on Sleeper came first: each takes its team's earliest open pick, in Sleeper order
  for (const c of cands.slice(0, real.length)) if (!used.has(c)){
    const s = open.find(x => ridOf[sheetLabel(x.team)] === c.rid && !out.some(p => p.no === x.no));
    if (s) place(c, s);
  }
  open = open.filter(s => !out.some(p => p.no === s.no));
  if (ordered){
    const A = cands.filter(c => !used.has(c)), B = open, n = A.length, m = B.length;
    const D = Array.from({length:n + 1}, () => new Float64Array(m + 1));
    const hit = (i, j) => A[i].rid === ridOf[sheetLabel(B[j].team)] ? 1000 - Math.min(999, Math.abs(A[i].est - B[j].no)) : -1;
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--){ const h = hit(i, j); D[i][j] = Math.max(D[i + 1][j], D[i][j + 1], h > 0 ? h + D[i + 1][j + 1] : 0); }
    for (let i = 0, j = 0; i < n && j < m;){ const h = hit(i, j);
      if (h > 0 && D[i][j] === h + D[i + 1][j + 1]){ place(A[i], B[j]); i++; j++; } else if (D[i][j] === D[i + 1][j]) i++; else j++; }
    open = open.filter(s => !out.some(p => p.no === s.no));
  }
  //    what's left (or entered team by team): each team's picks fill its own slots in order
  for (const [label, rid] of Object.entries(ridOf)){
    const cs = cands.filter(c => !used.has(c) && c.rid === rid), ss = open.filter(s => sheetLabel(s.team) === label);
    for (const [i, j] of align(cs, ss)) place(cs[i], ss[j]);
  }
  const unknown = sheetTeams.filter(l => ridOf[l] == null);
  if (unknown.length) warn.push(`${S}: board teams with no Sleeper owner: ${unknown.join(', ')}`);
  // 2b. The commish sometimes added a player late, but never before he was picked. Where the draft
  //     had got to when a player was added = the furthest pick among players added before him. If a
  //     team has a player sitting well past that point (a pick that hadn't come up yet), re-pair
  //     that team's entered picks with its slots: late is fine, early is not.
  const EARLY = 6;   // picks were entered in small batches, so a few spots early is normal
  if (ordered){
    const lateC = cands.slice(real.length), noOf = c => out.find(p => p.pid === c.pid)?.no || 0;
    let far = Math.max(0, ...cands.slice(0, real.length).map(noOf)); const at = new Map();
    for (const c of lateC){ at.set(c, far); far = Math.max(far, noOf(c)); }
    for (const rid of new Set(lateC.map(c => c.rid))){
      const cs = lateC.filter(c => c.rid === rid && !board.slots.some(s => s.player && out.some(p => p.pid === c.pid && p.no === s.no)));
      if (!cs.some(c => used.has(c) && noOf(c) > at.get(c) + EARLY)) continue;
      for (const c of cs){ const k = out.findIndex(p => p.pid === c.pid); if (k >= 0) out.splice(k, 1); used.delete(c); }
      const taken = new Set(out.map(p => p.no));
      const ss = board.slots.filter(s => ridOf[sheetLabel(s.team)] === rid && !s.player && !taken.has(s.no));
      // too early is the worst fit, but still better than leaving a player off the board
      const fit = (c, s) => { const d = s.no - at.get(c); return d > EARLY ? 15 + d / 2 : d > 0 ? d : -d / 2; };
      for (const [i, j] of align(cs, ss, fit, 30)) place(cs[i], ss[j]);
    }
  }
  // 2c. Picks traded during the draft: a player still without a pick, added right when another
  //     team's pick came up that has no player, was drafted with that pick.
  if (ordered){
    const lateC = cands.slice(real.length), noOf = c => out.find(p => p.pid === c.pid)?.no;
    for (const [i, c] of lateC.entries()){ if (used.has(c)) continue;
      const lo = Math.max(0, ...lateC.slice(0, i).map(noOf).filter(Boolean)), hi = Math.min(1e9, ...lateC.slice(i + 1).map(noOf).filter(Boolean).filter(n => n > lo));
      const s = board.slots.filter(x => !x.player && x.no > lo - EARLY && x.no < hi && !out.some(p => p.no === x.no))
        .sort((a, b) => Math.abs(a.no - lo) - Math.abs(b.no - lo))[0];
      if (s) place(c, s);
    }
  }
  // 3. draft-day adds the board doesn't have: kept, without a number
  for (const c of cands) if (!used.has(c)) out.push(mk({...c, round:null, slot:null}, null));
  for (const w of warn) console.warn('  draft board: ' + w);
  out.sort((a, b) => (a.no ?? 1e9) - (b.no ?? 1e9));
  const named = board.slots.filter(s => s.player).length;
  const when = (real[0]?.t || burst[0]?.t) || null;
  return {season:S, date: when ? new Date(when).toISOString().slice(0, 10) : null, teams, source: named >= board.slots.length * 0.9 ? 'board' : named ? 'board+named' : 'board+entered',
    sleeperRounds:0, numbered: out.filter(p => p.no).length, boardPicks: board.slots.length, picks: out};
}

const nicks = {};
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
  // player nicknames owners set in Sleeper (roster metadata p_nick_<pid>), per season, for data/nicknames.json
  for (const r of rosters) for (const [k, v] of Object.entries(r.metadata || {})){
    const nick = String(v || '').trim(); if (!k.startsWith('p_nick_') || !nick || !r.owner_id) continue;
    const pid = k.slice(7), e = nicks[`${r.owner_id}|${pid}|${nick}`] ??= {uid:r.owner_id, pid, nick, seasons:[]};
    e.seasons.push(S); if (current) e.current = true; }
  for (const u of users){
    const o = owners[u.user_id] ??= {uid:u.user_id, seasons:{}};
    o.name = u.display_name; o.avatar = u.avatar || o.avatar || null;
    o.seasons[S] = {team:(u.metadata?.team_name || u.display_name).trim()};
  }
  const T = {};
  for (const r of rosters) T[r.roster_id] = {uid:r.owner_id, rid:r.roster_id, w:0, l:0, t:0, mw:0, ml:0, pf:0, pa:0,
    ss:{correct:0, slots:0, lost:0, weeks:0}};

  // games, median games, start/sit
  mups.forEach((list, i) => { for (const m of list || []) for (const pid of m.players || []) hold(pid, uidOf[m.roster_id], S * 100 + i + 1); });
  for (const t of txs) if (t.status === 'complete') for (const [pid, rid] of Object.entries(t.adds || {})) hold(pid, uidOf[rid], S * 100 + (t.leg || 0) + (t.created || 0) / 1e15);
  for (const t of txs) if ((t.type === 'waiver' || t.type === 'free_agent') && t.status === 'complete')
    for (const [pid, rid] of Object.entries(t.drops || {})) cuts.push({season:S, week:t.leg || 0, pid, uid:uidOf[rid]});
  for (const t of txs) if ((t.type === 'waiver' || t.type === 'free_agent') && t.status === 'complete')
    for (const rid of t.roster_ids || []) if (uidOf[rid]) moves.push({season:S, uid:uidOf[rid], type:t.type});
  for (const t of txs) if (t.type === 'waiver' && (t.status === 'complete' || t.status === 'failed'))
    for (const [pid, rid] of Object.entries(t.adds || {})) claims.push({season:S, week:t.leg || 0, run:t.status_updated || t.created || 0, pid,
      uid:uidOf[rid], bid:t.settings?.waiver_bid || 0, won:t.status === 'complete'});
  // winners-bracket games (the title playoffs, 3rd place included; not the Toilet Bowl or the grudge match): week-rid -> round name
  const wbr = {}, wbRounds = Math.max(0, ...(wb || []).map(m => m.r));
  for (const m of wb || []) if (m.p !== 5) for (const rid of [m.t1, m.t2]) if (rid)
    wbr[`${poStart + m.r - 1}-${rid}`] = m.p === 3 ? '3rd place' : m.r === wbRounds ? 'Final' : m.r === wbRounds - 1 ? 'Semifinal' : 'Quarterfinal';
  mups.forEach((list, i) => {
    const wk = i + 1; if (!list?.length) return;
    const reg = wk < poStart;
    weekly[`${S}-${wk}`] = list.map(m => ({rid:m.roster_id, uid:uidOf[m.roster_id], players:m.players || [], pp:m.players_points || {}, starters:m.starters || [], sp:m.starters_points || [], pts:m.points || 0, mid:m.matchup_id ?? null, reserve:m.reserve || [], po:!reg, wb:wbr[`${wk}-${m.roster_id}`] || null}));
    for (const m of list) rosterAt[`${S}-${wk}-${m.roster_id}`] = m.players || [];
    const by = {}; for (const m of list) if (m.matchup_id != null) (by[m.matchup_id] ??= []).push(m);
    for (const [a, b] of Object.values(by)){
      if (!a || !b) continue;
      games.push([S, wk, uidOf[a.roster_id], r2(a.points), uidOf[b.roster_id], r2(b.points), reg ? 0 : 1, ...(wbr[`${wk}-${a.roster_id}`] ? [wbr[`${wk}-${a.roster_id}`]] : [])]);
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
    champion: done && fin?.w ? uidOf[fin.w] : null, runnerUp: done && fin?.l ? uidOf[fin.l] : null, third: done && third?.w ? uidOf[third.w] : null, fourth: done && third?.l ? uidOf[third.l] : null,
    toiletWinner: done && tb?.w ? uidOf[tb.w] : null, toiletLoser: done && tb?.l ? uidOf[tb.l] : null,
    topSeed: seeds[0]?.uid, lowestSeed: lastDone >= poStart - 1 ? seeds.at(-1)?.uid : null,
    teams: seeds.map(t => ({uid:t.uid, rid:t.rid, seed:t.seed, w:t.w, l:t.l, t:t.t, mw:t.mw, ml:t.ml, pf:r2(t.pf), pa:r2(t.pa),
      ss: t.ss.slots ? {pct: r2(t.ss.correct / t.ss.slots * 100), correct:t.ss.correct, slots:t.ss.slots, lostPerWeek: r2(t.ss.lost / t.ss.weeks), weeks:t.ss.weeks} : null}))});

  // "would-be champ": a team that missed the playoffs but, every playoff week, outscored every team still alive for the
  // title (bye teams count in round 1). Kept only when someone did it; the Trophies card shows it.
  if (done && fin?.w && wb?.length){
    const po = new Set(wb.flatMap(m => [m.t1, m.t2]).filter(Boolean)), rounds = Math.max(...wb.map(m => m.r));
    const pts = (wk, rid) => (mups[wk - 1] || []).find(m => m.roster_id === rid)?.points || 0;
    const hot = [];
    for (const rid of Object.keys(T).map(Number).filter(r => !po.has(r))){
      const weeks = [];
      for (let r = 1; r <= rounds; r++){
        const wk = poStart + r - 1, out = new Set(wb.filter(m => m.r < r && (!m.p || m.p === 1) && m.l).map(m => m.l));
        const best = [...po].filter(x => !out.has(x)).map(x => ({rid:x, pts:pts(wk, x)})).sort((a, b) => b.pts - a.pts)[0];
        weeks.push({week:wk, pts:r2(pts(wk, rid)), best:r2(best.pts), bestUid:uidOf[best.rid]});
      }
      if (weeks.every(w => w.pts > w.best)) hot.push({uid:uidOf[rid], weeks});
    }
    if (hot.length) seasons.at(-1).hotMiss = hot;
  }
  drafts.push(await buildDraft(L, S, txs, uidOf));
  for (const p of drafts.at(-1).picks) hold(p.pid, p.uid, S * 100);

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

// trades the commish made by hand (commissioner roster moves), which Sleeper doesn't list as trades
try { const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'manual-trades.json'), 'utf8')).trades || [];
  for (const m of man) if (!trades.some(t => t.id === m.id)) trades.push({id:m.id, season:m.season, week:m.week, created:m.created, manual:true, note:m.note || null,
    sides:m.sides.map(s => ({rid:seasons.find(x => x.season === m.season)?.teams.find(t => t.uid === (s.outcomeUid || s.uid))?.rid ?? null,
      uid:s.uid, ...(s.outcomeUid ? {outcomeUid:s.outcomeUid} : {}), players:[...s.players], picks:s.picks.map(k => ({...k})), faab:0}))});
  trades.sort((a, b) => a.created - b.created);
} catch (e) { if (e.code !== 'ENOENT') throw e; }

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
    s.players = s.players.map(pid => { const p = P(pid); return {pid, name:p.name, pos:p.pos, nflTeamNow:p.team, age:ageAt(p.born, t.created), ...outlook(pid, s.outcomeUid || s.uid, t.created, t.season, t.week || 1)}; });
  }
}

/* ---------- what traded picks became ----------
   The board (the commish's sheet) is the record. Each pick's original owner comes from, in order:
   the board's "(via X)" notes, last season's playoff finish (picks 7-10), and which team used that
   spot in most rounds (most picks are never traded). Draft order by the by-laws: rounds 1-2 go
   lottery winners, the other lottery teams by odds, 3rd place winner, 3rd place loser, runner-up,
   champion. From round 3 it snakes on lottery odds: round 3 runs backwards, round 4 forwards...
   The playoff teams' order in rounds 3+ is read from the board, since it hasn't always matched. */
const labelsFor = S => { const se = seasons.find(x => x.season === S); const m = {};
  for (const t of se?.teams || []) m[boardLabel(t.uid)] = t.rid; return m; };
const lev = (a, b) => { const d = Array.from({length:a.length + 1}, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] !== b[j - 1])); return d[a.length][b.length]; };
const laneOf = (no) => { const r = Math.ceil(no / 10), k = (no - 1) % 10; return r <= 2 ? ['A', k] : ['C', r % 2 ? 9 - k : k]; };
const ORDER = {};
for (const [S, b] of Object.entries(BOARDS).map(([k, v]) => [+k, v])){
  const lab = labelsFor(S); if (!Object.keys(lab).length) continue;
  const sheetTeams = [...new Set(b.teams.map(sheetLabel))];
  const lostS = sheetTeams.filter(l => lab[l] == null), lostR = Object.keys(lab).filter(l => !sheetTeams.includes(l));
  if (lostS.length === 1 && lostR.length === 1) lab[lostS[0]] = lab[lostR[0]];
  const ridOfName = n => { const l = sheetLabel(n); if (lab[l] != null) return lab[l];
    const near = Object.keys(lab).filter(k => lev(k, l) <= 1); return near.length === 1 ? lab[near[0]] : null; };
  const votes = {A:Array.from({length:10}, () => ({})), C:Array.from({length:10}, () => ({}))};
  const vote = (no, rid, w) => { if (rid == null) return; const [set, l] = laneOf(no); votes[set][l][rid] = (votes[set][l][rid] || 0) + w; };
  for (const c of b.cells || []){
    const slot = b.slots.find(x => x.no === c.no);
    if (slot?.player){ vote(c.no, ridOfName(slot.team), 1); continue; }
    const t = c.text.replace(/<[^>]*>/g, ''), via = [...t.matchAll(/via\s+([A-Za-z]+(?:\s+I\b)?)/g)].map(m => m[1]);
    vote(c.no, ridOfName(via.length ? via.at(-1) : t.split('(')[0].trim()), via.length ? 3 : 2);
  }
  const prev = seasons.find(x => x.season === S - 1), rid = uid => seasons.find(x => x.season === S)?.teams.find(t => t.uid === uid)?.rid;
  // picks 7-10 of rounds 1-2 follow last season's playoff finish. Later rounds go by the board
  // alone: in some years (2026) the playoff teams' order changes after round 2.
  const playoff = prev ? [prev.third, prev.fourth, prev.runnerUp, prev.champion].map(rid) : [];
  const assign = (v, allowed) => { const cells = []; v.forEach((x, l) => Object.entries(x).forEach(([r, c]) => (!allowed || allowed.includes(+r)) && cells.push([c, l, +r])));
    cells.sort((a, b) => b[0] - a[0]); const O = Array(10).fill(null), taken = new Set();
    for (const [, l, r] of cells) if (O[l] == null && !taken.has(r)){ O[l] = r; taken.add(r); } return O; };
  const fill = (O, pool) => { const left = pool.filter(r => !O.includes(r)); return O.map(r => r ?? left.shift() ?? null); };
  const all = [...new Set(Object.values(lab))];
  const C = fill(assign(votes.C), all);
  // rounds 1-2: picks 7-10 are the same playoff teams; 1-6 are the lottery teams in drawn order
  const top4 = playoff.length === 4 && playoff.every(r => r != null) ? playoff : C.slice(6);
  const lottery = all.filter(r => !top4.includes(r));
  const A = [...fill(assign(votes.A.slice(0, 6), lottery).slice(0, 6), lottery), ...top4];
  ORDER[S] = {A, C};
}
const pickNo = (S, round, origRid) => { const o = ORDER[S]; if (!o) return null;
  const O = round <= 2 ? o.A : o.C, l = O.indexOf(origRid); if (l < 0) return null;
  const k = round <= 2 || round % 2 === 0 ? l : 9 - l; return (round - 1) * 10 + k + 1; };
const lastDraft = Math.max(...drafts.filter(d => d.picks.length).map(d => d.season));
function careerFor(pid, uid, fromSeason){ let started = 0, weeks = 0;
  for (const [s, w] of weekList) if (s >= fromSeason){ const m = (weekly[`${s}-${w}`] || []).find(x => x.uid === uid && x.players.includes(pid));
    if (!m) continue; weeks++; const k = m.starters.indexOf(pid); if (k >= 0) started += m.sp[k] || 0; }
  return {startedSince:r2(started), weeksSince:weeks}; }
function pickBecame(k){
  if (k.season > lastDraft) return {became:{status:'not drafted yet'}};
  const no = pickNo(k.season, k.round, k.fromRid); if (!no) return {became:{status:'unknown'}};
  const at = {no, round:k.round, slot:(no - 1) % 10 + 1};
  const p = drafts.find(d => d.season === k.season)?.picks.find(x => x.no === no);
  if (p) return {became:{status:'player', ...at, pid:p.pid, name:p.name, pos:p.pos, rookie:p.rookie, by:p.uid, firstSeason:{started:p.started, weeks:p.weeks}, ...careerFor(p.pid, p.uid, k.season)}};
  const cell = BOARDS[k.season]?.cells?.find(c => c.no === no);
  return {became:{status: cell ? 'skipped' : 'unused', ...at}};   // skipped: that team's roster was already full
}
for (const t of trades) for (const s of t.sides) for (const k of s.picks) Object.assign(k, pickBecame(k));

/* ---------- each started player's NFL team that week (for QB stacks) ---------- */
// From Sleeper's weekly stats, which name the team a player played for in that game. Kept in data/starter-teams.json
// ("season-week" -> pid -> team) for the starters only; past weeks never change, so only new and recent weeks are fetched.
const TEAMS_FILE = path.join(ROOT, 'data', 'starter-teams.json');
let TEAMAT = {}; try { TEAMAT = JSON.parse(fs.readFileSync(TEAMS_FILE, 'utf8')); } catch {}
async function starterTeams(){
  const cur = Math.max(...seasons.map(x => x.season)), curDone = seasons.find(x => x.season === cur)?.weeksDone || 0;
  const keys = Object.keys(weekly).filter(k => { const [S, wk] = k.split('-').map(Number);
    return !TEAMAT[k] || (S === cur && wk >= curDone - 1); });
  await pool(keys, 4, async k => {
    const [S, wk] = k.split('-').map(Number), want = new Set(weekly[k].flatMap(m => m.starters).filter(p => p && p !== '0'));
    let rows; try { const r = await fetch(`https://api.sleeper.app/stats/nfl/${S}/${wk}?season_type=regular`); rows = r.ok ? await r.json() : null; } catch { rows = null; }
    if (!Array.isArray(rows)) return;
    const m = {}; for (const x of rows) if (want.has(x.player_id) && x.team) m[x.player_id] = x.team;
    TEAMAT[k] = m;
  });
  fs.writeFileSync(TEAMS_FILE, JSON.stringify(Object.fromEntries(Object.keys(TEAMAT).sort().map(k => [k, TEAMAT[k]]))).replace(/\},"/g, '},\n"'));
}
await starterTeams();

/* ---------- records: top 3s for team weeks, seasons, positions and the bench ---------- */
// Counts every week a team had a matchup (regular season and playoffs, Toilet Bowl included).
// Ties at the same score (lots of 0s) collapse into one line with a count, so a list never fills up with zeros.
function records(){
  const POS = ['QB','RB','WR','TE','K','DEF'];
  const weeks = [], starts = [], bench = [], stacks = [];
  for (const [key, list] of Object.entries(weekly)){
    const [S, wk] = key.split('-').map(Number);
    for (const m of list){
      if (m.mid == null || !m.uid) continue;
      weeks.push({uid:m.uid, season:S, week:wk, pts:r2(m.pts), po:m.po});
      const on = new Set();
      m.starters.forEach((pid, k) => { if (!pid || pid === '0') return; on.add(pid);
        const pos = P(pid).pos; if (POS.includes(pos)) starts.push({uid:m.uid, pid, name:P(pid).name, pos, season:S, week:wk, pts:r2(m.sp[k] || 0), po:m.po, ...(m.wb ? {wb:m.wb} : {})}); });
      // QB stacks: a started QB plus a started RB, WR or TE from the same NFL team that week
      const tm = TEAMAT[key] || {}, st = m.starters.map((pid, k) => ({pid, pos:P(pid).pos, pts:r2(m.sp[k] || 0), team:tm[pid]})).filter(x => x.pid && x.pid !== '0' && x.team);
      for (const q of st.filter(x => x.pos === 'QB')) for (const y of st.filter(x => ['RB','WR','TE'].includes(x.pos) && x.team === q.team))
        stacks.push({uid:m.uid, season:S, week:wk, team:q.team, pts:r2(q.pts + y.pts), qb:{pid:q.pid, name:P(q.pid).name, pts:q.pts},
          mate:{pid:y.pid, name:P(y.pid).name, pos:y.pos, pts:y.pts}, po:m.po, ...(m.wb ? {wb:m.wb} : {})});
      for (const pid of m.players){ if (on.has(pid) || m.reserve.includes(pid)) continue;
        const pos = P(pid).pos; if (POS.includes(pos)) bench.push({uid:m.uid, pid, name:P(pid).name, pos, season:S, week:wk, pts:r2(m.pp[pid] || 0), po:m.po}); }
    }
  }
  // NFL-team loyalty. A starter's team that week comes from TEAMAT; a defense is its own team; a starter with no stats
  // row that week (inactive) takes his team from the nearest week of that season he has one.
  const teamOf = (key, pid) => { if (/^[A-Z]{2,3}$/.test(pid)) return pid; if (TEAMAT[key]?.[pid]) return TEAMAT[key][pid];
    const [S, wk] = key.split('-').map(Number);
    for (let d = 1; d < 19; d++) for (const w of [wk - d, wk + d]) { const t = TEAMAT[`${S}-${w}`]?.[pid]; if (t) return t; }
    return null; };
  const oneTeam = [], loyal = {};
  for (const [key, list] of Object.entries(weekly)){
    const [S, wk] = key.split('-').map(Number);
    for (const m of list){
      if (m.mid == null || !m.uid || !m.starters.length) continue;
      const n = {}, L = loyal[m.uid] ||= {slots:0, by:{}};
      L.slots += m.starters.length;
      for (const pid of m.starters){ if (!pid || pid === '0') continue; const t = teamOf(key, pid); if (!t) continue;
        n[t] = (n[t] || 0) + 1; L.by[t] = (L.by[t] || 0) + 1; }
      const best = Math.max(0, ...Object.values(n));
      for (const [t, c] of Object.entries(n)) if (c === best && c > 1)
        oneTeam.push({uid:m.uid, season:S, week:wk, team:t, n:c, of:m.starters.length, pct:r2(100 * c / m.starters.length), po:m.po, ...(m.wb ? {wb:m.wb} : {}),
          players:m.starters.map((pid, k) => [pid, k]).filter(([pid]) => pid && pid !== '0' && teamOf(key, pid) === t).map(([pid, k]) => ({name:P(pid).name, pos:P(pid).pos, pts:r2(m.sp[k] || 0)}))});
    }
  }
  const NFL = [...new Set(Object.values(TEAMAT).flatMap(Object.values))].filter(t => /^[A-Z]{2,3}$/.test(t)).sort();
  // each owner's most-started player (defenses left out), ties included
  const favPlayer = {};
  for (const x of starts) if (x.pos !== 'DEF'){ const f = favPlayer[x.uid] ||= {}; const e = f[x.pid] ||= {pid:x.pid, name:x.name, pos:x.pos, n:0, pts:0}; e.n++; e.pts += x.pts; }
  const teamLoyalty = Object.entries(loyal).map(([uid, L]) => {
    const all = NFL.map(t => ({team:t, n:L.by[t] || 0, pct:r2(100 * (L.by[t] || 0) / L.slots)}));
    const hi = Math.max(...all.map(x => x.n)), lo = Math.min(...all.map(x => x.n));
    const fp = Object.values(favPlayer[uid] || {}), top = Math.max(0, ...fp.map(x => x.n));
    return {uid, slots:L.slots, most:all.filter(x => x.n === hi), least:all.filter(x => x.n === lo),
      player:fp.filter(x => x.n === top).map(x => ({...x, pts:r2(x.pts)}))};
  }).sort((a, b) => b.slots - a.slots);
  // top n, where a score shared by more than two entries becomes one {pts, count} line
  const top = (list, dir, n = 3) => {
    const sorted = [...list].sort((a, b) => dir * (b.pts - a.pts)), out = [];
    for (let i = 0; i < sorted.length && out.length < n; ){
      let j = i; while (j < sorted.length && sorted[j].pts === sorted[i].pts) j++;
      if (j - i > 2) out.push({pts:sorted[i].pts, count:j - i, ...(sorted[i].pts !== 0 ? {who:sorted.slice(i, j).map(x => x.uid)} : {})});
      else out.push(...sorted.slice(i, j).slice(0, n - out.length));
      i = j;
    }
    return out;
  };
  const byPos = (list, dir) => Object.fromEntries(POS.map(p => [p, top(list.filter(x => x.pos === p), dir)]));
  // seasons count once the regular season is over
  const full = seasons.filter(x => x.weeksDone >= x.playoffStart - 1)
    .flatMap(x => x.teams.map(t => ({uid:t.uid, season:x.season, pf:r2(t.pf), pa:r2(t.pa), w:t.w, l:t.l})));
  const seasonTop = (k, dir) => [...full].sort((a, b) => dir * (b[k] - a[k])).slice(0, 3);
  // best regular seasons by a player who was on the same team's roster every week of it (IR counts),
  // counting all his points, started or on the bench
  const kept = [];
  for (const x of seasons.filter(x => x.weeksDone >= x.playoffStart - 1)){
    const wks = Array.from({length:x.playoffStart - 1}, (_, i) => weekly[`${x.season}-${i + 1}`] || []);
    if (wks.some(l => !l.length)) continue;
    for (const m0 of wks[0]){
      if (!m0.uid) continue;
      for (const pid of m0.players){
        const pos = P(pid).pos; if (!POS.includes(pos)) continue;
        let total = 0, started = 0, stayed = true;
        for (const l of wks){ const m = l.find(y => y.rid === m0.rid);
          if (!m || !m.players.includes(pid)){ stayed = false; break; }
          const v = m.pp[pid] || 0; total += v; if (m.starters.includes(pid)) started += v; }
        if (stayed) kept.push({uid:m0.uid, pid, name:P(pid).name, pos, season:x.season, pts:r2(total), started:r2(started), weeks:wks.length});
      }
    }
  }
  // longest win streaks, regular season only, carrying over from one season to the next.
  // h2h: won the matchup; median: beat the week's median; both: won the matchup and beat the median.
  // Median games started in 2023, so the median and both streaks count from then. A tie ends a streak.
  const res = {h2h:[], median:[], both:[]};                // per week: {season, week, won:{uid: true|false}}
  for (const x of seasons) for (let wk = 1; wk <= Math.min(x.weeksDone, x.playoffStart - 1); wk++){
    const gs = games.filter(g => g[0] === x.season && g[1] === wk && !g[6]);
    if (!gs.length) continue;
    const h = {}; for (const [, , a, pa, b, pb] of gs){ h[a] = pa > pb; h[b] = pb > pa; }
    res.h2h.push({season:x.season, week:wk, won:h});
    if (!x.median) continue;
    const sc = gs.flatMap(g => [g[3], g[5]]).sort((p, q) => q - p), half = Math.floor(sc.length / 2), cut = (sc[half - 1] + sc[half]) / 2;
    const md = {}, bo = {};
    for (const [, , a, pa, b, pb] of gs) for (const [u, v] of [[a, pa], [b, pb]]){ md[u] = v > cut; bo[u] = md[u] && h[u]; }
    res.median.push({season:x.season, week:wk, won:md}); res.both.push({season:x.season, week:wk, won:bo});
  }
  const longest = list => {
    const run = {}, best = [];
    const close = (u, r) => { if (!r?.len) return; if (!best.length || r.len > best[0].len) best.splice(0, best.length, r); else if (r.len === best[0].len) best.push(r); };
    for (const w of list){
      for (const [u, won] of Object.entries(w.won)){
        if (won){ const r = run[u] ??= {uid:u, len:0, from:{season:w.season, week:w.week}}; r.len++; r.to = {season:w.season, week:w.week}; }
        else { close(u, run[u]); delete run[u]; }
      }
    }
    // streaks that ran through the last week played are still going: they carry into the next game, even next season
    const last = list.at(-1), live = [];
    for (const [u, r] of Object.entries(run)){ r.active = r.to.season === last.season && r.to.week === last.week; close(u, r);
      if (r.active && (!live.length || r.len > live[0].len)) live.splice(0, live.length, r); else if (r.active && r.len === live[0].len) live.push(r); }
    return {best, live};
  };
  const ws = {h2h:longest(res.h2h), median:longest(res.median), both:longest(res.both)};
  const winStreak = Object.fromEntries(Object.entries(ws).map(([k, v]) => [k, v.best]));
  const activeStreak = Object.fromEntries(Object.entries(ws).map(([k, v]) => [k, v.live]));
  // most-traveled players: the most different owners, top 3 counts (ties included). Skill positions only:
  // kickers and defenses get streamed every week, which would bury everyone else.
  const travel = Object.entries(held).filter(([pid]) => ['QB','RB','WR','TE'].includes(P(pid).pos))
    .map(([pid, h]) => ({pid, name:P(pid).name, pos:P(pid).pos, count:Object.keys(h).length,
      owners:Object.entries(h).sort((a, b) => a[1] - b[1]).map(([uid, t]) => ({uid, season:Math.floor(t / 100)}))}))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  // the top 3, plus anyone tied with the third
  const journeymen = travel.length ? travel.filter(x => x.count >= travel[Math.min(2, travel.length - 1)].count) : [];
  // waivers: each player's claims in one waiver run (the same week and processing time) are one bidding war
  const top3 = (list, k) => list.length ? list.filter(x => x[k] >= list[Math.min(2, list.length - 1)][k]) : [];
  const wars = {};
  for (const c of claims){ const g = wars[`${c.season}|${c.week}|${c.run}|${c.pid}`] ??= {season:c.season, week:c.week, pid:c.pid, bids:[]};
    if (c.uid && !g.bids.some(b => b.uid === c.uid)) g.bids.push({uid:c.uid, bid:c.bid, won:c.won}); }
  const card = g => ({pid:g.pid, name:P(g.pid).name, pos:P(g.pid).pos, season:g.season, week:g.week,
    bids:g.bids.slice().sort((a, b) => b.won - a.won || b.bid - a.bid)});
  // the biggest winning bids, with who else bid; the most owners claiming one player at once
  // most-cut players by position: how many times owners dropped him, and who did it
  const cutBy = {};
  for (const c of cuts){ const x = cutBy[c.pid] ??= {pid:c.pid, name:P(c.pid).name, pos:P(c.pid).pos, count:0, by:{}, first:c.season, last:c.season};
    x.count++; if (c.uid) x.by[c.uid] = (x.by[c.uid] || 0) + 1; x.first = Math.min(x.first, c.season); x.last = Math.max(x.last, c.season); }
  const mostCut = {};
  for (const pos of ['QB','RB','WR','TE','K','DEF']) mostCut[pos] = top3(Object.values(cutBy).filter(x => x.pos === pos)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)), 'count')
    .map(x => ({...x, by:Object.entries(x.by).sort((a, b) => b[1] - a[1]).map(([uid, n]) => ({uid, n}))}));
  // most starts by position: every week a player sat in a starting spot (regular season and playoffs), and who started him
  const startBy = {};
  for (const x of starts){ const a = startBy[x.pid] ??= {pid:x.pid, name:x.name, pos:x.pos, count:0, by:{}, first:x.season, last:x.season};
    a.count++; a.pts = (a.pts || 0) + x.pts; a.by[x.uid] = (a.by[x.uid] || 0) + 1; a.pb ??= {}; a.pb[x.uid] = (a.pb[x.uid] || 0) + x.pts; a.first = Math.min(a.first, x.season); a.last = Math.max(a.last, x.season); }
  // most career points by position, counting only points scored in a starting spot, and which owners got them
  const mostPoints = {};
  for (const pos of POS) mostPoints[pos] = top3(Object.values(startBy).filter(x => x.pos === pos).map(x => ({...x, pts:r2(x.pts)}))
    .sort((a, b) => b.pts - a.pts || a.name.localeCompare(b.name)), 'pts')
    .map(({by, pb, ...x}) => ({...x, by:Object.entries(pb).sort((a, b) => b[1] - a[1]).map(([uid, v]) => ({uid, pts:r2(v), n:by[uid]}))}));
  const mostStarts = {};
  for (const pos of POS) mostStarts[pos] = top3(Object.values(startBy).filter(x => x.pos === pos)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)), 'count')
    .map(({pb, ...x}) => ({...x, pts:r2(x.pts), by:Object.entries(x.by).sort((a, b) => b[1] - a[1]).map(([uid, n]) => ({uid, n}))}));
  // oldest and youngest starters by position (no defenses: they have no age). A start is dated by its NFL
  // week's Sunday: week 1 is the Sunday after Labor Day (the first Monday in September), then a week apart.
  const weekSunday = (season, week) => { const d = new Date(Date.UTC(season, 8, 1)); d.setUTCDate(1 + (8 - d.getUTCDay()) % 7);
    d.setUTCDate(d.getUTCDate() + 6 + 7 * (week - 1)); return d; };
  const ageAt = {};
  for (const x of starts){ if (x.pos === 'DEF') continue; const born = P(x.pid).born; if (!born) continue;
    const days = Math.floor((weekSunday(x.season, x.week) - Date.parse(born + 'T00:00:00Z')) / 864e5); if (!(days > 0)) continue;
    const a = ageAt[x.pid] ??= {old:null, young:null};
    const e = {pid:x.pid, name:x.name, pos:x.pos, uid:x.uid, season:x.season, week:x.week, po:x.po, days, born};
    if (!a.old || days > a.old.days) a.old = e; if (!a.young || days < a.young.days) a.young = e; }
  // exact age as years and days since the last birthday, for display
  const yd = e => { const at = weekSunday(e.season, e.week), b = new Date(e.born + 'T00:00:00Z');
    let y = at.getUTCFullYear() - b.getUTCFullYear(); const bd = yr => new Date(Date.UTC(yr, b.getUTCMonth(), b.getUTCDate()));
    if (bd(at.getUTCFullYear()) > at) y--; const last = bd(b.getUTCFullYear() + y);
    const {born, ...rest} = e; return {...rest, years:y, extra:Math.round((at - last) / 864e5)}; };
  const oldest = {}, youngest = {};
  for (const pos of ['QB','RB','WR','TE','K']){
    const mine = Object.values(ageAt).filter(a => a.old.pos === pos);
    oldest[pos] = top3(mine.map(a => a.old).sort((a, b) => b.days - a.days), 'days').map(yd);
    youngest[pos] = top3(mine.map(a => ({...a.young, neg:-a.young.days})).sort((a, b) => a.days - b.days), 'neg').map(({neg, ...x}) => yd(x));
  }
  const faabTop = top3(Object.values(wars).flatMap(g => g.bids.filter(b => b.won && b.bid > 0).map(b => ({...card(g), bid:b.bid, uid:b.uid})))
    .sort((a, b) => b.bid - a.bid || a.season - b.season || a.week - b.week), 'bid');
  const claimWars = top3(Object.values(wars).filter(g => g.bids.length > 1).map(g => ({...card(g), count:g.bids.length}))
    .sort((a, b) => b.count - a.count || a.season - b.season || a.week - b.week), 'count');
  return {
    // busiest seasons: trades (each trade counts once for every team in it) and waiver/free-agent moves
    ...(() => { const by = (list) => { const n = {}; for (const x of list){ const k = `${x.uid}|${x.season}`; n[k] = (n[k] || 0) + 1; }
        return Object.entries(n).map(([k, c]) => { const [uid, season] = k.split('|'); return {uid, season:+season, pts:c}; }); };
      const top3t = list => { const s = list.sort((a, b) => b.pts - a.pts || a.season - b.season), cut = s[2]?.pts; return s.filter((x, i) => i < 3 || x.pts === cut); };
      return {tradeSeasons:top3t(by(trades.flatMap(t => [...new Set(t.sides.map(x => x.uid))].filter(Boolean).map(uid => ({uid, season:t.season}))))),
        moveSeasons:top3t(by(moves)),
        // fewest moves: finished seasons only (a season still going would look quiet), every team counted, zeros included
        fewMoveSeasons:(() => { const n = Object.fromEntries(by(moves).map(x => [`${x.uid}|${x.season}`, x.pts]));
          const all = seasons.filter(x => x.champion).flatMap(x => x.teams.filter(t => t.uid).map(t => ({uid:t.uid, season:x.season, pts:n[`${t.uid}|${x.season}`] || 0})));
          const s = all.sort((a, b) => a.pts - b.pts || a.season - b.season), cut = s[2]?.pts; return s.filter((x, i) => i < 3 || x.pts === cut); })()}; })(),
    weekHigh:top(weeks, 1), weekLow:top(weeks, -1), winStreak, activeStreak, journeymen, faabTop, claimWars, mostCut, mostStarts, mostPoints, oldest, youngest,
    posHigh:byPos(starts, 1), posLow:byPos(starts, -1), benchHigh:byPos(bench, 1), playoffHigh:byPos(starts.filter(x => x.wb), 1),
    // the biggest share of one lineup from one NFL team; ties (common) go to the most points those players scored together
    oneTeam:(() => { oneTeam.forEach(x => x.pts = r2(x.players.reduce((a, p) => a + p.pts, 0)));
      const s = oneTeam.sort((a, b) => b.pct - a.pct || b.pts - a.pts); return {top:s.slice(0, 3), tied:s.filter(x => x.pct === s[0]?.pct).length}; })(),
    teamLoyalty,
    stackHigh:top(stacks.filter(x => !x.po), 1), playoffStackHigh:top(stacks.filter(x => x.wb), 1),
    stackLow:top(stacks.filter(x => !x.po), -1), playoffStackLow:top(stacks.filter(x => x.wb), -1), playoffLow:byPos(starts.filter(x => x.wb), -1),
    playerSeason:byPos(kept, 1),
    mostPF:seasonTop('pf', 1), fewestPF:seasonTop('pf', -1), mostPA:seasonTop('pa', 1), fewestPA:seasonTop('pa', -1),
  };
}

/* ---------- write ---------- */
const out = {generated:new Date().toISOString(), leagueId:cfg.leagueId, seasons, owners, games, trades, drafts, records:records(),
  draftOrder:Object.fromEntries(Object.entries(ORDER).map(([S, o]) => [S, {r12:o.A.map(r => seasons.find(x => x.season === +S).teams.find(t => t.rid === r)?.uid), r3:o.C.map(r => seasons.find(x => x.season === +S).teams.find(t => t.rid === r)?.uid)}]))};
fs.mkdirSync(path.join(ROOT, 'data'), {recursive:true});
fs.writeFileSync(path.join(ROOT, 'data', 'history.json'), JSON.stringify(out));

// Nickname catalog. Sleeper keeps no date for a nickname, so each one is dated by the seasons it shows up in, plus
// `seen`: the day this build first found it (kept from the last file; null for those already there when tracking began).
{
  const file = path.join(ROOT, 'data', 'nicknames.json');
  let prev = null; try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const seenBefore = Object.fromEntries((prev?.nicknames || []).map(x => [`${x.uid}|${x.pid}|${x.nick}`, x.seen ?? null]));
  const today = new Date().toISOString().slice(0, 10);
  const list = Object.entries(nicks).map(([k, e]) => { const p = P(e.pid);
    return {nick:e.nick, pid:e.pid, name:p.name, pos:p.pos, team:p.team || '', uid:e.uid, first:Math.min(...e.seasons), last:Math.max(...e.seasons),
      current:!!e.current, seen: prev ? (k in seenBefore ? seenBefore[k] : today) : null}; })
    .sort((a, b) => b.first - a.first || (b.seen || '').localeCompare(a.seen || '') || a.name.localeCompare(b.name) || a.nick.localeCompare(b.nick));
  fs.writeFileSync(file, JSON.stringify({generated:new Date().toISOString(), since:prev?.since || today, nicknames:list}, null, 0).replace(/\},\{/g, '},\n{'));
  console.log(`nicknames.json: ${list.length} nicknames`);
}
console.log(`history.json: ${seasons.length} seasons, ${games.length} games, ${trades.length} trades, ${drafts.reduce((n, d) => n + d.picks.length, 0)} draft picks, ${(JSON.stringify(out).length / 1024).toFixed(0)} KB`);
