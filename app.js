{
const API = 'https://api.sleeper.app/v1';
const AVATAR = 'https://sleepercdn.com/avatars/thumbs/';
const $ = s => document.querySelector(s);
const view = $('#view');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k){ try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k,v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};

/* ---------- tiny markdown for rule text: paragraphs, - bullets, **bold** ---------- */
function md(text){
  const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>');
  return String(text||'').split(/\n{2,}/).map(block=>{
    const lines = block.split('\n');
    if (lines.every(l=>/^\s*[-*] /.test(l)))
      return '<ul>'+lines.map(l=>'<li>'+inline(l.replace(/^\s*[-*] /,''))+'</li>').join('')+'</ul>';
    return '<p>'+lines.map(inline).join('<br>')+'</p>';
  }).join('');
}
const fmtDate = d => { const [y,m,day] = String(d).split('-').map(Number);
  return y ? new Date(y,m-1,day||1).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}) : esc(d); };
const pts = n => (Math.round((n||0)*100)/100).toFixed(2);

/* ---------- data ---------- */
async function api(path){
  const r = await fetch(API + path);
  if (!r.ok) throw new Error('Sleeper said ' + r.status);
  return r.json();
}

const S = { cfg:null, state:null, league:null, users:[], rosters:[], teams:{}, players:{}, matchups:{}, tx:{}, week:1, seeds:[], cap:null };

async function loadConfig(){
  try { const r = await fetch('league.json', {cache:'no-cache'}); S.cfg = await r.json(); }
  catch { S.cfg = { rules:[], announcements:[], rulings:[] }; }
}
function leagueId(){ return (S.cfg.leagueId || store.get('leagueId') || '').trim(); }

async function loadPlayers(){
  // ~5 MB from Sleeper, so keep a slim copy and refresh once a day (Sleeper asks apps to do this)
  // [name, position, NFL team, injury, age, rookie year]
  const cached = store.get('players2');
  if (cached && Date.now() - cached.t < 864e5) { S.players = cached.p; return; }
  try {
    const all = await api('/players/nfl'), p = {};
    for (const [id,x] of Object.entries(all))
      p[id] = [x.full_name || [x.first_name,x.last_name].filter(Boolean).join(' ') || id, x.position || '', x.team || 'FA', x.injury_status || '', x.age || 0, +x.metadata?.rookie_year || 0];
    S.players = p; store.set('players2', {t:Date.now(), p}); try { localStorage.removeItem('players'); } catch {}
  } catch { if (cached) S.players = cached.p; }
}
const player = id => S.players[id] || (/^[A-Z]{2,3}$/.test(id) ? [id+' D/ST','DEF',id,''] : [id,'','','']);

async function loadLeague(){
  const id = leagueId();
  const [state, league, users, rosters, wb, lb] = await Promise.all([
    api('/state/nfl'), api('/league/'+id), api('/league/'+id+'/users'), api('/league/'+id+'/rosters'),
    api('/league/'+id+'/winners_bracket').catch(()=>[]), api('/league/'+id+'/losers_bracket').catch(()=>[])]);
  Object.assign(S, {state, league, users, rosters, wb, lb});
  const byUser = Object.fromEntries(users.map(u=>[u.user_id,u]));
  S.teams = {};
  for (const r of rosters){
    const u = byUser[r.owner_id] || {}, s = r.settings || {};
    S.teams[r.roster_id] = {
      rid:r.roster_id, uid:r.owner_id, owner:u.display_name || 'Open team',
      tab:S.cfg.cap?.owners?.[r.owner_id]?.tab,
      name:((u.metadata && u.metadata.team_name) || u.display_name || 'Team '+r.roster_id).trim(),
      avatar:u.avatar, wins:s.wins|0, losses:s.losses|0, ties:s.ties|0,
      pf:(s.fpts|0)+(s.fpts_decimal|0)/100, pa:(s.fpts_against|0)+(s.fpts_against_decimal|0)/100,
      roster:r
    };
  }
  // Seeds: record (includes median games), then points for, per the by-laws
  S.seeds = Object.values(S.teams).sort((a,b)=>(b.wins+b.ties/2)-(a.wins+a.ties/2) || b.pf-a.pf);
  S.seeds.forEach((t,i)=>t.seed=i+1);
  const w = state.season_type === 'regular' || state.season_type === 'post' ? (state.display_week || state.week) : (state.week || 1);
  S.week = Math.max(1, Math.min(w || 1, lastWeek()));
  S.matchups = {}; S.tx = {}; S.cap = null;
}
const lastWeek = () => { const st = S.league?.settings || {}; return (st.playoff_week_start || 15) + 2; };
const playoffStart = () => S.league?.settings?.playoff_week_start || 15;
const playoffTeams = () => S.league?.settings?.playoff_teams || 6;
const postseason = () => S.state?.season_type === 'post' || S.week >= playoffStart() || S.league?.status === 'post_season';

async function matchups(w){ return S.matchups[w] ??= api('/league/'+leagueId()+'/matchups/'+w); }
async function moves(w){ return S.tx[w] ??= api('/league/'+leagueId()+'/transactions/'+w); }

async function loadCap(){
  if (S.cap) return S.cap;
  const base = S.base ??= await fetch('contracts.json', {cache:'no-cache'}).then(r=>r.json());
  // this season's league, plus earlier seasons back to the snapshot (Sleeper starts a new league id each year)
  const leagues = [{id:leagueId(), league:S.league}];
  while (leagues.at(-1).league.previous_league_id && +leagues.at(-1).league.season > base.season){
    const id = leagues.at(-1).league.previous_league_id; leagues.push({id, league: await api('/league/'+id)});
  }
  const weeks = Array.from({length:19}, (_,i)=>i);
  for (const L of leagues) L.txs = (await Promise.all(weeks.map(w => (L.id===leagueId() ? moves(w) : api(`/league/${L.id}/transactions/${w}`)).catch(()=>[])))).flat();
  const led = await Cap.readLedger(S.cfg.cap).catch(()=>({rows:[], via:'none'}));
  S.ledgerVia = led.via;
  return S.cap = Cap.build({cfg:S.cfg, base, leagues, rosters:S.rosters, users:S.users, player, ledger:led.rows, allIds:Object.keys(S.players)});
}

function pairUp(list){
  const g = {};
  for (const m of list || []) if (m.matchup_id != null) (g[m.matchup_id] ??= []).push(m);
  return Object.values(g);
}

/* ---------- pieces ---------- */
const av = t => t?.avatar ? `<img class="av" alt="" loading="lazy" src="${AVATAR+esc(t.avatar)}" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'av'}))">` : '<span class="av"></span>';
const tName = rid => esc(S.teams[rid]?.name || 'Team '+rid);
const loserTeam = () => S.seeds[S.seeds.length-1];

/* Weekly position ranks among every rostered player (starters and bench), in league scoring.
   Top N at each position get a tinted square; the best at each position gets the fire treatment. */
const TOP_N = {QB:5, RB:10, WR:10, TE:5, K:5, DEF:5};
function weekRanks(list){
  const by = {};
  for (const m of list||[]) for (const [id, v] of Object.entries(m.players_points||{})){
    const pos = player(id)[1]; if (TOP_N[pos] && v > 0) (by[pos] ??= []).push(v);
  }
  const cut = {};
  for (const [pos, arr] of Object.entries(by)){ arr.sort((x,y)=>y-x); cut[pos] = {best:arr[0], nth:arr[Math.min(TOP_N[pos], arr.length)-1], all:arr}; }
  return (id, v) => { const pos = player(id)[1], c = cut[pos];
    if (!c || !(v > 0) || v < c.nth) return null;
    return {pos, rank: c.all.indexOf(v) + 1, fire: v === c.best}; };
}
const rankLegend = (st, lol) => `<p class="legend mute" title="Ranked against every rostered player that week, in league scoring"><span class="hl">Top 5 QB/TE/K/DEF · top 10 RB/WR</span><span class="hl fire">#1 at position</span><span title="Lowest-scoring starter at each position who has played or is playing now. Never a highlighted top player. It can move mid-game.">💀 Worst starter at position</span>${lol ? '<span title="A bench player who scored enough to be a top player at his position that week">😂 Top scorer left on the bench</span>' : ''}${st?.live ? '<span class="lg-st"><i class="gs pre"></i>Yet to play</span><span class="lg-st"><i class="gs in"></i>Playing now</span>' : ''}</p>`;

/* Where each starter's NFL game stands this week: 'pre' (yet to play), 'in' (playing now) or 'post'
   (done, or on bye). A finished week is all 'post' without asking ESPN. Unknown (ESPN down) is null. */
async function weekStates(w){
  // the league is 'post_season' through the fantasy playoffs, so go by the NFL week, not the league status
  const done = S.league.status === 'complete' || S.state.season_type !== 'regular' || String(S.state.season) !== String(S.league.season) || w < (+S.state.week || 0);
  if (done) return {live:false, of:()=> 'post'};
  let board; try { board = await nflBoard(S.league.season, w); } catch { return {live:false, of:()=> null}; }
  const by = {};
  for (const ev of board.events||[]){ const c = ev.competitions?.[0]; if (!c) continue;
    for (const t of c.competitors) by[ESPN_AB[t.team.abbreviation] || t.team.abbreviation] = c.status?.type?.state || 'pre'; }
  const of = id => { const p = player(id), team = p[1]==='DEF' ? id : p[2]; return !team ? 'post' : (by[team] || 'post'); };
  return {live: Object.values(by).some(x=>x!=='post'), of};
}
/* The lowest score at each position among every team's starters that week (ties share it), counting
   players whose game is over or under way, so it can move mid-game. Players yet to play don't count, or
   every 0 would share it. A player with a top-at-position highlight (or the 🔥) never gets it either:
   the skull goes to the next lowest instead. */
function weekSkulls(list, st, rank){
  const low = {}, out = new Set();
  for (const m of list||[]) (m.starters||[]).forEach((id, i)=>{
    const g = st?.of(id);
    if (!id || id==='0' || (g !== 'post' && g !== 'in')) return;
    const pos = player(id)[1], v = m.starters_points?.[i] ?? 0; if (!TOP_N[pos] || (rank && rank(id, v))) return;
    if (!low[pos] || v < low[pos].v) low[pos] = {v, ids:[id]}; else if (v === low[pos].v) low[pos].ids.push(id);
  });
  for (const x of Object.values(low)) x.ids.forEach(id=>out.add(id));
  return out;
}

// a little C (commissioner) or A (assistant) after a team's name, from league.json → roles (by owner uid)
const roleTag = rid => { const r = S.cfg.roles?.[S.teams[rid]?.uid]; return r ? ` <abbr class="role" title="${esc(r.title)}" aria-label="${esc(r.title)}">${esc(r.tag)}</abbr>` : ''; };
const muSide = (m, lead, extra='', sub='') => m ? `<div class="side ${m===lead && m.points>0 ? 'lead':''}"><div class="who">${av(S.teams[m.roster_id])}
      <span class="nm">${tName(m.roster_id)}${roleTag(m.roster_id)}</span></div>${sub ? `<span class="mrec">${sub}</span>` : ''}<span class="pts">${pts(m.points)}</span>${extra}</div>` : '<div class="side mute"><div class="who"><span class="nm">Bye</span></div></div>';
// Under each player's points on the Matchups tab: Sleeper's projection for the week (muProj), and after his name
// his injury designation from Sleeper (Q in yellow, the rest in red). The designation is today's, even for past weeks.
let MU_PROJ = {};
const MUP = {};
async function muProj(w, list){
  const k = S.league.season+'-'+w, c = MUP[k];
  if (c && Date.now() - c.t < 10*60e3) return c.p;
  const pids = [...new Set((list||[]).flatMap(m=>m.players||[]))].filter(id=>id && id!=='0');
  const p = WP.projections({season:+S.league.season, week:w, pids, info:player, scoring:S.league.scoring_settings||{}});
  MUP[k] = {t:Date.now(), p}; p.catch(()=>delete MUP[k]); return p;
}
const INJ = {Out:'O', IR:'IR', PUP:'PUP', Doubtful:'D', Questionable:'Q', Sus:'SUS', Suspended:'SUS', NFI:'NFI', DNR:'DNR'};
const injTag = id => { const s = player(id)[3], t = INJ[s]; return t ? `<span class="inj${t==='Q' ? ' q' : ''}" title="${esc(s)}" aria-label="${esc(s)}">${t}</span>` : ''; };
const projLine = id => MU_PROJ[id] != null ? `<span class="mproj" title="Sleeper's projection for the week">${pts(MU_PROJ[id])}</span>` : '';
function muLineup(m, rank, st, skulls, bench){
  const pos = S.league?.roster_positions || [];
  return !m ? '<ol></ol>' : '<ol>'+(m.starters||[]).map((id,i)=>{
      const p = player(id), slot = (pos[i]||'').replace('SUPER_FLEX','SF').replace('REC_FLEX','RF').replace('WRRB_FLEX','W/R');
      if (id==='0') return `<li><span class="pos">${esc(slot)}</span><span class="mute">Empty</span></li>`;
      const v = m.starters_points?.[i], r = rank && rank(id, v), g = st?.of(id), skull = skulls?.has(id);
      const cls = [r && `hl p-${r.pos}${r.fire?' fire':''}`, (g==='pre' || g==='in') && 'st-'+g].filter(Boolean).join(' ');
      const tip = [r && `${r.fire?'Best':'#'+r.rank} ${r.pos} this week`, skull && `Lowest-scoring ${p[1]} started this week${g==='in' ? ' (so far)' : ''}`, g==='pre' && 'Yet to play', g==='in' && 'Playing now'].filter(Boolean).join(' · ');
      return `<li${cls?` class="${cls}"`:''}${tip?` title="${esc(tip)}"`:''}><span class="pos">${esc(slot)}</span><span>${esc(p[0])}</span>${injTag(id)}${skull?'<span class="skull" aria-label="Worst starter at position">💀</span>':''}<span class="mpts"><span class="mnow">${g==='pre'||g==='in'?`<i class="gs ${g}" aria-hidden="true"></i>`:''}${pts(v)}</span>${projLine(id)}</span></li>`;
    }).join('')+'</ol>'+(bench ? muBench(m, rank, st, bench) : '');
}
/* Under the starters on the Matchups tab: the bench, then IR. A bench player who scored enough to be a
   top player at his position that week (the same cut as the highlights) gets 😂. IR is the roster's
   current IR, so for past weeks it shows who's on IR now. */
const POS_ORDER = {QB:0, RB:1, WR:2, TE:3, K:4, DEF:5};
function benchOf(m){
  if (!m) return {bn:[], ir:[]};
  const on = new Set(m.starters||[]), ir = new Set(S.teams[m.roster_id]?.roster?.reserve||[]), pp = m.players_points||{};
  const rest = (m.players||[]).filter(id=>id && id!=='0' && !on.has(id));
  const sort = l => l.sort((x,y)=>(POS_ORDER[player(x)[1]]??9)-(POS_ORDER[player(y)[1]]??9) || (pp[y]||0)-(pp[x]||0));
  return {bn:sort(rest.filter(id=>!ir.has(id))), ir:sort(rest.filter(id=>ir.has(id)))};
}
// n: how many rows each list fills ({bn, ir}), the longer side's count, so the two sides' bench and IR line up
function muBench(m, rank, st, n){
  const {bn, ir} = benchOf(m), pp = m.players_points||{};
  const row = (id, isIr) => { const p = player(id), v = pp[id], g = st?.of(id), lol = !isIr && rank && rank(id, v);
    const tip = [lol && `Would have been ${lol.fire ? 'the best' : '#'+lol.rank} ${lol.pos} this week, on the bench`, g==='pre' && 'Yet to play', g==='in' && 'Playing now'].filter(Boolean).join(' · ');
    return `<li class="bn${g==='pre'||g==='in' ? ' st-'+g : ''}"${tip?` title="${esc(tip)}"`:''}><span class="pos">${esc(p[1]||'')}</span><span>${esc(p[0])}</span>${injTag(id)}${lol?'<span class="lol" aria-label="Top scorer at his position, on the bench">😂</span>':''}<span class="mpts"><span class="mnow">${g==='pre'||g==='in'?`<i class="gs ${g}" aria-hidden="true"></i>`:''}${pts(v)}</span>${projLine(id)}</span></li>`; };
  const fill = (list, k, isIr) => list.map(id=>row(id, isIr)).join('') + (list.length ? '' : '<li class="mute">None</li>')
    + '<li class="pad" aria-hidden="true"></li>'.repeat(Math.max(0, k - Math.max(list.length, 1)));
  const nb = n?.bn ?? bn.length, ni = n?.ir ?? ir.length;
  return `<h4 class="bh">Bench</h4><ol class="bench">${fill(bn, nb, false)}</ol>` + (ni ? `<h4 class="bh">IR</h4><ol class="bench">${fill(ir, ni, true)}</ol>` : '');
}
function matchupCard(pair, open, rank, st, skulls){
  const [a,b] = pair, lead = (b && b.points > a.points) ? b : a;
  return `<details class="card mu" ${open?'open':''}><summary>${muSide(a,lead)}${muSide(b,lead)}</summary>
    <div class="lineups">${muLineup(a,rank,st,skulls)}${muLineup(b,rank,st,skulls)}</div></details>`;
}

/* Sleeper bracket → rounds of games with that week's scores */
// ctx (for a past season's page): {start, seed(rid), name(rid), score(week, rid)}; without it, this season from Sleeper
async function bracket(list, title, note, ctx){
  if (!list?.length) return '';
  const rounds = Math.max(...list.map(m=>m.r)), out = [];
  const seedOf = rid => ctx ? ctx.seed(rid) : S.teams[rid]?.seed, nameOf = rid => ctx ? ctx.name(rid) : tName(rid);
  for (let r = 1; r <= rounds; r++){
    const wk = (ctx ? ctx.start : playoffStart()) + r - 1, ms = ctx ? null : await matchups(wk).catch(()=>[]);
    const score = rid => { if (ctx) { const v = ctx.score(wk, rid); return v ? pts(v) : ''; } const m = (ms||[]).find(x=>x.roster_id===rid); return m && m.points ? pts(m.points) : ''; };
    const src = n => { const g = list.find(x=>x.m===n); return g ? [g.t1,g.t2].map(seedOf).filter(Boolean).join(' v ') : ''; };
    const games = list.filter(m=>m.r===r && (m.t1 || m.t2 || m.t1_from || m.t2_from || m.p===5)).sort((a,b)=>(a.p||0)-(b.p||0) || a.m-b.m).map(m=>{
      const lab = m.p===1 ? (r===rounds ? 'Final' : '') : m.p===3 ? '3rd place' : m.p===5 ? 'Grudge match · lottery odds' : '';
      const row = (rid, from) => rid ? `<div class="bt ${m.w===rid?'won':''} ${m.l===rid?'lost':''}"><span class="sd">${seedOf(rid)||''}</span>
          <span class="nm">${nameOf(rid)}</span><span class="sc">${score(rid)}</span></div>`
        : `<div class="bt mute"><span class="sd"></span><span class="nm">${from ? (from.w?'Winner':'Loser')+' of '+(src(from.w||from.l)||'round '+(r-1)) : m.p===5 ? 'A round 1 loser' : (r>1 ? 'To be decided (reseeds)' : 'Bye')}</span></div>`;
      return `<div class="game">${lab?`<div class="mute small">${lab}</div>`:''}${row(m.t1, m.t1_from)}${row(m.t2, m.t2_from)}</div>`;
    }).join('');
    out.push(`<div class="round"><h3>Week ${wk}</h3>${games}</div>`);
  }
  return `<h2>${title}</h2>${note?`<p class="mute small" style="margin:-4px 0 10px">${note}</p>`:''}<div class="bracket">${out.join('')}</div>`;
}

function lottery(){
  const L = S.cfg.lottery || [], lb = S.lb || [];
  if (!L.length) return '';
  const fin = lb.find(m=>m.p===1 && m.t1_from), third = lb.find(m=>m.p===3 && m.t1_from);
  const grudge = (S.wb || []).find(m=>m.p===5);
  const who = [fin?.w, fin?.l, third?.w, third?.l, grudge?.w, grudge?.l];
  return `<h2>Draft lottery odds</h2><div class="card">`+L.map((x,i)=>`<div class="odds"><span class="nm">${who[i] ? `<b>${tName(who[i])}</b>` : '<span class="mute">To be decided</span>'}<br>
    <span class="mute small">${esc(x.place)}</span></span>
    <span class="obar"><i style="width:${(x.chances/23*100).toFixed(0)}%"></i></span><b>${esc(x.chances)}/75</b></div>`).join('')+
    `<p class="mute small">Top 3 picks of rounds 1 and 2 are drawn. The grudge match is between the two teams that lose in round 1 of the playoffs.</p></div>`;
}

/* ----- payouts: 1st, 2nd, and the weekly high score ----- */
async function payouts(){
  const M = S.cfg.money; if (!M || String(M.season) !== String(S.league.season)) return '';
  const done = w => ['post_season','complete'].includes(S.league.status) || S.state.season_type === 'post' || w < (+S.state.week || 0);
  const weeks = [];
  for (let w = M.weeklyFrom; w <= M.weeklyTo; w++){
    const ms = (await matchups(w).catch(()=>[])) || [], top = Math.max(0, ...ms.map(m=>m.points||0));
    if (!top) continue;
    weeks.push({w, top, rids: ms.filter(m=>m.points===top).map(m=>m.roster_id), final: done(w)});
  }
  // Per team: weekly wins and money, place money, total, and net after the buy-in. Every team is listed.
  const T = Object.fromEntries(S.seeds.map(t=>[t.rid, {rid:t.rid, wk:0, wkUsd:0, place:0, placeLbl:''}]));
  for (const x of weeks) if (x.final) x.rids.forEach(r=>{ if (!T[r]) return; T[r].wk++; T[r].wkUsd += M.weeklyHigh / x.rids.length; });
  const wb = S.wb || [], fin = wb.find(m=>m.p===1 && m.r===Math.max(...wb.map(g=>g.r)));
  if (fin?.w && T[fin.w]){ T[fin.w].place = M.first; T[fin.w].placeLbl = '1st'; }
  if (fin?.l && T[fin.l]){ T[fin.l].place = M.second; T[fin.l].placeLbl = '2nd'; }
  const usd = n => (n < 0 ? '−$' : '$') + (Math.round(Math.abs(n)*100)/100).toLocaleString();
  // Commish fines (league.json money.fines): each goes into the 1st-place purse and comes off the fined team's net
  const ridOf = label => +Object.keys(S.teams).find(r => S.cfg.cap?.owners?.[S.teams[r].uid]?.tab === label);
  const fines = (M.fines || []).filter(f => f.amount > 0).map(f => ({...f, rid:ridOf(f.owner)}));
  const fineSum = fines.reduce((a, f) => a + f.amount, 0), first = M.first + fineSum;
  for (const f of fines) if (T[f.rid]) T[f.rid].fine = (T[f.rid].fine || 0) + f.amount;
  if (fin?.w && T[fin.w]) T[fin.w].place = first;
  const rows = Object.values(T).map(t=>({...t, total:t.wkUsd + t.place})).sort((a,b)=>b.total-a.total || b.wk-a.wk);
  const paid = rows.reduce((s,t)=>s+t.total, 0), pot = M.buyIn * rows.length + fineSum;
  const tbd = '<span class="mute">To be decided</span>';
  return `<h2>Payouts</h2><div class="card pay">
    <div class="prow"><span>1st place${fineSum ? `<div class="mute small">${usd(M.first)} + ${usd(fineSum)} in fines</div>` : ''}</span><span>${fin?.w ? tName(fin.w) : tbd}</span><b>${usd(first)}</b></div>
    <div class="prow"><span>2nd place</span><span>${fin?.l ? tName(fin.l) : tbd}</span><b>${usd(M.second)}</b></div>
    <details open><summary class="prow"><span>Weekly high</span><span>Weeks ${M.weeklyFrom}–${M.weeklyTo}</span><b>${usd(M.weeklyHigh)}/wk</b></summary>
      ${weeks.map(x=>`<div class="prow small"><span>Week ${x.w}</span><span>${x.rids.map(tName).join(' &amp; ')} · ${pts(x.top)}${x.final?'':' <span class="pill">leading</span>'}</span><b>${x.final?usd(M.weeklyHigh/x.rids.length):''}</b></div>`).join('') || '<p class="mute small">No games yet.</p>'}
    </details>
    ${fines.length ? `<details open><summary class="prow"><span>Fines</span><span>Added to 1st place</span><b>${usd(fineSum)}</b></summary>
      ${fines.map(f=>`<div class="prow small"><span>${esc(f.owner)}</span><span>${f.rid ? tName(f.rid) : ''}${f.reason ? ` <span class="mute">· ${esc(f.reason)}</span>` : ''}</span><b>${usd(f.amount)}</b></div>`).join('')}</details>` : ''}</div>
    <h2>Money by team</h2><div class="scroll"><table class="std hist money"><thead><tr><th>Team</th><th>Weekly</th><th>Place</th><th>Total</th><th>Net</th></tr></thead><tbody>` +
    rows.map(t=>`<tr><td class="tm">${tName(t.rid)}</td><td>${t.wkUsd ? usd(t.wkUsd)+`<div class="mute small">${t.wk} wk${t.wk>1?'s':''}</div>` : ''}</td>
      <td>${t.place ? usd(t.place)+`<div class="mute small">${t.placeLbl}</div>` : ''}</td><td><b>${usd(t.total)}</b></td>
      <td class="${t.total - M.buyIn - (t.fine||0) > 0 ? 'up' : 'down'}">${t.total - M.buyIn - (t.fine||0) > 0 ? '+' : ''}${usd(t.total - M.buyIn - (t.fine||0))}${t.fine ? `<div class="mute small">incl. ${usd(t.fine)} fine</div>` : ''}</td></tr>`).join('') +
    `</tbody><tfoot><tr><td>Paid out</td><td></td><td></td><td><b>${usd(paid)}</b></td><td class="mute small">of ${usd(pot)}</td></tr></tfoot></table></div>
    <p class="mute small">${usd(M.buyIn)} buy-in from each team, so ${usd(pot)} in all. Net is money won minus the buy-in${fineSum ? ' and any fines' : ''}. Teams that tie for a week split the ${usd(M.weeklyHigh)}.</p>`;
}

/* ---------- views ---------- */
async function vHome(){
  const c = S.cfg, ann = c.announcements || [];
  let h = ann.slice(0,1).map(a=>`<div class="card notice"><div class="mute small">${fmtDate(a.date)} · from the commish</div>
    <h3 style="margin:4px 0">${esc(a.title)}</h3>${md(a.body)}</div>`).join('');
  const capNow = await loadCap().catch(()=>null);
  if (capNow) h = overList(capNow) + h;
  if (S.cfg.cap?.appsScriptUrl) h += `<a class="card link chatlink" href="#chat"><span>💬 <b>Locker Room</b><br><span class="mute small">Talk trash with the whole league. Anonymous if you want.</span></span><span>›</span></a>`;
  if (postseason() && S.seeds.length){
    const L = loserTeam();
    h += `<div class="card loser">${av(L)}<div><span class="mute small">League loser · lowest seed</span><h3>${esc(L.name)}</h3>
      <span class="small">${L.wins}-${L.losses} · does the punishment</span></div></div>`;
  }
  const list = await matchups(S.week), scored = (list||[]).filter(m=>m.points>0).sort((x,y)=>y.points-x.points);
  if (scored.length){
    const hi = scored[0], lo = scored[scored.length-1];
    h += `<div class="spot"><div class="card"><span class="mute small">Week ${S.week} high</span><b>${pts(hi.points)}</b>${tName(hi.roster_id)}</div>
      <div class="card lo"><span class="mute small">Week ${S.week} low</span><b>${pts(lo.points)}</b>${tName(lo.roster_id)}</div></div>`;
  }
  h += await newsStrip();
  if (postseason()) h += await bracket(S.lb, 'Toilet Bowl', 'Winning this gets you the best lottery odds.');
  else { const st = await weekStates(S.week), rk = weekRanks(list), sk = weekSkulls(list, st, rk);
    h += `<h2>Week ${S.week} matchups</h2>` + (pairUp(list).map(p=>matchupCard(p,false,rk,st,sk)).join('') || '<p class="empty">No matchups this week.</p>'); }
  h += `<a class="card link" href="#moves">This week's moves <span>›</span></a>`;
  const al = store.get('alerts');
  h += `<a class="card link" href="#alerts">${al ? `Game-day alerts are on for ${esc(alertTeamLabel(al.team))}` : 'Get game-day and Fake News alerts on this phone'} <span>›</span></a>`;
  const rl = (c.rulings||[]).slice(0,3);
  if (rl.length) h += '<h2>Latest rulings</h2>' + rl.map(r=>`<div class="card"><div class="mute small">${fmtDate(r.date)}</div><h3>${esc(r.title)}</h3>${md(r.body)}</div>`).join('');
  if (S.cfg.cap?.appsScriptUrl) h += `<p class="mute small usenote">The app collects usage info (which screens get opened) to help improve it.</p>`;
  return h;
}

/* ----- Fake News: made-up stories loosely based on real league events (data/news.json, written every 6 hours) ----- */
let NEWS = null, newsQ = '', newsMonth = '';
async function loadNews(){ return NEWS ??= fetch('data/news.json', {cache:'no-cache'}).then(r=>r.ok ? r.json() : {stories:[]}).catch(()=>({stories:[]})); }
const newsDate = iso => new Date(iso).toLocaleString(undefined, {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'});
const SATIRE = '<span class="pill hot fn">Fake news</span>';
// the lead player's headshot over his team's logo: ESPN's large headshot if we have his ESPN id, else Sleeper's
const ESPN_TEAM = {WAS:'wsh'};
// a story's own caricature (data/news-img, drawn by tools/news-art.mjs) sits on top; if it fails to load, the headshot shows
const newsPhoto = (ph, big, art) => { if (!ph?.pid && !ph?.team && !art) return '';
  if (!ph?.pid && !ph?.team) ph = {};
  const srcs = [ph.espn ? `https://a.espncdn.com/i/headshots/nfl/players/full/${ph.espn}.png` : null,
    ph.pid && !/^[A-Z]+$/.test(ph.pid) ? `https://sleepercdn.com/content/nfl/players/${ph.pid}.jpg` : null].filter(Boolean);
  const logo = ph.team ? `https://a.espncdn.com/i/teamlogos/nfl/500/${(ESPN_TEAM[ph.team]||ph.team).toLowerCase()}.png` : '';
  const next = srcs.slice(1).map(u=>`'${u}'`).join(',');
  const pic = art ? `<img class="art" alt="Satire illustration${ph.name?` of ${esc(ph.name)}`:''}" src="${esc(art)}" onerror="this.parentNode.classList.remove('hasart');this.remove()">` : '';
  return `<div class="fnph${big?' big':''}${art?' hasart':''}">${logo?`<img class="lg" alt="" src="${esc(logo)}" onerror="this.remove()">`:''}${srcs.length ? `<img class="hd" alt="${esc(ph.name||'')}" src="${esc(srcs[0])}"
    data-next="${esc(next)}" onerror="const n=(this.dataset.next||'').split(',').filter(Boolean);if(n.length){this.dataset.next=n.slice(1).join(',');this.src=n[0].slice(1,-1)}else this.remove()">` : ''}${pic}</div>`; };
async function newsStrip(){
  const n = await loadNews(), top = (n.stories||[]).slice(0, 10);
  if (!top.length) return '';
  return `<div class="fnhead"><h2>Fake News</h2><a href="#news" class="small">Archive ›</a></div>
    <div class="fncar" role="list">${top.map(x=>`<a class="card fncard" role="listitem" href="#story-${esc(x.id)}">${newsPhoto(x.photo, false, x.art)}
      <span class="mute small">${esc(x.kind||'News')} · ${newsDate(x.written)}</span><h3>${esc(x.title)}</h3><p>${esc(x.dek||'')}</p>
      <span class="more">Read more ›</span></a>`).join('')}</div>
    <p class="mute small fnnote">Swipe for more. Satire: made up for laughs, loosely based on real league events.</p>
    <a class="card link insiderlink" href="#insider"><span>👨‍🍳 <b>Adam Chefter</b> · Harvey's League Insider<br><span class="mute small">Got a storyline cooking? Feed it to the chef.</span></span><span>›</span></a>`;
}
/* Harvey's League Insider (#insider): a mock chat where owners feed storylines into the Fake News queue.
   Tips go to the Apps Script (insiderTip); the Fake News writer reads ?insider=queue and marks a story with tip:{id, from}.
   The insider's replies are canned, picked from keywords: no AI runs in the app. The chat lives on this phone. */
// The insider is Adam Chefter, a chef. (A parody name: never use a real reporter's photo or likeness for him.)
const INS_HI_OLD = "🕵️ Harvey's League Insider here. Sources say you know something. Feed me a storyline: a trade rumor, a suspicious benching, an owner losing it in the group chat. Real or ridiculous. The best ones become Fake News.";
const INS_HI = "👨‍🍳 Adam Chefter here, Harvey's League Insider. Sources tell me you've got something cooking. Feed me a storyline: a trade rumor, a suspicious benching, an owner losing it in the group chat. Real or ridiculous. The best ones get plated as Fake News.";
const pickOne = l => l[Math.floor(Math.random()*l.length)];
function insiderReply(text){
  const t = text.toLowerCase();
  const owners = Object.values(S.cfg.cap?.owners||{}).map(o=>o.tab).filter(Boolean);
  const who = owners.find(n => new RegExp('\\b'+n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b').test(t));
  if (/\b(commish|commissioner)\b/.test(t) || who === 'DR') return pickOne(["Going after the commissioner? Bold. I'm switching to a burner phone and a back-burner.", "The commish? My lawyer just felt a disturbance."]);
  if (/injur|hurt|\bir\b|ankle|hamstring|knee|concussion|questionable|doubtful/.test(t)) return pickOne(["Medical drama. My favorite. I've got a guy in a training room who owes me a casserole.", "An injury angle? I'll need a trainer, a bag of frozen peas and zero respect for HIPAA. Kidding. Mostly."]);
  if (/trade|deal|fleece|offer|veto/.test(t)) return pickOne(["A trade angle. I can smell it from the walk-in.", "Trades are where the real recipes are hidden. Somebody got cooked here."]);
  if (/\b(cut|drop|dropped|waiver|waivers|signed|pickup|picked up|faab)\b/.test(t)) return pickOne(["The waiver wire never sleeps, and neither does a good kitchen.", "A transaction! Fire it. Table five wants drama."]);
  if (/bench/.test(t)) return pickOne(["Bench drama? The benchwarmers' union is going to love this.", "A player rotting on the bench is literally my bread and butter. Mostly the bread. It's gone stale."]);
  if (/toilet|lottery|loser/.test(t)) return "The Toilet Bowl beat. Nobody wants that station. I'll take it.";
  if (who) return pickOne([`Say no more. I've had my eye on ${who} for weeks.`, `${who}? Oh, I've got a whole folder on ${who}.`]);
  return pickOne(["Oh, that's juicy. Like a properly rested steak.", "Noted. My sources are already preheating.", "Writing that down on a ticket and hanging it on the rail.", "I can work with this. Let it simmer.", "Sources tell me this needs salt. Sources are me. I'm adding salt."]);
}
// Tips the Fake News writer will probably skip (CLAUDE.md "Tone and limits"). A warning, never a block: they can reword or send anyway.
// Swearing is fine, so it isn't here. Fantasy words that look alarming (dead cap, steal, MAC DADDY) are left out on purpose.
const INS_RISK = [
  ['sex stuff', /\b(sex|sexy|sexual\w*|porn\w*|nudes?|naked|horny|hookers?|prostitut\w*|strip(per|club)s?|orgy|orgies|threesome|blow ?jobs?|hand ?jobs?|onlyfans|penis|vagina|boobs?|tits|dildos?|erections?|masturbat\w*|hook(ing|ed)? up with|sle(pt|eps?|eping) with|affair|cheat(s|ed|ing)? on)\b/],
  ['crimes, drugs or violence', /\b(arrest\w*|jail\w*|prison|dui|murder\w*|stab\w*|assault\w*|rape\w*|abus\w*|beat (him|her|them) up|punch(es|ed)?|guns?|cocaine|coke|meth|heroin|drugs?|steroids?|overdos\w*|robb\w*|domestic)\b/],
  ["someone's real life (job, family or love life)", /\b(wife|wives|husband|girlfriend|boyfriend|gf|bf|kids?|son|daughter|mom|mother|dad|father|baby mama|pregnan\w*|divorc\w*|his job|her job|their job|at work|boss|coworkers?|fired from)\b/],
  ['a real tragedy', /\b(cancer|funeral|suicid\w*)\b/],
];
const insRisk = text => INS_RISK.filter(([, re]) => re.test(text.toLowerCase())).map(([why]) => why);
const insChat = () => { const c = store.get('insiderChat') || [{who:'ins', text:INS_HI, at:new Date().toISOString()}];
  if (c[0]?.text === INS_HI_OLD) c[0].text = INS_HI; return c; };
async function drawInsider(){
  const el = $('#insChat'); if (!el) return;
  let chat = insChat();
  // tell them when one of their tips ran
  const news = await loadNews(), mine = new Set(chat.filter(m=>m.tipId).map(m=>m.tipId)), told = new Set(chat.filter(m=>m.ran).map(m=>m.ran));
  for (const s of (news.stories||[]).slice().reverse()) if (s.tip?.id && mine.has(s.tip.id) && !told.has(s.tip.id))
    chat.push({who:'ins', ran:s.tip.id, story:s.id, text:`Order up! Your tip ran: "${s.title}"`, at:new Date().toISOString()});
  store.set('insiderChat', chat);
  el.innerHTML = chat.map((m,i)=>`<div class="bub ${m.who==='me'?'me':'ins'}${m.err?' err':''}${m.warn?' warn':''}">${m.story?`<a href="#story-${esc(m.story)}">${esc(m.text)} ›</a>`:esc(m.text)}
    ${m.warn && i===chat.length-1 ? `<button type="button" class="mini" id="insAnyway">Send it anyway</button>` : ''}
    ${m.ask && i===chat.length-1 && store.get('insDraft') ? `<button type="button" class="mini" id="insAsIs">File it as is</button>` : ''}
    <span class="when">${newsDate(m.at)}</span></div>`).join('');
  el.scrollTop = el.scrollHeight;
  const box = $('#insText'), draft = store.get('insDraft');
  if (box){ box.placeholder = draft ? 'Add the details…' : 'Feed the chef a storyline…'; box.maxLength = 500 - (draft ? draft.length + 1 : 0); }
}
async function vInsider(){
  const back = '<a class="back" href="#home">‹ Home</a>';
  const ready = !!S.cfg.cap?.appsScriptUrl, from = store.get('insiderFrom') ?? '';
  const owners = Object.entries(S.cfg.cap?.owners||{}).map(([uid,o])=>[uid,o.tab]).filter(x=>x[1]);
  setTimeout(drawInsider);
  return back + `<div class="card insider"><div class="inshead"><b>👨‍🍳 Adam Chefter</b><span class="small">Harvey's League Insider</span><span class="mute small">Tips become Fake News. One story drops every 6 hours.</span></div>
    <div id="insChat" class="chat" aria-live="polite"></div>
    ${ready ? `<form id="insForm" class="insform">
      <select id="insFrom" class="recsel" aria-label="Who's the source?"><option value="">Who's talking?</option>${owners.map(([uid,n])=>`<option value="${esc(uid)}"${uid===from?' selected':''}>${esc(n)}</option>`).join('')}<option value="anon"${from==='anon'?' selected':''}>Anonymous source</option></select>
      <div class="insrow"><textarea id="insText" rows="2" maxlength="${500 - (store.get('insDraft') ? store.get('insDraft').length + 1 : 0)}" placeholder="${store.get('insDraft') ? 'Add the details…' : 'Feed the chef a storyline…'}"></textarea><button class="btn" id="insSend">Send</button></div></form>`
    : `<p class="mute small">The chef's line isn't connected yet: the commish still has to finish setting up the app's Google Apps Script.</p>`}</div>
    <p class="mute small">Keep it to fantasy football: trades, lineups, benchings, injuries' made-up causes, owners' front-office antics. Swearing's fine. No sex stuff, no crimes, drugs or violence for real people, and nothing about anyone's real job, family or love life: the chef warns you if a tip looks like it'll be skipped. The writer picks what runs. Pick "Anonymous source" and your name isn't sent at all.</p>`;
}
// A tip under 8 words ("Miller got fleeced") is a headline, not a story: the insider asks for more first.
// The short tip waits in 'insDraft'; the next message is added to it and both are filed as one tip.
const INS_SHORT = 8;
const insWords = t => t.split(/\s+/).filter(Boolean).length;
function insiderAsk(text){
  const t = text.toLowerCase();
  const owners = Object.values(S.cfg.cap?.owners||{}).map(o=>o.tab).filter(Boolean);
  const who = owners.find(n => new RegExp('\\b'+n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b').test(t));
  let q;
  if (/trade|deal|fleece|offer|veto|swindl|robbed|ripped off/.test(t)) q = `Fleeced how?${who ? ` Who did ${who} deal with,` : ' Who was on the other end,'} and who walked away with what? Players, picks, the whole crime scene. Satirically speaking.`;
  else if (/\b(cut|drop|dropped|waiver|waivers|signed|pickup|picked up|faab)\b/.test(t)) q = 'Which player, and why does it matter? Was it a panic move, a bidding war, a grudge?';
  else if (/bench|start|lineup/.test(t)) q = 'Who sat, who started, and how bad did it go?';
  else if (who) q = `${who}, huh? I need more than that. What did ${who} do, when, and who else is mixed up in it?`;
  else q = "That's a garnish, not a meal. Give me the who, the what and the dirt.";
  return `👨‍🍳 ${q} Reply and I'll put it all in one order, or file it as is.`;
}
async function sendTip(anyway, asIs){
  const box = $('#insText'), typed = asIs ? '' : box.value.trim(), from = $('#insFrom').value;
  if (!from){ alert("Pick who's talking (or Anonymous source)."); return; }
  const draft = store.get('insDraft') || '';
  if (!asIs && !draft && typed.length < 10){ alert('Give the chef a little more than that.'); return; }
  if (!asIs && draft && !typed){ alert('Add the details, or tap "File it as is".'); return; }
  store.set('insiderFrom', from);
  const text = draft ? (typed ? `${draft}\n${typed}` : draft) : typed;
  const chat = insChat(), risk = anyway ? [] : insRisk(text);
  if (risk.length){                                   // keep the text in the box so they can reword it
    chat.push({who:'ins', warn:true, at:new Date().toISOString(), text:`👨‍🍳 Heads up: the head chef will probably send this one back. It looks like it's about ${risk.join(' and ')}, and Fake News stays out of that. Tweak it and send again, or send it as is and take your chances.`});
    store.set('insiderChat', chat); drawInsider(); return;
  }
  if (!draft && !asIs && insWords(text) < INS_SHORT){   // too thin: ask for more before filing
    chat.push({who:'me', text, at:new Date().toISOString()});
    chat.push({who:'ins', ask:true, text:insiderAsk(text), at:new Date().toISOString()});
    store.set('insDraft', text); store.set('insiderChat', chat); box.value = ''; drawInsider(); return;
  }
  if (text.length > 500){ alert(`That's ${text.length - 500} characters too long (500 max, counting the first part).`); return; }
  // the bubble that gets the tip's id, so the chat can say when it ran: the new message, or the short tip it adds to
  let tagged = null;
  if (typed) chat.push(tagged = {who:'me', text:typed, at:new Date().toISOString()});
  else tagged = chat.slice().reverse().find(m=>m.who==='me' && m.text===draft && !m.tipId) || null;
  store.set('insDraft', null); store.set('insiderChat', chat);
  box.value = ''; $('#insSend').disabled = true; drawInsider();
  const name = from === 'anon' ? null : S.cfg.cap?.owners?.[from]?.tab || null;
  let reply;
  try {
    const r = await fetch(S.cfg.cap.appsScriptUrl, {method:'POST', headers:{'Content-Type':'text/plain'}, body:JSON.stringify({action:'insiderTip', text, from:name})}).then(r=>r.json());
    if (!r.ok) throw new Error(r.error || 'The line went dead');
    if (tagged) tagged.tipId = r.id;
    reply = [{who:'ins', text:insiderReply(text)}, {who:'ins', text:`Thanks for the juicy tip! I'll get right on writing it up, and I'll tell you here when your story is served.`}];
  } catch(err){ reply = [{who:'ins', err:true, text:`Couldn't file that one: ${err.message}. Try again in a bit.`}]; }
  await new Promise(r=>setTimeout(r, 700));
  for (const m of reply) chat.push({...m, at:new Date().toISOString()});
  store.set('insiderChat', chat); $('#insSend') && ($('#insSend').disabled = false); drawInsider();
}

// Share a story: the link is its share page (s/<id>.html, from tools/share-pages.mjs), which shows a preview in texts and chats
// and then opens #story-<id> (in the installed app on Android). Uses the phone's share sheet, or copies the link.
async function shareStory(b){
  const x = (await loadNews()).stories.find(s=>s.id===b.dataset.share); if (!x) return;
  const url = new URL('s/'+x.id+'.html', location.href.split('#')[0]).href, msg = b.parentNode.querySelector('.sharemsg');
  if (navigator.share){ try { await navigator.share({title:x.title, url}); } catch {} return; }
  try { await navigator.clipboard.writeText(url); msg.textContent = 'Link copied.'; }
  catch { prompt('Copy this link:', url); }
}
async function vStory(id){
  const n = await loadNews(), x = (n.stories||[]).find(s=>s.id===id);
  const back = '<a class="back" href="#home">‹ Home</a>';
  if (!x) return back + '<p class="empty">That story is gone. Try the <a href="#news">archive</a>.</p>';
  return back + `<article class="card story">${newsPhoto(x.photo, true, x.art)}${SATIRE} <span class="mute small">${esc(x.kind||'News')} · ${newsDate(x.written)}</span>
    <h2>${esc(x.title)}</h2>${x.dek?`<p class="dek">${esc(x.dek)}</p>`:''}${(x.body||[]).map(p=>`<p>${esc(p)}</p>`).join('')}
    ${x.basis?`<div class="real"><b>The real part:</b> ${esc(x.basis)}</div>`:''}
    ${x.tip?`<p class="mute small">👨‍🍳 Tip from ${x.tip.from?esc(x.tip.from):'an anonymous source'}, via <a href="#insider">Adam Chefter</a>, Harvey's League Insider.</p>`:''}
    ${(x.tags||[]).length?`<div class="chips wrap fntags">${x.tags.map(t=>`<button data-newstag="${esc(t)}">${esc(t)}</button>`).join('')}</div>`:''}
    <div class="sharerow"><button class="btn ghost share" data-share="${esc(x.id)}"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg> Share</button><span class="sharemsg mute small" aria-live="polite"></span></div></article>
    <p class="mute small">Everything here is made up except "the real part." No player, owner or front office actually said or did any of it.</p>
    <a class="card link" href="#news">More stories in the archive <span>›</span></a>`;
}
async function vNews(){
  const n = await loadNews(), all = n.stories || [];
  const months = [...new Set(all.map(x=>x.written.slice(0,7)))];
  return `<a class="back" href="#home">‹ Home</a><h2>Fake News archive</h2>
    <p class="mute small" style="margin:-4px 0 8px">Every story so far, newest first. Satire, loosely based on real league events.</p>
    <input id="newsQ" class="search" type="search" placeholder="Search: a player, an owner, a word" value="${esc(newsQ)}" aria-label="Search stories">
    <select id="newsMonth" class="recsel" aria-label="Month"><option value="">All dates</option>${months.map(m=>`<option value="${m}" ${m===newsMonth?'selected':''}>${new Date(m+'-02').toLocaleDateString(undefined,{month:'long',year:'numeric'})}</option>`).join('')}</select>
    <div id="newsList"></div>`;
}
function drawNews(){
  const el = document.getElementById('newsList'); if (!el || !NEWS) return;
  NEWS.then(n=>{
    const q = newsQ.trim().toLowerCase();
    const list = (n.stories||[]).filter(x=>(!newsMonth || x.written.startsWith(newsMonth)) && (!q || [x.title, x.dek, x.kind, x.basis, ...(x.body||[]), ...(x.tags||[])].join(' ').toLowerCase().includes(q)));
    el.innerHTML = list.length ? list.map(x=>`<a class="card link fnrow" href="#story-${esc(x.id)}"><span><span class="mute small">${esc(x.kind||'News')} · ${newsDate(x.written)}</span><br><b>${esc(x.title)}</b></span><span>›</span></a>`).join('')
      : '<p class="empty">No stories match.</p>';
  });
}

// The Matchups tab shows one matchup at a time, picked from a list. It follows the team you picked
// from week to week (muTeam is a roster id), and shows the win probability graph under the totals.
let muTeam = store.get('muTeam');
/* Each team's record going into week w (head-to-head plus the weekly median game, as Standings counts it),
   or in the playoffs its seed and final regular-season record. And the league median: what it ended up as
   for a finished regular-season week, or what it projects to for one still being played. */
const medianOn = () => !!S.league?.settings?.league_average_match;
const weekOver = w => S.league.status === 'complete' || String(S.state.season) !== String(S.league.season) || w < (+S.state.week || 0);
const medOf = v => { const s = [...v].sort((a,b)=>a-b), n = s.length; return !n ? 0 : n % 2 ? s[(n-1)/2] : (s[n/2-1] + s[n/2]) / 2; };
async function recordsBefore(w){
  const upTo = Math.min(w, playoffStart()) - 1, R = {};
  for (const t of Object.values(S.teams)) R[t.rid] = {w:0, l:0, t:0};
  const weeks = await Promise.all(Array.from({length:Math.max(0, upTo)}, (_, i)=>matchups(i + 1).catch(()=>[])));
  for (const list of weeks){
    const played = (list||[]).filter(m=>m.matchup_id != null);
    for (const [a, b] of pairUp(played)){ if (!a || !b) continue;
      const A = R[a.roster_id], B = R[b.roster_id]; if (!A || !B) continue;
      if (a.points > b.points){ A.w++; B.l++; } else if (b.points > a.points){ B.w++; A.l++; } else { A.t++; B.t++; } }
    if (medianOn() && played.length){ const med = medOf(played.map(m=>m.points||0));
      for (const m of played){ const X = R[m.roster_id]; if (!X) continue; if (m.points > med) X.w++; else if (m.points < med) X.l++; else X.t++; } }
  }
  return R;
}
async function muSubs(w){
  const R = await recordsBefore(w), rec = r => `${r.w}-${r.l}${r.t ? '-'+r.t : ''}`, po = w >= playoffStart();
  return rid => { const r = R[rid]; if (!r) return '';
    return po ? `${S.teams[rid]?.seed ? `${S.teams[rid].seed} seed · ` : ''}${rec(r)}` : rec(r); };
}
async function muMedian(w, list, a, b){
  if (!medianOn() || w >= playoffStart() || !b) return '';
  const played = (list||[]).filter(m=>m.matchup_id != null); if (!played.length) return '';
  let med, at, proj = !weekOver(w);
  if (!proj){ med = medOf(played.map(m=>m.points||0)); at = m => m.points || 0; }
  else {
    let fin; try { fin = await WP.finals({season:+S.league.season, week:w, lineups:played.map(m=>({pids:m.starters||[], points:m.points||0})), info:player, scoring:S.league.scoring_settings||{}}); }
    catch { return ''; }
    med = medOf(fin); const by = Object.fromEntries(played.map((m, i)=>[m.roster_id, fin[i]])); at = m => by[m.roster_id];
  }
  // a check or an x on each side: beat the median, or fell short (projected, while the week is on)
  const mark = m => { const v = at(m), ok = v > med, tie = v === med, what = proj ? (ok ? 'On pace to beat the median' : 'On pace to fall short of the median') : tie ? 'Tied the median' : ok ? 'Beat the median' : 'Fell short of the median';
    return `<span class="mmk ${tie ? '' : ok ? 'ok' : 'no'}" title="${esc(tName(m.roster_id))}: ${what}" aria-label="${esc(tName(m.roster_id))}: ${what}">${tie ? '–' : ok ? '✓' : '✗'}</span>`; };
  return `<div class="medline"${proj ? ' title="Projected: the middle of every team\'s projected final"' : ''}>${mark(a)}<span>${proj ? 'Projected median' : 'League median'} <b>${pts(med)}</b></span>${mark(b)}</div>`;
}
/* A playoff week Sleeper hasn't set yet: each bracket game with the teams we know and "Winner of ..." for the rest */
async function muPreview(w){
  const r = w - playoffStart() + 1, sub = await muSubs(w).catch(()=>()=>''), seed = rid => S.teams[rid]?.seed || 99;
  const nm = rid => `${tName(rid)}${roleTag(rid)}`;
  const known = (rid, k) => `<div class="side"><div class="who">${av(S.teams[rid])}<span class="nm">${nm(rid)}</span></div><span class="mrec">${sub(rid)}</span></div>`;
  const tbd = (head, opts) => `<div class="side tbd"><div class="who"><span class="av q">?</span><span class="nm">${head}</span></div><span class="mrec">${opts}</span></div>`;
  const or = (rids, more) => { const l = rids.map(x=>tName(x)); if (more) l.push(more); return l.length ? l.join(' or ') : 'To be decided'; };
  const orSeed = rids => rids.map(x=>`${tName(x)} (${seed(x)})`).join(' or ');
  // who can come out of game n of a bracket, as the winner (w) or the loser (l)
  // (a side Sleeper hasn't filled yet, like a reseeded opponent, comes back as open:true)
  const from = (list, n, wl) => { const g = list.find(x=>x.m===n); if (!g) return {ids:[], open:true};
    if (g[wl]) return {ids:[g[wl]], open:false};
    const one = (t, fr) => t ? {ids:[t], open:false} : fr ? from(list, fr.w || fr.l, fr.w ? 'w' : 'l') : {ids:[], open:true};
    const a = one(g.t1, g.t1_from), b = one(g.t2, g.t2_from);
    return {ids:[...a.ids, ...b.ids], open:a.open || b.open}; };
  const games = [];
  for (const [list, tb] of [[S.wb || [], false], [S.lb || [], true]]){
    const rounds = Math.max(0, ...list.map(m=>m.r)), r1 = list.filter(m=>m.r===1 && !m.p);
    for (const g of list.filter(m=>m.r===r).sort((a,b)=>(a.p||0)-(b.p||0) || a.m-b.m)){
      const lab = tb ? (g.p===1 ? '🚽 Toilet Bowl final · best lottery odds' : g.p===3 ? 'Toilet Bowl 3rd place' : 'Toilet Bowl')
        : g.p===1 ? '🏆 Championship' : g.p===3 ? '3rd place' : g.p===5 ? 'Grudge match · lottery odds' : r === rounds - 1 ? 'Semifinal' : 'Playoffs';
      const side = (rid, fr, k) => {
        if (rid) return known(rid);
        if (fr){ const n = fr.w || fr.l, wl = fr.w ? 'w' : 'l', who = from(list, n, wl);
          return tbd(`Week ${w-1} ${wl==='w' ? 'winner' : 'loser'}`, or(who.ids, who.open ? (who.ids.length ? 'their opponent' : '') : '')); }
        if (g.p===5){ const src = r1[k]; return tbd(`Week ${playoffStart()} loser`, src ? or([src.t1, src.t2].filter(Boolean)) : 'A round 1 loser'); }
        // reseeded: the best seed left plays the worst seed to come through, and so on
        // try every way last week's games can go: the k-th best team waiting plays the k-th worst seed to win
        const prev = list.filter(m=>m.r===r-1 && !m.p).map(m=>m.w ? [m.w] : [m.t1, m.t2].filter(Boolean));
        const other = g.t1 || g.t2, byes = list.filter(m=>m.r===r && !m.p).map(m=>m.t1 || m.t2).filter(Boolean).sort((a,b)=>seed(a)-seed(b));
        const at = byes.indexOf(other), can = new Set();
        let outs = [[]]; for (const opts of prev) outs = outs.flatMap(o=>opts.map(x=>[...o, x]));
        for (const o of outs){ const x = o.sort((a,b)=>seed(b)-seed(a))[at]; if (x) can.add(x); }
        return tbd(`${at === 0 ? 'Lowest' : 'Highest'}-seeded winner`, orSeed([...can].sort((a,b)=>seed(b)-seed(a))) || 'To be decided');
      };
      games.push({lab, a:side(g.t1, g.t1_from, 0), b:side(g.t2, g.t2_from, 1)});
    }
  }
  if (!games.length) return '';
  return `<p class="mute small">Sleeper sets these matchups once Week ${w-1} is over. Until then, here's who could be playing.</p>` +
    games.map(g=>`<div class="card mu mu1 mupre"><div class="mlab mute small">${g.lab}</div><div class="tot">${g.a}${g.b}</div></div>`).join('');
}

async function vMatchups(){
  const w = S.week, list = await matchups(w), pairs = pairUp(list);
  // playoff weeks: teams with no game (a first-round bye, or out of both brackets) still get a look at how they did
  const solo = pairs.length && w >= playoffStart() ? (list||[]).filter(m=>m.matchup_id == null && (m.starters||[]).some(id=>id && id!=='0')).sort((x,y)=>(S.teams[x.roster_id]?.seed||99)-(S.teams[y.roster_id]?.seed||99)) : [];
  const byeOf = rid => (S.wb||[]).some(g=>g.r===w-playoffStart()+2 && !g.p && (g.t1===rid || g.t2===rid)) && !(S.wb||[]).some(g=>g.r===w-playoffStart()+1 && (g.t1===rid || g.t2===rid));
  const soloLab = rid => byeOf(rid) ? 'Bye' : 'No game';
  for (const m of solo) pairs.push([m]);
  if (!pairs.length){ const pre = w >= playoffStart() ? await muPreview(w) : '';
    return weekBar('Matchups') + (pre || '<p class="empty">No matchups for this week.</p>'); }
  const pair = pairs.find(p=>p.some(m=>m.roster_id===muTeam)) || pairs[0], [a, b] = pair;
  const pick = `<select id="muPick" class="recsel" aria-label="Matchup">${pairs.map(p=>`<option value="${p[0].roster_id}" ${p===pair?'selected':''}>${
    p.length > 1 ? p.map(m=>tName(m.roster_id)).join(' vs ') : `${tName(p[0].roster_id)} (${soloLab(p[0].roster_id).toLowerCase()})`}</option>`).join('')}</select>`;
  const rank = weekRanks(list), lead = !b ? null : b.points > a.points ? b : a, st = await weekStates(w), skulls = weekSkulls(list, st, rank);
  const ba = benchOf(a), bb = benchOf(b), rows = {bn:Math.max(ba.bn.length, bb.bn.length, 1), ir:Math.max(ba.ir.length, bb.ir.length)};
  const [sub, medLine, proj] = await Promise.all([muSubs(w).catch(()=>()=>''), muMedian(w, list, a, b).catch(()=>''), muProj(w, list).catch(()=>({}))]);
  MU_PROJ = proj;
  let R = null, err = '';
  if (b){ try { R = await wpFor(w, a, b); } catch(e){ err = e.message; } }
  clearTimeout(wpTimer);
  if (R?.live) wpTimer = setTimeout(()=>{ if ((location.hash.slice(1) || 'home') === 'matchups' && S.week === w){ delete S.matchups[w]; render(); } }, 30e3);
  let side = 0;   // the first team is blue (top of the graph), the second red (bottom)
  // the projected final: points so far plus what each side's starters are still projected to score
  const projOf = (m, k) => R?.remaining && R.remaining.some(x=>x > 0.05) ? `<span class="wproj" title="Points so far plus Sleeper's projections for what's left of each starter's game">Proj. ${pts((m?.points||0) + R.remaining[k])}</span>` : '';
  const odds = p => { if (!R) return ''; const k = side++; return `<span class="wpp"><i class="sq ${k ? 'dn' : 'up'}"></i>${wpPct(p)}% to win</span>${projOf(k ? b : a, k)}`; };
  const A = tName(a.roster_id), B = b ? tName(b.roster_id) : '';
  let graph = '';
  if (R && R.windows.length) graph = `<div class="wpchart">${wpChart(R, A, B)}</div>`;
  else if (R) graph = `<p class="mute small wpnote">No games have started yet, so the odds come from Sleeper's projections (${pts(R.projected[0])} to ${pts(R.projected[1])}). The graph starts at the first kickoff.</p>`;
  else if (err) graph = `<p class="mute small wpnote">Couldn't load the play-by-play for the win probability graph (${esc(err)}). Tap ↻ to try again.</p>`;
  // totals with the lineups under them, then the graph, then the plays
  const note = R && R.windows.length ? `<p class="mute small wpnote">${R.live ? '<span class="pill hot">Live</span> Updates every 30 seconds. ' : ''}Odds come from points scored plus Sleeper's projections for what's left of each player's game.</p>` : '';
  return weekBar('Matchups') + pick + rankLegend(st, true) +
    `<div class="card mu mu1"><div class="tot">${muSide(a,lead,b?odds(R?.now):'',sub(a.roster_id))}${b ? muSide(b,lead,odds(1-(R?.now ?? .5)),sub(b.roster_id)) : `<div class="side mute"><div class="who"><span class="nm">${soloLab(a.roster_id)}</span></div><span class="mrec">${byeOf(a.roster_id) ? `Through to Week ${w+1}` : 'Season over'}</span></div>`}</div>${medLine}
      <div class="lineups${b ? '' : ' solo'}"><div>${muLineup(a,rank,st,skulls,rows)}</div><div>${b ? muLineup(b,rank,st,skulls,rows) : ''}</div></div></div>` +
    (graph ? `<div class="card mu mu1 wpcard"><h3 class="wph">Win probability</h3>${graph}${note}</div>` : '') +
    (R && R.windows.length ? wpPlays(R, A, B) : '') + await muGames(w, a, b);
}

/* ----- this week's NFL games with each side's starters in them (ESPN scoreboard: logos, kickoff, weather) ----- */
const ESPN_SB = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const ESPN_AB = {WSH:'WAS'};
const NFLB = {};
async function nflBoard(season, week){
  const k = season+'-'+week, c = NFLB[k];
  if (c && Date.now() - c.t < 60e3) return c.p;
  const p = fetch(`${ESPN_SB}?dates=${season}&seasontype=2&week=${week}`).then(r=>{ if (!r.ok) throw new Error('ESPN said '+r.status); return r.json(); });
  NFLB[k] = {t:Date.now(), p}; p.catch(()=>delete NFLB[k]); return p;
}
const wxIcon = (txt, night) => { const t = (txt||'').toLowerCase();
  return /thunder|t-storm/.test(t) ? '⛈️' : /snow|flurr|ice|sleet/.test(t) ? '🌨️' : /rain|shower|drizzle/.test(t) ? '🌧️' : /fog|haz/.test(t) ? '🌫️'
    : /wind/.test(t) ? '💨' : /partly|intermittent|mostly sunny|mostly clear/.test(t) ? (night ? '☁️' : '⛅') : /cloud/.test(t) ? '☁️' : /sun|clear/.test(t) ? (night ? '🌙' : '☀️') : '🌡️'; };
const headshot = (id, pos) => `<img class="hs" alt="" loading="lazy" src="${pos==='DEF' ? `https://sleepercdn.com/images/team_logos/nfl/${esc(id.toLowerCase())}.png` : `https://sleepercdn.com/content/nfl/players/thumb/${esc(id)}.jpg`}" onerror="this.style.visibility='hidden'">`;
async function muGames(w, a, b){
  let board; try { board = await nflBoard(S.league.season, w); }
  catch(e){ return `<div class="card mu1"><h3 class="wph">Games</h3><p class="mute small">Couldn't load this week's NFL games (${esc(e.message)}).</p></div>`; }
  const sides = [a, b].map(m => (m?.starters||[]).filter(id=>id && id!=='0').map(id=>({id, p:player(id)})));
  const teamOf = x => x.p[1]==='DEF' ? x.id : x.p[2];
  const games = (board.events||[]).map(ev=>{
    const c = ev.competitions[0], st = c.status?.type || {};
    const home = c.competitors.find(x=>x.homeAway==='home'), away = c.competitors.find(x=>x.homeAway==='away');
    const ab = x => ESPN_AB[x.team.abbreviation] || x.team.abbreviation;
    const teams = [ab(away), ab(home)];
    return {ev, c, st, home, away, teams, kick:Date.parse(ev.date), mine: sides.map(l=>l.filter(x=>teams.includes(teamOf(x))))};
  }).filter(g => g.st.state !== 'post' && g.mine.some(l=>l.length)).sort((x,y)=>x.kick-y.kick);
  if (!games.length) return '';
  const heads = [a, b].map(m => m ? tName(m.roster_id) : 'Bye');
  const logo = x => x.team.logo ? `<img class="tl" alt="" src="${esc(x.team.logo)}" onerror="this.style.visibility='hidden'">` : '';
  const row = x => `<li>${headshot(x.id, x.p[1])}<span><b>${esc(x.p[0])}</b><span class="mute small"> ${esc(x.p[1])}${x.p[3] ? ` · <span class="over">${esc(x.p[3])}</span>` : ''}</span></span></li>`;
  return `<div class="card mu1 games"><h3 class="wph">Games to come</h3>` + games.map(g=>{
    const d = new Date(g.kick), night = d.getUTCHours() >= 23 || d.getUTCHours() < 5;
    const wx = g.ev.weather || g.c.weather;
    const tv = [...new Set((g.c.broadcasts||[]).flatMap(b=>b.names||[]))].join(' / ') || g.c.broadcast || '';
    const weather = g.c.venue?.indoor ? '<span title="Indoors">🏟️ Indoors</span>' : wx ? `<span title="${esc(wx.displayValue||'')}">${wxIcon(wx.displayValue, night)} ${wx.temperature}°F</span>` : '';
    const when = g.st.state === 'in' ? `<span class="pill hot">Live</span> ${esc(g.away.score)}–${esc(g.home.score)} · ${esc(g.st.shortDetail||'')}`
      : d.toLocaleString(undefined, {weekday:'short', hour:'numeric', minute:'2-digit'});
    return `<div class="ngame"><div class="gh">${logo(g.away)}<b>${esc(g.teams[0])}</b><span class="mute">@</span><b>${esc(g.teams[1])}</b>${logo(g.home)}
      <span class="gi">${when}${weather ? ' · '+weather : ''}${tv ? ` · <span title="Where it's on TV">📺 ${esc(tv)}</span>` : ''}</span></div>
      <div class="gcols">${(b ? [0,1] : [0]).map(k=>`<div><div class="gt">${heads[k]}</div><ol>${g.mine[k].map(row).join('') || '<li class="mute small">No one</li>'}</ol></div>`).join('')}</div></div>`;
  }).join('') + `</div>`;
}

function weekBar(label){
  return `<div class="wk"><button id="prev" aria-label="Previous week">‹</button><h2>${label} · Week ${S.week}</h2>
    <button id="next" aria-label="Next week">›</button></div>`;
}

// Power rankings (data/power-rankings.json): written each week for the current season. See CLAUDE.md.
let stdTab = 'table', POWER = null;
async function loadPower(){ return POWER ??= fetch('data/power-rankings.json', {cache:'no-cache'}).then(r=>r.ok ? r.json() : null).catch(()=>null); }
const teamOfUid = uid => Object.values(S.teams).find(t=>t.uid===uid);
const gradeBadge = g => `<span class="grade" aria-label="${g} out of 5"><b>${Number(g).toFixed(1)}</b><i>/5</i></span>`;
const keyPathBox = kp => `<div class="keypath"><div class="kph">🔑 Key path to success</div><ol>${kp.map(k=>`<li>${esc(k)}</li>`).join('')}</ol></div>`;
async function powerList(){
  const P = await loadPower();
  if (!P || +P.season !== +S.league.season || !P.teams?.length) return '<p class="empty">No power rankings for this season yet.</p>';
  return `<h2>Power rankings</h2><p class="mute small" style="margin-top:-6px">Week ${P.week} · ${esc(P.basis||'')}</p>${P.intro?`<p>${esc(P.intro)}</p>`:''}` +
    P.teams.map(t=>{ const tm = teamOfUid(t.uid);
      return `<a class="card prow" href="#power-${esc(t.uid)}"><span class="prk">${t.rank}</span><span class="pmain">
        <span class="pname"><b>${esc(tm?.name || t.owner)}</b> <span class="mute small">${esc(t.owner)}</span></span><span class="mute small">${esc(t.status||'')}</span>
        <span class="phl">${esc(t.headline)}</span><span class="small mute">${esc(t.summary||'')}</span></span>${gradeBadge(t.grade)}</a>`; }).join('') +
    `<p class="mute small">Written by Claude ${esc(P.written||'')}. Grades are out of 5: how good the team is right now, not its record.</p>`;
}
async function vPower(uid){
  const back = '<a class="back" href="#standings">‹ Power rankings</a>', P = await loadPower(), t = P?.teams?.find(x=>x.uid===uid);
  stdTab = 'power';
  if (!t) return back + '<p class="empty">No report for that team.</p>';
  const tm = teamOfUid(uid), prev = P.teams.find(x=>x.rank===t.rank-1), next = P.teams.find(x=>x.rank===t.rank+1);
  return back + `<article class="card preport"><div class="phead"><span class="prk big">${t.rank}</span><span class="ptop">${av(tm)}<span><b>${esc(tm?.name || t.owner)}</b><br>
      <span class="mute small">${esc(t.owner)} · ${esc(t.status||'')}</span></span></span>${gradeBadge(t.grade)}</div>
    <h2>${esc(t.headline)}</h2>${t.summary?`<p class="dek">${esc(t.summary)}</p>`:''}
    ${t.projection?`<div class="pproj"><div>${t.projection.bye?`<b>Bye</b><span>This week (a full lineup would project ${pts(t.projection.thisWeek)})</span>`:`<b>${pts(t.projection.thisWeek)}</b><span>Projected this week · ${ord(t.projection.thisWeekRank)}</span>`}</div><div><b>${pts(t.projection.rest)}</b><span>Projected weeks ${esc(t.projection.weeks)} · ${ord(t.projection.restRank)}</span></div></div>`:''}
    ${t.keyPath?.length?keyPathBox(t.keyPath):''}
    ${(t.sections||[]).map(s=>`<h3>${esc(s.h)}</h3>${s.p.map(p=>`<p>${esc(p)}</p>`).join('')}`).join('')}</article>
    <div class="pnav">${prev?`<a href="#power-${esc(prev.uid)}">‹ ${prev.rank}. ${esc(prev.owner)}</a>`:'<span></span>'}${next?`<a href="#power-${esc(next.uid)}">${next.rank}. ${esc(next.owner)} ›</a>`:''}</div>
    <p class="mute small">Week ${P.week} · ${esc(P.basis||'')} · written by Claude ${esc(P.written||'')}</p>`;
}

async function vStandings(){
  const chips = `<div class="chips" role="group" aria-label="Standings view">${[['table','Standings'],['power','Power rankings']].map(([k,l])=>`<button data-stdtab="${k}" aria-pressed="${k===stdTab}">${l}</button>`).join('')}</div>`;
  if (stdTab === 'power') return chips + await powerList();
  return chips + await standingsTable();
}
async function standingsTable(){
  const cut = playoffTeams(), n = S.seeds.length;
  const tag = t => t.seed <= 2 && cut >= 6 ? '<span class="pill">Bye</span>' : t.seed <= cut ? '<span class="pill">Playoffs</span>'
    : t.seed === n ? '<span class="pill hot">League loser</span>' : '<span class="pill">Toilet Bowl</span>';
  const capS = S.cap;
  let h = `<h2>Standings</h2><div class="scroll"><table class="std"><thead><tr><th>#</th><th>Team</th><th>W-L</th><th>PF</th><th>PA</th></tr></thead><tbody>`+
    S.seeds.map(x=>`<tr class="${x.seed===cut?'cut':''}"><td>${x.seed}</td><td class="tm"><a href="#team-${x.rid}">${av(x)}<span>${esc(x.name)}${roleTag(x.rid)}<br>${tag(x)}${capS?.teams[x.rid]?.over?' <span class="pill hot">Over cap</span>':''}</span></a></td>
      <td>${x.wins}-${x.losses}${x.ties?'-'+x.ties:''}</td><td>${pts(x.pf)}</td><td>${pts(x.pa)}</td></tr>`).join('')+
    `</tbody></table></div><p class="mute small">Records include the weekly game against the league median. Ties are broken by points for. The lowest seed is the league loser.</p>`;
  if (postseason()){
    h += await bracket(S.wb, 'Playoffs');
    h += await bracket(S.lb, 'Toilet Bowl', 'Winning this gets you the best lottery odds.');
    h += lottery();
  }
  h += await payouts();
  return h;
}

/* ----- cap ----- */
const capBar = (used, limit) => { const pct = Math.min(100, used/limit*100);
  return `<span class="cbar ${used>limit?'over':''}"><i style="width:${pct}%"></i></span>`; };
const when = t => t ? new Date(t).toLocaleDateString(undefined,{month:'short',day:'numeric'}) : 'Commish';
const isCommish = () => !!store.get('pass');
// extensions happen in the offseason before a season, so mid-season the next one is for season + 1
const extSeason = () => +S.league.season + (['regular','post'].includes(S.state?.season_type) ? 1 : 0);
const overBanner = (cap, rid) => { const T = cap.teams[rid];
  return T.over ? `<div class="banner"><b>Over the cap by ${T.over}</b> · ${T.used[cap.season]} of ${cap.limit} years used.
    This owner needs to cut or trade to get back under. Talk to the commish.</div>` : ''; };
const overList = cap => { const o = S.seeds.filter(t=>cap.teams[t.rid].over);
  return o.length ? `<div class="banner"><b>Over the cap</b>${o.map(t=>`<br><a href="#team-${t.rid}">${esc(t.name)} (${esc(cap.teams[t.rid].tab)}): over by ${cap.teams[t.rid].over}</a>`).join('')}</div>` : ''; };
const canWrite = () => !!S.cfg.cap?.appsScriptUrl;

function attention(cap){
  const items = [
    ...cap.unsigned.map(u=>`<b>${esc(player(u.pid)[0])}</b> · ${tName(u.r)}: ${u.expired?'contract has run out':'no contract yet'}${isCommish()?` <button class="mini" data-edit="${esc(u.pid)}" data-rid="${u.r}">Sign</button>`:''}`),
    ...cap.misplaced.map(u=>`<b>${esc(player(u.pid)[0])}</b> is on ${tName(u.r)} but his contract says ${tName(u.was)}`),
    ...cap.problems.map(p=>`Edit log row “${esc([p.row.Type,p.row.Team,p.row.Player].filter(Boolean).join(' · '))}”: ${esc(p.msg)}`)];
  return items.length ? `<div class="card warn"><h3>Needs the commish</h3><ul>${items.map(i=>`<li>${i}</li>`).join('')}</ul>
    <p class="mute small">Rookies from the draft show up here until they're signed.</p></div>` : '';
}

async function vCap(){
  const cap = await loadCap(), y = cap.season, P = await loadPicks().catch(()=>null);
  const rows = S.seeds.slice().sort((a,b)=>cap.teams[b.rid].used[y]-cap.teams[a.rid].used[y]).map(t=>{
    const T = cap.teams[t.rid], u = T.used[y], d = T.dead.reduce((a,x)=>a+x.y[y],0);
    return `<a class="card capt" href="#team-${t.rid}">${av(t)}<span class="nm">${esc(t.name)}<br><span class="mute small">${esc(T.tab)} · ${T.used[y+1]} committed for ${y+1}${d?` · <span class="over">${d} dead</span>`:''}${P?` · ${picksOf(P,t.rid)[0].count} picks in ${P.years[0]}`:''}</span></span>
      <span class="num"><b class="${u>cap.limit?'over':''}">${u}</b><span class="mute small">/${cap.limit}</span><br>
      <span class="small ${T.room<0?'over':'mute'}">${T.room<0?'Over by '+(-T.room):T.room+' left'}</span></span>${capBar(u,cap.limit)}</a>`;
  }).join('');
  const recent = cap.log.slice(0,12).map(l=>`<li><span class="mute small">${when(l.when)} · ${tName(l.r)}</span><br>${esc(l.text)}</li>`).join('');
  return `<h2>Salary cap · ${y}</h2>
    <p class="mute small" style="margin:-4px 0 12px">${cap.limit}-year cap, kept automatically from Sleeper: pickups get 1-year deals, drops void the deal and leave dead cap for guaranteed years, trades move the deal. IR counts.</p>
    ${overList(cap)}${attention(cap)}${rows}
    <h2>Latest cap moves</h2><div class="card"><ul class="log">${recent || '<li class="mute">Nothing since the contracts were frozen on '+esc(new Date(cap.asOf).toLocaleDateString())+'.</li>'}</ul></div>
    <a class="card link" href="#caphistory">Cap history: every team, pre-draft to week 17 <span>›</span></a>
    <a class="card link" href="#pool">${y+1} draft pool: expiring deals, free agents, rookies <span>›</span></a>
    <a class="card link" href="#commish">${isCommish()?'Commish tools':'Commish? Unlock editing'} <span>›</span></a>`;
}

/* ---------- cap history: saved copies of the cap (data/cap-history, from tools/cap-snapshot.mjs) ---------- */
const CAP_PHASES = ['predraft','postdraft',...Array.from({length:17},(_,i)=>'w'+(i+1))];
const phaseName = p => p==='predraft' ? 'Pre-draft' : p==='postdraft' ? 'Post-draft' : 'Week '+p.slice(1);
let capYear = null, capPhase = null; const capHist = {};
async function vCapHistory(){
  const get = f => fetch(f, {cache:'no-cache'}).then(r=>{ if (!r.ok) throw new Error(f+' is missing'); return r.json(); });
  const idx = await get('data/cap-history/index.json').catch(()=>({seasons:{}}));
  const years = Object.keys(idx.seasons).map(Number).sort((a,b)=>b-a);
  let o = `<a class="back" href="#cap">‹ Cap</a><h2>Cap history</h2>`;
  if (!years.length) return o + '<p class="empty">No saved copies yet. One is saved every day from now on.</p>';
  if (!years.includes(capYear)) capYear = years[0];
  const have = idx.seasons[capYear];
  if (!have.includes(capPhase)) capPhase = have.at(-1);
  const doc = capHist[capYear] ??= await get(`data/cap-history/${capYear}.json`);
  const snap = doc.snapshots[capPhase];
  const prevKey = have[have.indexOf(capPhase)-1], prev = prevKey && doc.snapshots[prevKey];
  const was = Object.fromEntries((prev?.teams||[]).map(t=>[t.uid, t.used]));
  o += `<div class="chips" role="group" aria-label="Season">${years.map(y=>`<button data-capyear="${y}" aria-pressed="${y===capYear}">${y}</button>`).join('')}</div>
    <label class="small mute" for="capPhase">When</label>
    <select id="capPhase" class="recsel">${CAP_PHASES.map(p=>`<option value="${p}"${p===capPhase?' selected':''}${have.includes(p)?'':' disabled'}>${phaseName(p)}${have.includes(p)?'':' (not saved)'}</option>`).join('')}</select>
    <p class="mute small" style="margin:-4px 0 10px">${snap.source==='sheet' ? 'From a saved copy of the cap sheet' : 'Saved from the app'}${snap.asOf ? ' · '+esc(new Date(snap.asOf).toLocaleDateString()) : ''}${prev ? ` · change vs ${phaseName(prevKey).toLowerCase()}` : ''}</p>`;
  const lim = snap.limit;
  o += snap.teams.slice().sort((a,b)=>b.used-a.used).map(t=>{
    const d = was[t.uid] == null ? '' : t.used - was[t.uid];
    const delta = d === '' || d === 0 ? '' : `<span class="small ${d>0?'over':'mute'}"> ${d>0?'+':''}${d}</span>`;
    const dead = (t.dead||[]).reduce((a,x)=>a+x[2],0);
    return `<details class="card caph"><summary><span class="nm"><b>${esc(t.tab)}</b><br><span class="mute small">${t.players.length} players${dead?` · <span class="over">${dead} dead</span>`:''}</span></span>
      <span class="num"><b class="${t.used>lim?'over':''}">${t.used}</b><span class="mute small">/${lim}</span>${delta}<br><span class="small ${t.used>lim?'over':'mute'}">${t.used>lim?'Over by '+(t.used-lim):(lim-t.used)+' left'}</span></span>${capBar(t.used,lim)}</summary>
      <table class="std hist caphp"><tbody>${t.players.map(([pid,name,pos,yrs,ext,ir])=>`<tr><td>${esc(name)}${ext?' <span class="pill rk">ext</span>':''}${ir?' <span class="pill rk">IR</span>':''}</td><td class="mute small">${esc(pos)}</td><td><b>${yrs}</b></td></tr>`).join('')}
      ${(t.dead||[]).map(([pid,name,yrs])=>`<tr><td class="over">${esc(name)} <span class="small">dead cap</span></td><td></td><td><b>${yrs}</b></td></tr>`).join('')}</tbody></table></details>`;
  }).join('');
  return o + `<p class="mute small">A copy is saved every day and kept for each phase: pre-draft, post-draft, then weeks 1 to 17. Each one shows the cap at the end of that phase. Tap a team for its contracts.</p>`;
}

/* ----- draft picks per team (Sleeper's traded_picks): own picks, picks acquired (via the original team), picks traded away ----- */
// Shows the next two drafts: this season's if its draft hasn't happened yet, else next season's and the one after.
async function loadPicks(){
  if (S.picks && Date.now() - S.picks.t < 5 * 60e3) return S.picks;
  const id = leagueId(), season = +S.league.season;
  const [tp, drafts] = await Promise.all([api('/league/'+id+'/traded_picks'), api('/league/'+id+'/drafts').catch(()=>[])]);
  const cur = (drafts||[]).find(d=>+d.season === season), start = cur && cur.status !== 'complete' ? season : season + 1;
  return S.picks = {t:Date.now(), tp, years:[start, start + 1], rounds:+S.league.settings?.draft_rounds || 4};
}
const teamLabel = rid => S.teams[rid]?.tab || S.teams[rid]?.owner || 'Team '+rid;
function picksOf(P, rid){
  return P.years.map(y=>{ const list = [];
    for (let r = 1; r <= P.rounds; r++){
      const moved = P.tp.filter(t=>+t.season === y && t.round === r);
      const mine = moved.find(t=>t.roster_id === rid);
      if (!mine || mine.owner_id === rid) list.push({round:r, own:true});
      else list.push({round:r, gone:true, to:mine.owner_id});
      for (const t of moved) if (t.owner_id === rid && t.roster_id !== rid) list.push({round:r, via:t.roster_id});
    }
    return {year:y, list, count:list.filter(p=>!p.gone).length};
  });
}
function picksCard(P, rid){
  return `<h3 style="margin:18px 0 6px">Draft picks</h3>` + picksOf(P, rid).map(({year, list, count})=>`<div class="card picks"><div class="pkhead"><b>${year}</b><span class="mute small">${count} pick${count===1?'':'s'}</span></div>
    <div class="pklist">${list.map(p=>p.gone ? `<span class="pk gone" title="Traded to ${esc(teamLabel(p.to))}">R${p.round} <span class="small">to ${esc(teamLabel(p.to))}</span></span>`
      : p.via ? `<span class="pk via">R${p.round} <span class="pill">via ${esc(teamLabel(p.via))}</span></span>` : `<span class="pk">R${p.round}</span>`).join('')}</div></div>`).join('') +
    `<p class="mute small">From Sleeper. Crossed out: an own pick this team traded away, and who has it now. The lottery sets the order of the first 3 picks in rounds 1 and 2.</p>`;
}

async function vTeam(rid){
  const t = S.teams[rid]; if (!t) return '<p class="empty">Team not found.</p>';
  const head = `<a class="back" href="#cap">‹ Cap</a>
    <div class="card" style="display:flex;gap:12px;align-items:center;margin-top:6px">${av(t)}<div><h2 style="margin:0">${esc(t.name)}</h2>
    <span class="mute">${esc(t.owner)} · seed ${t.seed} · ${t.wins}-${t.losses}${t.ties?'-'+t.ties:''} · ${pts(t.pf)} PF</span></div></div>`;
  let cap; try { cap = await loadCap(); } catch(e) { return head + `<p class="err">Contracts didn't load: ${esc(e.message)}</p>`; }
  const T = cap.teams[rid], Y = cap.years.slice(0,4), y = cap.season, C = isCommish();
  const rows = T.rows.slice().sort((a,b)=>b.y[y]-a.y[y] || player(a.pid)[0].localeCompare(player(b.pid)[0]));
  const row = x => {
    const p = player(x.pid), c = x.c, g = Cap.deadFor(x.y[y]);
    const tags = [x.ir?'<span class="pill hot">IR</span>':'', x.ext?'<span class="pill">Extended</span>':'',
      c?.from==='pickup'?'<span class="pill">Pickup</span>':'', !x.y[y]?'<span class="pill hot">Unsigned</span>':''].join(' ');
    return `<tr><td class="pl"><b>${esc(p[0])}</b> <span class="mute small">${esc(p[1])} ${esc(p[2])}</span> ${tags}
      ${g?`<div class="mute small">Cutting him: ${g}-yr dead cap</div>`:''}
      ${C?`<button class="mini" data-edit="${esc(x.pid)}" data-rid="${rid}">Edit</button>`:''}</td>
      ${Y.map(yy=>`<td>${x.y[yy]||'<span class="mute">–</span>'}</td>`).join('')}</tr>`;
  };
  const dead = T.dead.map(d=>`<tr class="deadrow"><td class="pl"><b>Dead cap</b>${d.pid?' · '+esc(player(d.pid)[0]):''}<div class="mute small">${esc(d.why)}</div></td>
    ${Y.map(yy=>`<td>${d.y[yy]||'<span class="mute">–</span>'}</td>`).join('')}</tr>`).join('');
  const log = T.log.map(l=>`<li><span class="mute small">${when(l.when)}</span> ${esc(l.text)}${C&&l.kind==='edit'&&canWrite()&&l.ref?` <button class="mini" data-del="${esc(l.ref)}">Undo</button>`:''}</li>`).join('');
  const picks = await loadPicks().catch(()=>null);
  const es = extSeason(), used = T.extUsed[es] || [];
  const extLine = `<p class="small" style="margin:10px 2px 0"><b>${es} extension:</b> ${used.length ? 'used on '+esc(player(used[0])[0]) : '<span class="ok">still available</span>'}.
    <span class="mute">One per offseason, up to 5 years. “Extended” players can't be extended again by this team.</span></p>`;
  return head + overBanner(cap, rid) + `<div class="card capsum"><div><span class="mute small">${y} cap used</span><b class="${T.room<0?'over':''}">${T.used[y]}<span class="mute">/${cap.limit}</span></b></div>
      <div><span class="mute small">Room</span><b class="${T.room<0?'over':''}">${T.room}</b></div>
      <div><span class="mute small">${y+1} committed</span><b>${T.used[y+1]}</b></div>${capBar(T.used[y],cap.limit)}</div>${extLine}
    ${C?`<div class="btns"><button class="btn ghost" data-new="contract" data-rid="${rid}">Set a contract</button><button class="btn ghost" data-new="dead" data-rid="${rid}">Add dead cap</button></div>`:''}
    <h3 style="margin:18px 0 6px">Contracts</h3>
    <div class="scroll"><table class="ctab"><thead><tr><th>Player</th>${Y.map(yy=>`<th>${yy}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(row).join('')}${dead}<tr class="tot"><td class="pl">Total</td>${Y.map(yy=>`<td>${T.used[yy]}</td>`).join('')}</tr></tbody></table></div>
    <p class="mute small">Years left on each deal in that season. IR players count.</p>
    ${picks ? picksCard(picks, +rid) : ''}
    <h3 style="margin:18px 0 6px">Cap history</h3><div class="card"><ul class="log">${log || '<li class="mute">No changes since the contracts were frozen.</li>'}</ul></div>`;
}

async function vCommish(){
  const C = S.cfg.cap || {}, pass = store.get('pass');
  let cap = null; try { cap = await loadCap(); } catch {}
  const via = {script:'Connected to the edit log (in-app editing works).', sheet:'Reading the App Ledger tab. In-app editing needs the Apps Script set up.',
    missing:'The App Ledger tab doesn\'t exist yet.', none:'The edit log isn\'t connected.'}[S.ledgerVia] || '';
  const led = (cap?.ledger || []).slice().reverse().map(r=>`<li><span class="mute small">${esc(r.When||'no date')}</span><br><b>${esc(r.Type)}</b> · ${esc(r.Team)}${r.Player?' · '+esc(r.Player):''}${r.Years!==''?' · '+esc(r.Years)+' yrs':''}${r.Season?' from '+esc(r.Season):''}${r.Note?' · '+esc(r.Note):''}
    ${pass&&canWrite()&&r.Id?` <button class="mini" data-del="${esc(r.Id)}">Delete</button>`:''}</li>`).join('');
  return `<a class="back" href="#cap">‹ Cap</a><h2>Commish tools</h2>
    <div class="card">${pass ? `<p>Editing is unlocked on this phone.</p><button class="btn ghost" id="lock">Lock</button>`
      : `<form id="passForm"><label for="pass" class="small mute">Commish passcode</label><input id="pass" type="password" autocomplete="current-password" class="search" style="margin:6px 0 10px">
         <button class="btn" type="submit">Unlock editing</button></form>`}
      <p class="mute small">${esc(via)}</p></div>
    ${pass?`<div class="btns"><button class="btn ghost" data-new="contract">Set a contract</button><button class="btn ghost" data-new="dead">Add dead cap</button></div>`:''}
    ${await usageCard()}
    ${await alertSignups()}
    ${await insiderQueue()}
    <h3 style="margin:18px 0 6px">Edit log</h3><div class="card"><ul class="log">${led || '<li class="mute">No edits yet.</li>'}</ul></div>
    <div class="card"><h3>What edits do</h3><ul class="small">
      <li><b>Contract:</b> sets a player's years left, starting in a season. Use it to sign rookies, fix a deal, or handle anything odd.</li>
      <li><b>Extension:</b> same as Contract, and marks him Extended.</li>
      <li><b>Dead cap:</b> adds a penalty that counts down each season like a contract.</li>
      <li><b>Clear dead cap:</b> removes a team's dead cap for a player, for example when he retires.</li>
      <li><b>Void:</b> wipes a contract with no dead cap.</li></ul>
      <p class="mute small">Edits apply in date order alongside Sleeper's moves. You can also type rows straight into the App Ledger tab of the sheet.</p></div>`;
}

/* ----- commish edit dialog ----- */
function openEditor(opt){
  const C = S.cfg.cap, cap = S.cap, y = cap?.season || +S.league.season;
  const tabs = S.seeds.map(t=>[t.rid, cap?.teams[t.rid]?.tab || t.tab]);
  const rid = +opt.rid || S.seeds[0].rid, pid = opt.pid, cur = pid && cap ? cap.left(cap.teams[rid]?.rows.find(r=>r.pid===pid)?.c, y) : '';
  const dead = opt.type === 'dead';
  const d = document.createElement('dialog'); d.id = 'dlg';
  d.innerHTML = `<form method="dialog" id="edForm"><h2>${dead?'Add dead cap':pid?'Edit '+esc(player(pid)[0]):'Set a contract'}</h2>
    <label>Type<select id="edType">${(dead?['Dead cap']:['Contract','Extension','Void','Clear dead cap']).map(o=>`<option>${o}</option>`).join('')}</select></label>
    <label>Team<select id="edTeam">${tabs.map(([r,tb])=>`<option value="${esc(tb)}" ${r===rid?'selected':''}>${esc(tb)} · ${tName(r)}</option>`).join('')}</select></label>
    <label>Player${dead?' (optional)':''}<input id="edPlayer" list="edList" value="${pid?esc(player(pid)[0]):''}" autocomplete="off"></label>
    <datalist id="edList">${(S.teams[rid]?.roster.players||[]).map(p=>`<option value="${esc(player(p)[0])}">`).join('')}</datalist>
    <div class="two"><label>Years<input id="edYears" type="number" min="0" max="10" inputmode="numeric" value="${dead?'1':esc(cur||'')}"></label>
    <label>Starting season<input id="edSeason" type="number" inputmode="numeric" value="${y}"></label></div>
    <label>Note<input id="edNote" placeholder="${dead?'Why':'Optional'}"></label>
    <p id="edWarn" class="small over"></p>
    <p id="edMsg" class="small mute">${canWrite()?'':'In-app saving isn\'t set up yet, so add this row to the App Ledger tab yourself.'}</p>
    <div class="btns"><button class="btn" id="edSave" value="save">${canWrite()?'Save':'Show the row'}</button><button class="btn ghost" value="cancel" formnovalidate>Cancel</button></div></form>`;
  document.body.append(d); d.showModal();
  d.addEventListener('close', ()=>d.remove());
  d.querySelector('#edForm').addEventListener('submit', async e=>{
    if (e.submitter?.value !== 'save') return;
    e.preventDefault();
    const v = id => d.querySelector(id).value.trim();
    const row = {type:v('#edType'), team:v('#edTeam'), player:v('#edPlayer'), years:v('#edYears'), season:v('#edSeason'), note:v('#edNote')};
    const msg = d.querySelector('#edMsg');
    if (!canWrite()){ msg.textContent = [new Date().toISOString(), row.type, row.team, row.player, row.years, row.season, row.note].join(' | '); return; }
    msg.textContent = 'Saving…'; d.querySelector('#edSave').disabled = true;
    try { await Cap.writeLedger(S.cfg.cap, store.get('pass'), {action:'add', ...row}); d.close(); S.cap = null; render(); }
    catch(err){ msg.textContent = err.message; d.querySelector('#edSave').disabled = false; }
  });
  const warn = () => {
    const ty = d.querySelector('#edType').value, tb = d.querySelector('#edTeam').value, nmv = Cap.norm(d.querySelector('#edPlayer').value);
    const r = S.seeds.find(t=>(cap?.teams[t.rid]?.tab||t.tab)===tb)?.rid, T = cap?.teams[r], ys = +d.querySelector('#edSeason').value;
    const p = (S.teams[r]?.roster.players||[]).find(id=>Cap.norm(player(id)[0])===nmv);
    const w = [];
    if (ty==='Extension' && T){
      if (p && !T.canExtend(p)) w.push(`${tb} has already extended ${player(p)[0]}. A team can't extend the same player twice.`);
      if ((T.extUsed[ys]||[]).length) w.push(`${tb} already used its ${ys} extension on ${player(T.extUsed[ys][0])[0]}.`);
      if (+d.querySelector('#edYears').value > 5) w.push('Extensions are up to 5 years.');
    }
    d.querySelector('#edWarn').textContent = w.length ? w.join(' ') + ' You can still save it, and it will be flagged.' : '';
  };
  d.querySelector('#edType').addEventListener('change', e=>{ if (e.target.value==='Extension') d.querySelector('#edSeason').value = extSeason(); warn(); });
  for (const id of ['#edTeam','#edPlayer','#edYears','#edSeason']) d.querySelector(id).addEventListener('input', warn);
  d.querySelector('#edTeam').addEventListener('change', e=>{
    const r = S.seeds.find(t=>(cap?.teams[t.rid]?.tab||t.tab)===e.target.value)?.rid;
    d.querySelector('#edList').innerHTML = (S.teams[r]?.roster.players||[]).map(p=>`<option value="${esc(player(p)[0])}">`).join('');
  });
}

async function vMoves(){
  const cap = await loadCap().catch(()=>null);
  const fx = id => (cap?.log || []).filter(l=>l.ref===id && l.kind!=='trade');
  const list = (await moves(S.week) || []).filter(x=>x.status==='complete').sort((a,b)=>b.created-a.created);
  const item = x => {
    const by = {};
    for (const [p,rid] of Object.entries(x.adds||{})) (by[rid] ??= {a:[],d:[]}).a.push(p);
    for (const [p,rid] of Object.entries(x.drops||{})) (by[rid] ??= {a:[],d:[]}).d.push(p);
    for (const pk of x.draft_picks||[]) (by[pk.owner_id] ??= {a:[],d:[],pk:[]}, by[pk.owner_id].pk ??= []).push(`${pk.season} round ${pk.round} pick`);
    const label = {trade:'Trade', waiver:'Waiver', free_agent:'Free agent'}[x.type] || x.type;
    const bid = x.settings?.waiver_bid != null ? ` · $${esc(x.settings.waiver_bid)} FAAB` : '';
    const deal = '';
    return `<div class="card tx"><div class="mute small"><span class="pill ${x.type==='trade'?'hot':''}">${esc(label)}</span>
      ${new Date(x.created).toLocaleString(undefined,{weekday:'short',hour:'numeric',minute:'2-digit'})}${bid}${deal}</div>`+
      Object.entries(by).map(([rid,v])=>`<p><span class="who">${tName(rid)}</span><br>`+
        v.a.map(p=>`<span class="add">+ ${esc(player(p)[0])}</span> <span class="mute small">${esc(player(p)[1])}</span>`).join('<br>')+
        (v.a.length&&v.d.length?'<br>':'')+
        v.d.map(p=>`<span class="drop">− ${esc(player(p)[0])}</span> <span class="mute small">${esc(player(p)[1])}</span>`).join('<br>')+
        (v.pk||[]).map(s=>`<br><span class="add">+ ${esc(s)}</span>`).join('')+'</p>').join('')+
      (fx(x.transaction_id).length ? `<p class="capfx small">${fx(x.transaction_id).map(l=>esc(l.text)).join('<br>')}</p>` : '')+'</div>';
  };
  return weekBar('Moves') + (list.map(item).join('') || '<p class="empty">No completed moves this week.</p>');
}

let ruleCat = 'All', ruleQ = '';
function vRules(){
  const rules = S.cfg.rules || [], cats = ['All', ...new Set(rules.map(r=>r.category).filter(Boolean)), ...(S.cfg.rulings?.length?['Rulings']:[])];
  const links = [S.cfg.bylawsUrl && `<a href="${esc(S.cfg.bylawsUrl)}" target="_blank" rel="noopener">Full by-laws</a>`,
    S.cfg.cap?.sheetId && `<a href="https://docs.google.com/spreadsheets/d/${esc(S.cfg.cap.sheetId)}/edit" target="_blank" rel="noopener">League sheet</a>`].filter(Boolean).join(' · ');
  return `<h2>House rules</h2><p class="mute small" style="margin:0">Our homebrew rules, kept by ${esc(S.cfg.commissioner||'the commish')}. Sleeper doesn't enforce these. ${links}</p>
    <input id="q" class="search" type="search" placeholder="Search the rules" value="${esc(ruleQ)}" aria-label="Search the rules">
    <div class="chips" role="group" aria-label="Category">${cats.map(c=>`<button data-cat="${esc(c)}" aria-pressed="${c===ruleCat}">${esc(c)}</button>`).join('')}</div>
    <div id="ruleList"></div>`;
}
function drawRules(){
  const q = ruleQ.toLowerCase(), hit = o => !q || JSON.stringify(o).toLowerCase().includes(q);
  let h = '';
  if (ruleCat !== 'Rulings'){
    const rs = (S.cfg.rules||[]).filter(r=>(ruleCat==='All'||r.category===ruleCat) && hit(r));
    h += rs.map((r,i)=>`<details class="card rule" id="rule-${esc(r.id||i)}"><summary><h3>${esc(r.title)}</h3>
      <span class="pill">${esc(r.category||'General')}</span><p>${esc(r.summary)}</p></summary>
      ${r.details?`<div class="body">${md(r.details)}</div>`:''}</details>`).join('');
  }
  if (ruleCat === 'All' || ruleCat === 'Rulings'){
    const rl = (S.cfg.rulings||[]).filter(hit);
    if (rl.length) h += '<h2>Commish rulings</h2>' + rl.map(r=>`<div class="card"><div class="mute small">${fmtDate(r.date)}</div><h3>${esc(r.title)}</h3>${md(r.body)}</div>`).join('');
  }
  $('#ruleList').innerHTML = h || '<p class="empty">No rules match that.</p>';
}

function vSetup(err){
  return `<div class="setup"><h2>Connect your Sleeper league</h2>
    <p>Paste your league ID. In Sleeper, open the league, then <strong>Settings → General</strong>, and scroll to the bottom.</p>
    <form id="setupForm"><label for="lid" class="small mute">League ID</label>
    <input id="lid" inputmode="numeric" autocomplete="off" placeholder="1048123456789012345">
    <button class="btn" type="submit">Load league</button></form>
    ${err?`<p class="err">${esc(err)}</p>`:''}
    <p class="mute small">You can still read the house rules while you're not connected.</p></div>`;
}

/* ---------- history: all-time records, start/sit, trade archive ---------- */
let HIST = null;
async function loadHistory(){
  if (HIST) return HIST;
  const get = f => fetch(f, {cache:'no-cache'}).then(r=>{ if (!r.ok) throw new Error(f+' is missing'); return r.json(); });
  const [h, blog] = await Promise.all([get('data/history.json'), get('data/trade-blog.json').catch(()=>({posts:{}}))]);
  h.blog = blog.posts || {};
  h.byYear = Object.fromEntries(h.seasons.map(s=>[s.season, s]));
  h.trades.sort((a,b)=>a.created-b.created);
  return HIST = h;
}
const oName = uid => S.cfg.cap?.owners?.[uid]?.tab || S.cfg.formerOwners?.[uid] || HIST?.owners[uid]?.name || 'Unknown';
const oLink = uid => `<a href="#owner-${esc(uid)}">${esc(oName(uid))}</a>`;
const pct = (w, l, t=0) => (w+l+t) ? ((w + t/2) / (w+l+t) * 100).toFixed(1) + '%' : '–';
const ord = n => n + (n%100>10 && n%100<14 ? 'th' : ({1:'st',2:'nd',3:'rd'}[n%10] || 'th'));
const gradeCls = g => 'grade g' + (g||'?')[0];

// One row per owner: regular-season head-to-head, median games, playoff games, titles.
function allTime(h){
  const A = {};
  const row = uid => A[uid] ??= {uid, w:0, l:0, t:0, mw:0, ml:0, pw:0, pl:0, pf:0, seasons:0, titles:0, finals:0, losers:0, ss:[0,0]};
  for (const s of h.seasons) for (const t of s.teams){
    const r = row(t.uid);
    r.w += t.w; r.l += t.l; r.t += t.t; r.mw += t.mw; r.ml += t.ml; r.pf += t.pf; r.seasons++;
    if (t.ss){ r.ss[0] += t.ss.correct; r.ss[1] += t.ss.slots; }
    if (s.champion === t.uid) r.titles++;
    if (s.runnerUp === t.uid) r.finals++;
    if (s.status === 'complete' && s.lowestSeed === t.uid) r.losers++;
  }
  for (const g of h.games) if (g[6]){
    if (g[3] > g[5]){ row(g[2]).pw++; row(g[4]).pl++; } else if (g[5] > g[3]){ row(g[4]).pw++; row(g[2]).pl++; }
  }
  return Object.values(A).map(r=>({...r, all:(r.w + r.mw + r.t/2) / (r.w+r.l+r.t+r.mw+r.ml)}))
    .sort((a,b)=>b.all - a.all);
}

// Title playoffs per owner: seasons in them (a top-6 seed; 6 teams make it), and games played and won there
// (winners-bracket games while still alive for the title: the 3rd-place game doesn't count; round tag in history.json games[7]; a bye isn't a game).
const PO_TEAMS = 6;
function playoffApps(h){
  const A = {};
  for (const s of h.seasons) for (const t of s.teams){ const r = A[t.uid] ??= {uid:t.uid, seasons:0, made:0, games:0, w:0, l:0};
    r.seasons++; if (t.seed && t.seed <= PO_TEAMS) r.made++; }
  for (const g of h.games) if (g[7] && g[7] !== '3rd place') for (const [u, me, op] of [[g[2], g[3], g[5]], [g[4], g[5], g[3]]]){ const r = A[u]; if (!r) continue;
    r.games++; if (me > op) r.w++; else if (me < op) r.l++; }
  return Object.values(A);
}

let histTab = 'trophies', recCat = 'weeks', h2hFormer = false;
// Nickname catalog (data/nicknames.json, built with the history): filtered in place so the search box keeps focus.
let NICKS = null, nickQ = '', nickOwner = '', nickTeam = '';
const loadNicks = () => NICKS ??= fetch('data/nicknames.json', {cache:'no-cache'}).then(r=>r.ok ? r.json() : {nicknames:[]}).catch(()=>({nicknames:[]}));
function drawNicks(){
  const el = document.getElementById('nickList'); if (!el) return;
  loadNicks().then(n=>{
    const q = nickQ.trim().toLowerCase(), L = (n.nicknames || []).filter(x=>(!nickOwner || x.uid === nickOwner)
      && (!nickTeam || (nickTeam === 'FA' ? (!x.team || x.team === 'FA') : x.team === nickTeam))
      && (!q || [x.nick, x.name, oName(x.uid), x.team].join(' ').toLowerCase().includes(q)));
    const yy = v => `'${String(v).slice(2)}`;
    const span = x => x.current ? (x.first === x.last ? '' : `since ${yy(x.first)}`) : (x.first === x.last ? `${x.first} only` : `${yy(x.first)}–${yy(x.last)}`);
    const row = x => `<li>${headshot(x.pid, x.pos)}<span class="tv"><b>“${esc(x.nick)}”</b><br><span class="small">${esc(x.name)} <span class="mute">${esc(x.pos)}${x.team && x.team !== 'FA' ? ' · ' + esc(x.team) : ''}</span> · ${oLink(x.uid)}${span(x) ? ` <span class="mute">· ${span(x)}</span>` : ''}${x.seen ? ` <span class="mute">· spotted ${new Date(x.seen + 'T12:00:00').toLocaleDateString(undefined,{month:'short',day:'numeric'})}</span>` : ''}</span></span></li>`;
    const by = {}; for (const x of L) (by[x.first] ??= []).push(x);
    el.innerHTML = `<p class="mute small">${L.length} nickname${L.length === 1 ? '' : 's'}</p>` + (L.length ? Object.keys(by).sort((a,b)=>b-a).map(y=>`<div class="card rec"><h3>First seen in ${y}</h3><ul class="travel nicks">${by[y].map(row).join('')}</ul></div>`).join('')
      : '<p class="empty">No nicknames match.</p>');
  });
}
const HTABS = [['trophies','Trophies'],['standings','Standings'],['records','Records'],['h2h','Head-to-head'],['startsit','Start/sit'],['nicks','Nicknames'],['more','Trades & drafts']];
async function vHistory(){
  const h = await loadHistory(), rows = allTime(h);
  const done = h.seasons.filter(s=>s.status==='complete').reverse();
  const cur = h.seasons.find(s=>s.status!=='complete');
  let o = `<h2>League history</h2><p class="mute small" style="margin-top:-6px">${h.seasons[0].season}–${h.seasons.at(-1).season} · ${h.games.length} games · ${h.trades.length} trades</p>
    <div class="chips" role="group" aria-label="History section">${HTABS.map(([k,l])=>`<button data-htab="${k}" aria-pressed="${k===histTab}">${l}</button>`).join('')}</div>`;

  if (histTab === 'trophies') o += done.map(s=>`<a class="card troph tlink" href="#season-${s.season}"><div class="yr">${s.season}</div><div>
      <div class="champ">🏆 ${esc(oName(s.champion))}</div>
      <div class="small">Runner-up ${esc(oName(s.runnerUp))}${s.third?` · 3rd ${esc(oName(s.third))}`:''}</div>
      <div class="small mute">Top seed ${esc(oName(s.topSeed))} · League loser ${esc(oName(s.lowestSeed))}${s.toiletWinner?` · Toilet Bowl ${esc(oName(s.toiletWinner))}`:''}</div>${(s.hotMiss||[]).map(x=>`<div class="small hotmiss">🔥 Would-be champ: ${esc(oName(x.uid))} missed the playoffs, then outscored every team still alive every playoff week (${x.weeks.map(w=>`Wk ${w.week} ${pts(w.pts)} v ${pts(w.best)}`).join(', ')})</div>`).join('')}
    </div><span class="chev">›</span></a>`).join('') + (done.length ? '<p class="mute small">Tap a season for its brackets, records and lineups.</p>' : '') + (cur ? `<p class="mute small">${cur.season} is still being played.</p>` : '');

  if (histTab === 'standings') o += `<div class="scroll"><table class="std hist"><thead><tr><th>Owner</th><th>Win %</th><th>H2H</th><th>Median</th><th>Playoffs</th><th>🏆</th></tr></thead><tbody>` +
    rows.map(r=>`<tr><td class="tm">${oLink(r.uid)} <span class="mute small">${r.seasons}y</span></td>
      <td><b>${(r.all*100).toFixed(1)}%</b></td><td>${r.w}-${r.l}${r.t?'-'+r.t:''}</td><td>${r.mw+r.ml ? r.mw+'-'+r.ml : '–'}</td>
      <td>${r.pw+r.pl ? r.pw+'-'+r.pl : '–'}</td><td>${r.titles || ''}</td></tr>`).join('') +
    `</tbody></table></div><p class="mute small">Win % counts regular-season games, both head-to-head and against the league median (played since 2023). Playoff games are shown separately. Tap an owner for their head-to-head records.</p>`;
  if (histTab === 'standings'){
    const P = playoffApps(h).sort((a,b)=>b.made/b.seasons - a.made/a.seasons || b.made - a.made || b.games - a.games);
    o += `<h3 class="recsub">Playoff appearances</h3><div class="scroll"><table class="std hist"><thead><tr><th>Owner</th><th>Made it</th><th>%</th><th>Games</th><th>Record</th></tr></thead><tbody>` +
      P.map(r=>`<tr><td class="tm">${oLink(r.uid)}</td><td>${r.made} of ${r.seasons}</td><td><b>${Math.round(r.made/r.seasons*100)}%</b></td><td>${r.games || '–'}</td><td>${r.games ? `${r.w}-${r.l}` : '–'}</td></tr>`).join('') +
      `</tbody></table></div><p class="mute small">Seasons as one of the ${PO_TEAMS} playoff seeds, this season included. Games and record count only games with the title on the line: quarterfinals, semifinals and the final (not the 3rd-place game); a first-round bye isn't a game.</p>`;
  }

  if (histTab === 'records') o += recordsView(h);
  if (histTab === 'h2h') o += h2hGrid(h);
  if (histTab === 'startsit') o += startSit(h);
  if (histTab === 'nicks'){
    const n = await loadNicks(), L = n.nicknames || [];
    const owners = [...new Set(L.map(x=>x.uid))].map(u=>[u, oName(u)]).sort((a,b)=>a[1].localeCompare(b[1]));
    const teams = [...new Set(L.map(x=>x.team).filter(t=>t && t !== 'FA'))].sort();
    o += `<p class="mute small">Every nickname an owner has given a player in Sleeper, newest first. Search by nickname or player, or pick an owner or NFL team.</p>
      <input id="nickQ" class="search" type="search" placeholder="Search: a nickname or a player" value="${esc(nickQ)}" aria-label="Search nicknames">
      <div class="nickf"><select id="nickOwner" class="recsel" aria-label="Owner"><option value="">All owners</option>${owners.map(([u,nm])=>`<option value="${esc(u)}" ${u===nickOwner?'selected':''}>${esc(nm)}</option>`).join('')}</select>
      <select id="nickTeam" class="recsel" aria-label="NFL team"><option value="">All NFL teams</option>${teams.map(t=>`<option ${t===nickTeam?'selected':''}>${esc(t)}</option>`).join('')}${L.some(x=>x.team==='FA'||!x.team)?`<option value="FA" ${nickTeam==='FA'?'selected':''}>Free agents and retired</option>`:''}</select></div>
      <div id="nickList"></div>
      <p class="mute small">Sleeper doesn't record when a nickname was set, so each one is dated by the first season it shows up on that owner's roster. New ones get the date they were first spotted. A nickname that's gone from Sleeper shows the seasons it was used. NFL teams are where each player is now.</p>`;
  }
  if (histTab === 'more'){
    const recent = h.trades.slice(-3).reverse();
    o += `<h3>Recent trades</h3>` + recent.map(t=>tradeCard(h, t)).join('') + `<a class="card link" href="#trades">All ${h.trades.length} trades, with grades <span>›</span></a>`;
    const dn = (h.drafts||[]).filter(d=>d.picks.length);
    if (dn.length) o += `<h3>Drafts</h3><a class="card link" href="#drafts">Every draft since ${dn[0].season}: ${dn.reduce((n,d)=>n+d.picks.length,0)} picks <span>›</span></a>`;
  }
  return o;
}

// A finished season's page (#season-<year>): both brackets, final records, and each team's usual lineup.
// The data is built by tools/build-seasons.mjs.
const SEASONS = {}; let seasonTeam = {};
const wkList = ws => { const out = []; for (const w of ws){ const l = out.at(-1); if (l && w === l[1] + 1) l[1] = w; else out.push([w, w]); }
  return out.map(([a,b]) => a===b ? a : a+'–'+b).join(', '); };
async function vSeason(year){
  const back = '<a class="back" href="#history">‹ History</a>';
  const h = await loadHistory(), s = h.seasons.find(x=>x.season === +year);
  const d = await (SEASONS[year] ??= fetch(`data/seasons/${+year}.json`, {cache:'no-cache'}).then(r=>r.ok ? r.json() : null).catch(()=>null));
  if (!s || !d) return back + `<p class="empty">No season page for ${esc(year)} yet.</p>`;
  const byRid = Object.fromEntries(d.teams.map(t=>[t.rid, t]));
  const ctx = {start:d.playoffStart, seed:rid => byRid[rid]?.seed, name:rid => esc(oName(byRid[rid]?.uid)), score:(w, rid) => d.scores?.[w]?.[rid]};
  const finish = uid => s.champion===uid ? '🏆' : s.runnerUp===uid ? '2nd' : s.third===uid ? '3rd' : s.toiletWinner===uid ? '🚽' : '';
  let o = back + `<h2>${d.season} season</h2><p class="mute small" style="margin-top:-6px">🏆 ${oLink(s.champion)} · Runner-up ${oLink(s.runnerUp)}${s.third?` · 3rd ${oLink(s.third)}`:''}${s.toiletWinner?` · Toilet Bowl ${oLink(s.toiletWinner)}`:''}</p>`;
  o += await bracket(d.wb, 'Playoffs', '', ctx);
  o += await bracket(d.lb, 'Toilet Bowl', '', ctx);
  o += `<h2>Final records</h2><div class="scroll"><table class="srec"><thead><tr><th>Team</th><th>H2H</th>${d.median?'<th>Med</th>':''}<th>PF</th><th>PA</th></tr></thead><tbody>` +
    d.teams.map(t=>`<tr><td class="tm"><span class="mute">${t.seed}</span> ${oLink(t.uid)} <span class="small">${finish(t.uid)}</span><br><span class="mute small">${esc(t.team||'')}</span></td><td>${t.w}-${t.l}${t.t?'-'+t.t:''}</td>
      ${d.median?`<td>${t.mw}-${t.ml}</td>`:''}<td>${Math.round(t.pf)}</td><td>${Math.round(t.pa)}</td></tr>`).join('') +
    `</tbody></table></div><p class="mute small">Regular season only, in seed order.${d.median?' Med: the second game each week, against the league median.':''}</p>`;
  const pick = seasonTeam[year] ??= s.champion, L = d.lineups[pick];
  o += `<h2>Lineups</h2><div class="card slineup"><select id="seasonTeam" class="recsel" data-year="${d.season}" aria-label="Team">${d.teams.map(t=>`<option value="${esc(t.uid)}"${t.uid===pick?' selected':''}>${esc(oName(t.uid))}${t.team?' · '+esc(t.team):''}</option>`).join('')}</select>`;
  if (L){
    o += `<p class="mute small">The players who were in the starting lineup most weeks (${L.weeks}-week regular season). Rank: his finish at his position that fantasy season, with this league's scoring.</p><ul class="slist">` +
      L.core.map(c=>`<li><span class="pill pos-${esc(c.pos)}">${esc(c.pos)}</span><span class="sn"><b>${esc(c.name)}</b> <span class="mute small">${esc(c.nfl||'')}</span>
        <br><span class="mute small">Started ${c.starts} of ${L.weeks} · ${pts(c.ppg)} a start</span>${c.missed.length?`<br><span class="tag miss">Missed wk ${wkList(c.missed)}</span>`:''}</span>
        <span class="rk">${c.rank?esc(c.rank):'–'}</span></li>`).join('') + '</ul>';
    if (L.others.length) o += `<p class="small"><b>Also started:</b> ${L.others.map(x=>`${esc(x.name)} <span class="mute">(${x.starts}${x.rank?', '+esc(x.rank):''})</span>`).join(', ')}</p>`;
  }
  o += `</div><p class="mute small">"Missed" means his NFL team played that week and he didn't (hurt, suspended or inactive), while he was on this roster. Byes don't count.</p>`;
  return o;
}

// Records: top 3s, built by tools/build-history.mjs. A {pts, count} entry is a score many shared (usually 0).
const REC_CATS = [['weeks','Team weeks'],['seasons','Seasons'],['best','Best starts by position'],['worst','Worst starts by position'],['playoffs','Playoff performances'],['nfl','Loyalty'],['bench','Wasted on the bench'],['pseason','Best player seasons'],['streaks','Longest win streaks'],['travel','Most-traveled players'],['starts','Most starts'],['careerpts','Most career points'],['cuts','Most-cut players'],['ages','Oldest and youngest starters'],['waivers','Transactions']];
function recordsView(h){
  const R = h.records;
  if (!R) return '<p class="empty">Records will show after the next history update.</p>';
  const MEDAL = ['🥇','🥈','🥉'];
  const when = x => `Wk ${x.week} '${String(x.season).slice(2)}${x.wb ? ` <span class="pill rk">${esc(x.wb)}</span>` : x.po ? ' <span class="pill rk">playoffs</span>' : ''}`;
  const pts = v => Number(v).toFixed(2).replace(/\.?0+$/, '') || '0';
  const tally = w => { const n = {}; for (const u of w) n[u] = (n[u]||0) + 1;
    return Object.entries(n).sort((a,b)=>b[1]-a[1]).map(([u,c])=>oLink(u) + (c>1?` ×${c}`:'')).join(', '); };
  const row = (x, i, who, low) => { const r = low ? `<span class="mute">${i+1}</span>` : MEDAL[i]||'';
    return x.count
    ? `<tr><td>${r}</td><td><b>${pts(x.pts)}</b></td><td colspan="2"><span class="mute">happened <b>${x.count}</b> times</span>${x.who ? `<div class="small">${tally(x.who)}</div>` : ''}</td></tr>`
    : `<tr><td>${r}</td><td><b>${pts(x.pts)}</b></td><td>${who(x)}</td><td class="mute small" style="white-space:nowrap">${when(x)}</td></tr>`; };
  const table = (title, list, who, low=false) => `<div class="card rec"><h3>${title}</h3>${list.length
    ? `<table class="std hist rec"><tbody>${list.map((x,i)=>row(x,i,who,low)).join('')}</tbody></table>` : '<p class="mute small">None yet.</p>'}</div>`;
  const team = x => oLink(x.uid);
  const player = x => `${esc(x.name)}<div class="small mute">${oLink(x.uid)}</div>`;
  const POS = ['QB','RB','WR','TE','K','DEF'];
  const season = (title, list, k, low=false) => `<div class="card rec"><h3>${title}</h3><table class="std hist rec"><tbody>${list.map((x,i)=>
    `<tr><td>${low ? `<span class="mute">${i+1}</span>` : MEDAL[i]}</td><td><b>${pts(x[k])}</b></td><td>${oLink(x.uid)}</td><td class="mute small">${x.season} · ${x.w}-${x.l}</td></tr>`).join('')}</tbody></table></div>`;
  let o = `<label class="small mute" for="recCat">Show</label>
    <select id="recCat" class="recsel">${REC_CATS.map(([k,l])=>`<option value="${k}"${k===recCat?' selected':''}>${l}</option>`).join('')}</select>`;
  if (recCat === 'weeks'){
    o += table('Most points in a week', R.weekHigh, team) + table('Fewest points in a week', R.weekLow, team, true);
    // head-to-head margins, from every game (ties left out)
    const G = (h.games||[]).map(([season, week, a, ap, b, bp, po]) => ap > bp ? {season, week, uid:a, wp:ap, lid:b, lp:bp, po} : {season, week, uid:b, wp:bp, lid:a, lp:ap, po})
      .filter(g => g.wp !== g.lp).map(g => ({...g, pts:Math.round((g.wp - g.lp) * 100) / 100}));
    const mg = x => `${oLink(x.uid)} <span class="mute small">beat</span> ${oLink(x.lid)}<div class="small mute">${pts(x.wp)} to ${pts(x.lp)}</div>`;
    o += table('Closest wins', [...G].sort((a,b)=>a.pts-b.pts).slice(0,3), mg) + table('Biggest blowouts', [...G].sort((a,b)=>b.pts-a.pts).slice(0,3), mg)
      + '<p class="mute small">Winning margins in head-to-head games: regular season, playoffs and Toilet Bowl. Ties don\'t count.</p>';
    // both teams' points added together, every game (ties count here)
    const GT = (h.games||[]).map(([season, week, a, ap, b, bp, po]) => ({season, week, po, pts:Math.round((ap + bp) * 100) / 100, ...(ap >= bp ? {a, ap, b, bp} : {a:b, ap:bp, b:a, bp:ap})}));
    const tot = x => `${oLink(x.a)} <span class="mute small">vs</span> ${oLink(x.b)}<div class="small mute">${pts(x.ap)} to ${pts(x.bp)}</div>`;
    o += table('Most points in a matchup', [...GT].sort((x,y)=>y.pts-x.pts).slice(0,3), tot) + table('Fewest points in a matchup', [...GT].sort((x,y)=>x.pts-y.pts).slice(0,3), tot, true)
      + '<p class="mute small">Both teams\' points added together, in every head-to-head game.</p>';
  }
  if (recCat === 'seasons') o += season('Most points for', R.mostPF, 'pf') + season('Fewest points for', R.fewestPF, 'pf', true)
    + season('Most points against', R.mostPA, 'pa') + season('Fewest points against', R.fewestPA, 'pa')
    + '<p class="mute small">Regular season only. A season counts once its regular season is over.</p>';
  if (recCat === 'best') o += POS.map(p=>table(`${p}`, R.posHigh[p]||[], player)).join('');
  // QB stacks: a QB and an RB/WR/TE from the same NFL team, started together in one week (points summed)
  const stackT = (title, list, low=false) => !list ? '' : table(title, list, x => `<div class="stk">${esc(x.qb.name)} <span class="mute small">QB ${pts(x.qb.pts)}</span><br>+ ${esc(x.mate.name)} <span class="mute small">${esc(x.mate.pos)} ${pts(x.mate.pts)}</span></div><div class="small mute">${esc(x.team)} · ${oLink(x.uid)}</div>`, low);
  if (recCat === 'best') o += stackT('QB stacks · regular season', R.stackHigh) + (R.stackHigh ? '<p class="mute small">A QB stack is a QB and an RB, WR or TE from the same NFL team, both started in the same week. The score is the two added together.</p>' : '');
  if (recCat === 'nfl'){
    const lg = t => `<img class="nfllogo" alt="" src="https://a.espncdn.com/i/teamlogos/nfl/500/${esc((ESPN_TEAM[t]||t).toLowerCase())}.png" onerror="this.style.visibility='hidden'">`;
    const pct = v => `${Number(v) && Number(v) < 0.1 ? '<0.1' : Number(v).toFixed(1)}%`;
    const O = R.oneTeam, T = R.teamLoyalty;
    if (!O || !T) o += '<p class="empty">These will show after the next history update.</p>';
    else {
      o += `<div class="card rec"><h3>Most of one lineup from one NFL team</h3><table class="std hist rec"><tbody>${O.top.map((x,i)=>
        `<tr><td>${MEDAL[i]}</td><td class="lgc">${lg(x.team)}</td><td class="wrap"><b>${x.n} of ${x.of}</b> <span class="mute small">${esc(x.team)} · ${pts(x.pts)} pts</span>
          <div class="small">${x.players.map(p=>`${esc(p.name)} <span class="mute">${esc(p.pos)} ${pts(p.pts)}</span>`).join(', ')}</div><div class="small mute">${oLink(x.uid)} · ${when(x)}</div></td></tr>`).join('')}</tbody></table>
        ${O.tied > 3 ? `<p class="mute small">${O.tied} lineups have had ${O.top[0].n} starters from one team, the most anyone's done. Ties go to the most points those players scored together.</p>` : ''}</div>`;
      o += `<div class="card rec"><h3>Each owner's most-started player</h3><p class="mute small">The player each owner has put in a starting spot the most weeks since 2021 (defenses left out), with the points he scored for them.</p>
        <ul class="travel">${T.filter(x=>x.player?.length).map(x=>`<li><span class="hsgrp">${x.player.map(p=>headshot(p.pid, p.pos)).join('')}</span><span class="tv">${x.player.map(p=>`<b>${esc(p.name)}</b> <span class="mute small nowrap">${esc(p.pos)} · ${Math.round(p.pts).toLocaleString()} pts</span>`).join('<br>')}
          <br><span class="small">${oLink(x.uid)}${x.player.length > 1 ? ` <span class="pill rk">tied</span>` : ''}</span></span>
          <span class="tn"><b>${x.player[0].n}</b><span class="mute small">starts</span></span></li>`).join('')}</ul></div>`;
      o += `<div class="card rec"><h3>Each owner's favorite and least favorite NFL team</h3>
        <p class="mute small">Share of every starting spot they've filled since 2021: regular season, playoffs, Toilet Bowl and grudge matches.</p>
        <table class="std loyal"><thead><tr><th>Owner</th><th>Most started</th><th>Least started</th></tr></thead><tbody>${T.map(x=>{
          const cell = (l, low) => l.length > 4 ? `<span class="small mute">${l.length} teams at ${pct(l[0].pct)}</span>`
            : l.map(t=>`<span class="lt">${lg(t.team)}<span><b>${esc(t.team)}</b> <span class="mute small">${pct(t.pct)}</span></span></span>`).join('');
          return `<tr><td>${oLink(x.uid)}<div class="small mute">${x.slots} starts</div></td><td>${cell(x.most)}</td><td>${cell(x.least, 1)}</td></tr>`; }).join('')}</tbody></table></div>`;
    }
  }
  if (recCat === 'playoffs') o += '<p class="mute small">Starts in title-playoff games: quarterfinals, semifinals, the final and the 3rd-place game. The Toilet Bowl and the grudge match don\'t count.</p><h3 class="recsub">The best</h3><p class="mute small">The highest-scoring starts at each position.</p>'
    + (R.playoffHigh ? POS.map(p=>table(`${p}`, R.playoffHigh[p]||[], player)).join('') + stackT('QB stacks', R.playoffStackHigh) + (R.playoffLow ? '<h3 class="recsub">The worst</h3><p class="mute small">The lowest-scoring starts at each position.</p>' + POS.map(p=>table(`${p}`, R.playoffLow[p]||[], player, true)).join('') + stackT('QB stacks', R.playoffStackLow, true) : '') : '<p class="empty">These will show after the next history update.</p>');
  if (recCat === 'worst') o += POS.map(p=>table(`${p}`, R.posLow[p]||[], player, true)).join('')
    + stackT('QB stacks · regular season', R.stackLow, true)
    + '<p class="mute small">When more than two starts share a score, they show as one line with a count. Zeros (usually a player who sat out) are just counted.</p>';
  if (recCat === 'bench') o += '<p class="mute small">The most points a player scored while sitting on the bench, by position. Ouch.</p>' + POS.map(p=>table(`${p}`, R.benchHigh[p]||[], player)).join('');
  if (recCat === 'travel'){
    const J = R.journeymen || [];
    return o + `<div class="card rec"><h3>Most teams in league history</h3>${J.length ? `<ul class="travel">${J.map(x=>`<li>${headshot(x.pid, x.pos)}
      <span class="tv"><b>${esc(x.name)}</b> <span class="mute small">${esc(x.pos)}</span><br><span class="small">${x.owners.map(w=>`${esc(oName(w.uid))} <span class="mute">'${String(w.season).slice(2)}</span>`).join(' → ')}</span></span>
      <span class="tn"><b>${x.count}</b><span class="mute small">teams</span></span></li>`).join('')}</ul>` : '<p class="mute small">None yet.</p>'}</div>
      <p class="mute small">Different owners a player has belonged to: drafted, traded for, picked up, or on the roster in a played week. The arrow order is when he first joined each one, with the season. QBs, RBs, WRs and TEs only, since kickers and defenses get streamed. Ties for third are all shown.</p>`;
  }
  if (recCat === 'ages'){
    const age = x => `${x.years} yrs${x.extra ? `, ${x.extra} day${x.extra === 1 ? '' : 's'}` : ''}`;
    const card = (title, L) => `<div class="card rec"><h3>${title}</h3>${L?.length ? `<ul class="travel">${L.map(x => `<li>${headshot(x.pid, x.pos)}
      <span class="tv"><b>${esc(x.name)}</b><br><span class="small">${oLink(x.uid)} <span class="mute">· ${when(x)}</span></span></span>
      <span class="tn"><b>${x.years}</b><span class="mute small" style="white-space:nowrap">${x.extra ? `+${x.extra} d` : 'yrs'}</span></span></li>`).join('')}</ul>` : '<p class="mute small">None yet.</p>'}</div>`;
    return o + '<p class="mute small">The oldest and youngest players to start a game in this league, by position: each player\'s oldest (or youngest) start, for the owner who started him.</p>'
      + ['QB','RB','WR','TE','K'].map(p => card(`Oldest ${p}`, (R.oldest||{})[p]) + card(`Youngest ${p}`, (R.youngest||{})[p])).join('')
      + '<p class="mute small">Age on the Sunday of that NFL week, so it can be off by a few days for a Thursday or Monday game. The big number is years, plus days past that birthday. Regular season and playoffs. Defenses don\'t have ages, so they\'re left out.</p>';
  }
  if (recCat === 'starts'){
    const M = R.mostStarts || {};
    const span = x => x.first === x.last ? `'${String(x.first).slice(2)}` : `'${String(x.first).slice(2)}–'${String(x.last).slice(2)}`;
    const who = by => by.slice(0, 3).map(b => `${esc(oName(b.uid))} <span class="mute">×${b.n}</span>`).join(' · ') + (by.length > 3 ? ` <span class="mute">+${by.length - 3} more</span>` : '');
    const card = pos => { const L = M[pos] || [];
      return `<div class="card rec"><h3>${pos}</h3>${L.length ? `<ul class="travel">${L.map(x => `<li>${headshot(x.pid, x.pos)}
        <span class="tv"><b>${esc(x.name)}</b> <span class="mute small">${span(x)}</span><br><span class="small">${who(x.by)}</span></span>
        <span class="tn"><b>${x.count}</b><span class="mute small">starts</span></span></li>`).join('')}</ul>` : '<p class="mute small">None yet.</p>'}</div>`; };
    return o + '<p class="mute small">The players started the most weeks in this league, by position, and which owners started him.</p>' + POS.map(card).join('')
      + '<p class="mute small">Every week since 2021 that a player was in a starting spot, on any team: regular season and playoffs, the Toilet Bowl included. Ties for third are all shown.</p>';
  }
  if (recCat === 'careerpts'){
    const M = R.mostPoints || {};
    const span = x => x.first === x.last ? `'${String(x.first).slice(2)}` : `'${String(x.first).slice(2)}–'${String(x.last).slice(2)}`;
    const n1 = v => Number(v).toLocaleString(undefined, {maximumFractionDigits:1});
    const who = by => by.slice(0, 3).map(b => `${esc(oName(b.uid))} <span class="mute">${Math.round(b.pts).toLocaleString()}</span>`).join(' · ') + (by.length > 3 ? ` <span class="mute">+${by.length - 3} more</span>` : '');
    const card = pos => { const L = M[pos] || [];
      return `<div class="card rec"><h3>${pos}</h3>${L.length ? `<ul class="travel">${L.map(x => `<li>${headshot(x.pid, x.pos)}
        <span class="tv"><b>${esc(x.name)}</b> <span class="mute small">${span(x)}</span><br><span class="small">${who(x.by)}</span></span>
        <span class="tn"><b>${n1(x.pts)}</b><span class="mute small">pts</span></span></li>`).join('')}</ul>` : '<p class="mute small">None yet.</p>'}</div>`; };
    return o + '<p class="mute small">The most fantasy points scored in this league by position, counting only weeks a player was in a starting spot, and which owners got them (rounded).</p>' + POS.map(card).join('')
      + '<p class="mute small">Points on the bench don\'t count. Every week since 2021 on any team: regular season and playoffs, the Toilet Bowl included. Ties for third are all shown.</p>';
  }
  if (recCat === 'cuts'){
    const M = R.mostCut || {};
    const span = x => x.first === x.last ? `'${String(x.first).slice(2)}` : `'${String(x.first).slice(2)}–'${String(x.last).slice(2)}`;
    const card = pos => { const L = M[pos] || [];
      return `<div class="card rec"><h3>${pos}</h3>${L.length ? `<ul class="travel">${L.map(x => `<li>${headshot(x.pid, x.pos)}
        <span class="tv"><b>${esc(x.name)}</b> <span class="mute small">${span(x)}</span><br><span class="small">${x.by.map(b => `${esc(oName(b.uid))}${b.n > 1 ? ` <span class="mute">×${b.n}</span>` : ''}`).join(' · ')}</span></span>
        <span class="tn"><b>${x.count}</b><span class="mute small">cuts</span></span></li>`).join('')}</ul>` : '<p class="mute small">None yet.</p>'}</div>`; };
    return o + '<p class="mute small">The players owners have dropped the most, by position, and who dropped them.</p>' + POS.map(card).join('')
      + '<p class="mute small">Every free-agent and waiver drop since 2021. Commissioner moves, like the roster setup before each season, don\'t count. Ties for third are all shown.</p>';
  }
  if (recCat === 'waivers'){
    const wk = x => `Wk ${x.week} '${String(x.season).slice(2)}`;
    const money = v => '$' + v;
    // bids only mean something in FAAB seasons; before FAAB (2021-2024) every claim shows $0, so hide the amounts
    const faab = x => x.bids.some(b => b.bid > 0);
    const others = (x, lead) => { const rest = x.bids.filter(b => !b.won);
      return rest.length ? `<br><span class="small mute">${lead} ${rest.map(b => `${esc(oName(b.uid))}${faab(x) ? ' ' + money(b.bid) : ''}`).join(' · ')}</span>` : ''; };
    const winner = x => x.bids.find(b => b.won);
    const list = (items, big, unit, line) => items.length ? `<ul class="travel">${items.map(x => `<li>${headshot(x.pid, x.pos)}
      <span class="tv"><b>${esc(x.name)}</b> <span class="mute small">${esc(x.pos)} · ${wk(x)}</span><br><span class="small">${line(x)}</span></span>
      <span class="tn"><b>${big(x)}</b><span class="mute small">${unit}</span></span></li>`).join('')}</ul>` : '<p class="mute small">None yet.</p>';
    const F = R.faabTop || [], C = R.claimWars || [];
    const cur = Math.max(...h.seasons.map(x => x.season));
    const busy = (title, list, unit, note) => !list ? '' : `<div class="card rec"><h3>${title}</h3><table class="std hist rec"><tbody>${list.map((x,i)=>
      `<tr><td>${MEDAL[list.findIndex(y => y.pts === x.pts)]}</td><td><b>${x.pts}</b></td><td>${oLink(x.uid)}<div class="small mute">${unit}</div></td><td class="mute small">${x.season}${x.season === cur ? ' (so far)' : ''}</td></tr>`).join('')}</tbody></table>${note ? `<p class="mute small">${note}</p>` : ''}</div>`;
    o += busy('Most trades in a season', R.tradeSeasons, 'trades', 'Each trade counts for every team in it. Tied seasons share a medal.')
      + busy('Most waiver and free-agent moves in a season', R.moveSeasons, 'moves', 'Every completed waiver claim or free-agent add or drop counts as one move (an add with a drop is one). Commissioner moves don\'t count.')
      + busy('Fewest waiver and free-agent moves in a season', R.fewMoveSeasons, 'moves', 'Counted the same way, finished seasons only.');
    return o + `<div class="card rec"><h3>Biggest FAAB bids</h3>${list(F, x => money(x.bid), 'FAAB',
        x => `Won by ${oLink(x.uid)}` + others(x, 'Outbid:'))}</div>
      <div class="card rec"><h3>Most claims on one player</h3>${list(C, x => x.count, 'claims',
        x => { const w = winner(x); return (w ? `Won by ${oLink(w.uid)}${faab(x) ? ' for ' + money(w.bid) : ''}` : 'Nobody got him') + others(x, 'Also claimed:'); })}</div>
      <p class="mute small">From Sleeper's waiver claims, won or lost. Claims on the same player in the same waiver run count as one bidding war. FAAB started in 2025, with a $1,000 budget a season; before that, waivers went by priority, so older claims have no bids. Ties for third are all shown.</p>`;
  }
  if (recCat === 'streaks'){
    const wk = x => `Wk ${x.week} '${String(x.season).slice(2)}`;
    const card = (title, list) => `<div class="card rec"><h3>${title}</h3>${list?.length ? `<table class="std hist rec"><tbody>${list.map(x=>
      `<tr><td><b>${x.len}</b> <span class="mute small">wins</span></td><td>${oLink(x.uid)}${x.active?' <span class="pill ok rk">still going</span>':''}</td>
      <td class="mute small" style="white-space:nowrap">${wk(x.from)} – ${wk(x.to)}</td></tr>`).join('')}</tbody></table>` : '<p class="mute small">None yet.</p>'}</div>`;
    const W = R.winStreak || {}, A = R.activeStreak || {};
    // the longest streak going now, unless it's the record itself
    const live = k => { const rec = new Set((W[k]||[]).map(x=>x.uid+'|'+x.len)), l = (A[k]||[]).filter(x=>!rec.has(x.uid+'|'+x.len));
      return l.length ? `<p class="small" style="margin:8px 0 0"><span class="mute">Longest active:</span> ${l.map(x=>`<b>${x.len}</b> · ${oLink(x.uid)} <span class="mute">since ${wk(x.from)}</span>`).join('<br>')}</p>` : ''; };
    const card2 = (title, k) => card(title, W[k]).replace(/<\/div>$/, live(k) + '</div>');
    return o + card2('Head-to-head', 'h2h') + card2('Beating the median', 'median') + card2('Head-to-head and the median', 'both')
      + '<p class="mute small">Regular season only, and a streak carries over from one season into the next. Head-to-head and the median means winning the matchup and beating the median in the same week. Median games started in 2023, so those two count from then. A tie ends a streak. If two teams share the record, both are shown. Longest active is the longest streak still going, which carries into next season.</p>';
  }
  if (recCat === 'pseason'){
    const ps = x => `${esc(x.name)}<div class="small mute">${oLink(x.uid)}${x.started < x.pts ? ` · ${pts(x.started)} started` : ''}</div>`;
    o += '<p class="mute small">The most points in a regular season by a player who was on the same team all season, counting every week, started or on the bench.</p>'
      + POS.map(p=>`<div class="card rec"><h3>${p}</h3>${(R.playerSeason?.[p]||[]).length ? `<table class="std hist rec"><tbody>${R.playerSeason[p].map((x,i)=>
        `<tr><td>${MEDAL[i]}</td><td><b>${pts(x.pts)}</b></td><td>${ps(x)}</td><td class="mute small">${x.season}</td></tr>`).join('')}</tbody></table>` : '<p class="mute small">None yet.</p>'}</div>`).join('');
    return o;
  }
  return o + '<p class="mute small">Team weeks and player records include playoff and Toilet Bowl games.</p>';
}

// Start/sit: share of lineup slots filled by a player who belonged in the best possible lineup.
function startSit(h){
  const yrs = h.seasons.map(s=>s.season);
  const best = Object.fromEntries(h.seasons.map(s=>[s.season, Math.max(...s.teams.map(t=>t.ss?.pct||0))]));
  const rows = allTime(h).map(r=>({...r, car: r.ss[1] ? r.ss[0]/r.ss[1]*100 : 0})).sort((a,b)=>b.car-a.car);
  const cell = (uid, y) => { const t = h.byYear[y].teams.find(x=>x.uid===uid); if (!t?.ss) return '<td class="mute">–</td>';
    return `<td class="${t.ss.pct===best[y]?'top':''}" title="${t.ss.correct} of ${t.ss.slots} slots">${t.ss.pct.toFixed(0)}</td>`; };
  return `<h2>Start/sit accuracy</h2><div class="scroll"><table class="std hist ss"><thead><tr><th>Owner</th><th>Career</th>${yrs.map(y=>`<th>${String(y).slice(2)}</th>`).join('')}</tr></thead><tbody>` +
    rows.map(r=>`<tr><td class="tm">${oLink(r.uid)}</td><td><b>${r.car.toFixed(1)}%</b></td>${yrs.map(y=>cell(r.uid,y)).join('')}</tr>`).join('') +
    `</tbody></table></div><p class="mute small">The share of starting spots, in regular-season weeks, filled by a player who was in that week's best possible lineup. If your 3rd-best WR sat while a worse one started, that slot is a miss. Ties count as correct. Orange is the best that year.</p>`;
}

// Head-to-head between every pair of owners, from every game in history.json (regular season, playoffs, Toilet Bowl).
// h2hTally(h, uid) -> {opp: {w, l, t, pw, pl, pt, pf, pa, games:[{season, week, me, op, po}]}}
function h2hTally(h, uid, only){
  const H = {};
  for (const g of h.games){
    if (only && !only(g)) continue;
    let op, me, them; if (g[2]===uid){ op=g[4]; me=g[3]; them=g[5]; } else if (g[4]===uid){ op=g[2]; me=g[5]; them=g[3]; } else continue;
    const x = H[op] ??= {w:0,l:0,t:0,pw:0,pl:0,pt:0,pf:0,pa:0,games:[]};
    const r = me>them ? 'w' : me<them ? 'l' : 't';
    x[r]++; if (g[6]) x['p'+r]++;
    x.pf += me; x.pa += them; x.games.push({season:g[0], week:g[1], me, op:them, po:!!g[6], wb:g[7]||null});
  }
  return H;
}
function h2hGrid(h){
  const latest = Math.max(...h.seasons.map(s=>s.season));
  const current = new Set(h.seasons.find(s=>s.season===latest).teams.map(t=>t.uid));
  const order = allTime(h).map(x=>x.uid).filter(u => h2hFormer || current.has(u));
  const labs = {}, used = new Set();
  for (const u of order){ const n = oName(u); let a = n.length <= 4 ? n : n.slice(0,3);
    if (used.has(a)) a = n[0] + (n.replace(/[^A-Z]/g,'').slice(-1) || n.slice(-1)); used.add(a); labs[u] = a; }
  const grid = only => { const T = Object.fromEntries(order.map(u => [u, h2hTally(h, u, only)]));
    const cell = (a, b) => { if (a===b) return '<td class="self"></td>'; const x = T[a][b]; if (!x) return '<td class="none">–</td>';
      const cls = x.w > x.l ? 'up' : x.w < x.l ? 'down' : 'even';
      return `<td class="${cls}">${x.w}-${x.l}${x.t?'-'+x.t:''}</td>`; };
    return `<div class="scroll h2hwrap"><table class="h2h"><thead><tr><th></th>${order.map(u=>`<th>${esc(labs[u])}</th>`).join('')}</tr></thead><tbody>${order.map(a=>
      `<tr><th><a href="#owner-${esc(a)}">${esc(oName(a))}</a></th>${order.map(b=>cell(a,b)).join('')}</tr>`).join('')}</tbody></table></div>`; };
  return `<p class="mute small">Each row is that owner's record against the owner in each column. Tap an owner for the details.</p>
    <label class="small h2hsw"><input type="checkbox" id="h2hFormer"${h2hFormer?' checked':''}> Show former owners</label>
    <h3>All games</h3><p class="mute small">Regular season, playoffs and Toilet Bowl.</p>${grid()}
    <h3 class="recsub">Playoffs</h3><p class="mute small">Games with the title on the line: quarterfinals, semifinals and the final (not the 3rd-place game, the Toilet Bowl or the grudge match). A dash means they've never met there.</p>${grid(g => g[7] && g[7] !== '3rd place')}
    <p class="mute small">Green: a winning record against that owner. Red: a losing one. Grey: even.</p>`;
}

async function vOwner(uid){
  const h = await loadHistory(), me = h.owners[uid];
  if (!me) return '<p class="empty">No owner with that ID.</p>';
  const r = allTime(h).find(x=>x.uid===uid);
  let o = `<a class="back" href="#history">‹ History</a><h2>${esc(oName(uid))}</h2>
    <p class="mute small" style="margin-top:-6px">@${esc(me.name)} · ${r.seasons} season${r.seasons>1?'s':''} · ${(r.all*100).toFixed(1)}% all-time${r.titles?` · ${r.titles}× champion`:''}</p>`;
  const finish = (s, t) => s.champion===uid ? '🏆 Champion' : s.runnerUp===uid ? 'Runner-up' : s.third===uid ? '3rd place'
    : s.status==='complete' && s.lowestSeed===uid ? '<span class="pill hot">League loser</span>' : s.toiletWinner===uid ? 'Toilet Bowl winner' : (s.status==='complete' ? '' : 'In progress');
  o += `<h2>By season</h2><div class="scroll"><table class="std hist"><thead><tr><th>Year</th><th>Seed</th><th>Record</th><th>PF</th><th>Start/sit</th></tr></thead><tbody>` +
    h.seasons.filter(s=>s.teams.some(t=>t.uid===uid)).reverse().map(s=>{ const t = s.teams.find(x=>x.uid===uid);
      return `<tr><td>${s.season}<div class="mute small">${esc(me.seasons[s.season]?.team||'')}</div>${finish(s,t)?`<div class="small"><b>${finish(s,t)}</b></div>`:''}</td><td>${ord(t.seed)}</td>
        <td>${t.w}-${t.l}${t.t?'-'+t.t:''}${s.median?`<div class="mute small">+${t.mw}-${t.ml} median</div>`:''}</td>
        <td>${Math.round(t.pf)}</td><td>${t.ss?Math.round(t.ss.pct)+'%':'–'}</td></tr>`; }).join('') + `</tbody></table></div>`;

  const H = h2hTally(h, uid);
  const wk = g => `Wk ${g.week} '${String(g.season).slice(2)}${g.wb?` <span class="pill rk">${esc(g.wb)}</span>`:g.po?' <span class="pill rk">Toilet Bowl</span>':''}`;
  const streak = gs => { const r = x => x.me>x.op ? 'W' : x.me<x.op ? 'L' : 'T'; const last = r(gs.at(-1)); let n = 0;
    for (let k = gs.length-1; k >= 0 && r(gs[k]) === last; k--) n++;
    return last === 'T' ? '' : n > 1 ? `${last === 'W' ? 'Won' : 'Lost'} the last ${n}` : `${last === 'W' ? 'Won' : 'Lost'} the last one`; };
  o += `<h2>Head to head</h2><p class="mute small">Every game against each owner: regular season, playoffs and Toilet Bowl. Best record first.</p>` +
    Object.entries(H).sort((a,b)=>(b[1].w-b[1].l)-(a[1].w-a[1].l) || b[1].w-a[1].w).map(([op,x])=>{
      const big = x.games.filter(g=>g.me>g.op).sort((a,b)=>(b.me-b.op)-(a.me-a.op))[0], bad = x.games.filter(g=>g.me<g.op).sort((a,b)=>(b.op-b.me)-(a.op-a.me))[0], last = x.games.at(-1);
      const cls = x.w > x.l ? 'up' : x.w < x.l ? 'down' : 'even';
      return `<div class="card h2hcard"><div class="h2hhead"><b>${oLink(op)}</b><span class="h2hrec ${cls}">${x.w}-${x.l}${x.t?'-'+x.t:''}</span></div>
        <div class="small mute">${pct(x.w,x.l,x.t)} · ${(() => { const P = x.games.filter(g=>g.wb && g.wb !== '3rd place'); const w = P.filter(g=>g.me>g.op).length, l = P.filter(g=>g.me<g.op).length; return P.length ? `${w}-${l} in the playoffs · ` : ''; })()}${streak(x.games)}</div>
        <div class="small">Points: <b>${Math.round(x.pf).toLocaleString()}</b> to ${Math.round(x.pa).toLocaleString()} <span class="mute">(${pts(x.pf/x.games.length)} – ${pts(x.pa/x.games.length)} a game)</span></div>
        ${big ? `<div class="small">Biggest win: ${pts(big.me)} – ${pts(big.op)} <span class="mute">${wk(big)}</span></div>` : ''}
        ${bad ? `<div class="small">Worst loss: ${pts(bad.me)} – ${pts(bad.op)} <span class="mute">${wk(bad)}</span></div>` : ''}
        <div class="small">Last meeting: ${last.me>last.op?'W':last.me<last.op?'L':'T'} ${pts(last.me)} – ${pts(last.op)} <span class="mute">${wk(last)}</span></div></div>`; }).join('');

  const mine = h.trades.filter(t=>t.sides.some(s=>s.uid===uid)).reverse();
  o += `<h2>Trades (${mine.length})</h2>` + (mine.map(t=>tradeCard(h, t, uid)).join('') || '<p class="empty">No trades yet.</p>');
  return o;
}

/* ----- trades ----- */
const got = s => [...s.players.map(p=>esc(p.name)), ...s.picks.map(k=>`${k.season} R${k.round}${k.became?.status==='player'?' ('+esc(k.became.name)+')':''}`), ...(s.faab?['$'+s.faab+' FAAB']:[])].join(', ') || 'nothing';
const gradeFor = (post, uid) => post?.grades?.find(g=>g.uid===uid)?.grade;
function tradeCard(h, t, focus){
  const post = h.blog[t.id] || {}, P = post.review || post.initial;
  return `<a class="card trade" href="#trade-${t.id}">
    <div class="mute small">${fmtDate(t.date)} · ${t.season} week ${t.week}${post.review?' · 1 year later':''}</div>
    ${P?`<h3>${esc(P.title)}</h3>`:''}
    ${t.sides.map(s=>`<div class="tside${focus===s.uid?' me':''}"><span class="${gradeCls(gradeFor(P,s.uid))}">${esc(gradeFor(P,s.uid)||'–')}</span>
      <span><b>${esc(oName(s.uid))}</b> gets ${got(s)}</span></div>`).join('')}
  </a>`;
}

let tradeWho = '';
async function vTrades(){
  const h = await loadHistory();
  const who = [...new Set(h.trades.flatMap(t=>t.sides.map(s=>s.uid)))].sort((a,b)=>oName(a).localeCompare(oName(b)));
  const list = h.trades.filter(t=>!tradeWho || t.sides.some(s=>s.uid===tradeWho)).reverse();
  let o = `<a class="back" href="#history">‹ History</a><h2>Trade archive</h2>
    <p class="mute small" style="margin-top:-6px">Every trade since ${h.trades[0].season}. Each one gets an initial reaction with grades, and a "1 year later" review once a year has passed. Grades shown are the latest.</p>
    <div class="chips" role="group" aria-label="Owner"><button data-who="" aria-pressed="${!tradeWho}">Everyone</button>${who.map(u=>`<button data-who="${esc(u)}" aria-pressed="${tradeWho===u}">${esc(oName(u))}</button>`).join('')}</div>`;
  let yr = null;
  for (const t of list){
    if (t.season !== yr){ yr = t.season; o += `<h2>${yr}</h2>`; }
    o += tradeCard(h, t, tradeWho);
  }
  return o;
}

// what a traded pick turned into, from the draft board
function pickBecame(k, uid){
  const b = k.became; if (!b) return '';
  const at = b.no ? `${b.round}.${String(b.slot).padStart(2,'0')}` : '';
  if (b.status === 'player') return `<div class="small">Became <b>${esc(b.name)}</b> <span class="ppos p-${esc(b.pos)}">${esc(b.pos)}</span>${b.rookie?' <span class="pill rk">Rookie</span>':''} at ${at}${b.by!==uid?`, drafted by ${esc(oName(b.by))} (traded again before the draft)`:''}</div>
    <div class="small mute">${pts(b.firstSeason.started)} started pts in ${k.season} · ${pts(b.startedSince)} for that team through now</div>`;
  if (b.status === 'skipped') return `<div class="small mute">Pick ${at} wasn't used: the draft board shows no player for it</div>`;
  if (b.status === 'not drafted yet') return `<div class="small mute">Not drafted yet</div>`;
  return '';
}

async function vTrade(id){
  const h = await loadHistory(), t = h.trades.find(x=>x.id===id);
  if (!t) return '<p class="empty">No trade with that ID.</p>';
  const post = h.blog[t.id] || {}, today = new Date().toISOString().slice(0,10);
  const side = s => `<div class="card"><h3>${oLink(s.uid)} gets</h3><ul class="assets">` +
    s.players.map(p=>`<li><b>${esc(p.name)}</b> <span class="mute small">${esc(p.pos)}${p.age?' · age '+Math.round(p.age):''}</span>
      <div class="small mute">Before: ${p.before.games ? p.before.ppg+' pts/game in '+p.before.games+' games' : 'had not played yet that season'}</div>
      <div class="small">After: ${pts(p.after.pts)} pts (${pts(p.after.startedPts)} started) over ${p.after.weeksOnTeam} week${p.after.weeksOnTeam===1?'':'s'} on the roster${t.reviewDue > today ? ' so far' : ''}</div></li>`).join('') +
    s.picks.map(k=>`<li><b>${k.season} round ${k.round} pick</b> <span class="mute small">originally ${esc(oName(k.from))}'s</span>${pickBecame(k, s.uid)}</li>`).join('') +
    (s.faab?`<li><b>$${s.faab}</b> waiver budget</li>`:'') + (s.players.length+s.picks.length||s.faab ? '' : '<li class="mute">Nothing on Sleeper</li>') + `</ul></div>`;
  const blogPost = (p, label) => `<article class="card post"><div class="mute small">${label} · ${fmtDate(p.written)}</div><h3>${esc(p.title)}</h3>
    <div class="grades">${p.grades.map(g=>`<span><span class="${gradeCls(g.grade)}">${esc(g.grade)}</span> ${esc(oName(g.uid))}</span>`).join('')}</div>
    ${md(p.body)}<p class="verdict">${esc(p.verdict)}</p></article>`;
  let o = `<a class="back" href="#trades">‹ All trades</a><h2>Trade · ${fmtDate(t.date)}</h2><p class="mute small" style="margin-top:-6px">${t.season} season, week ${t.week}</p>`;
  o += t.sides.map(side).join('');
  o += post.initial ? blogPost(post.initial, 'Initial reaction') : '<p class="empty">The initial reaction hasn\'t been written yet.</p>';
  o += post.review ? blogPost(post.review, '1 year later') : `<div class="card mute">The 1 year later review is due ${fmtDate(t.reviewDue)}.</div>`;
  o += `<p class="mute small">Posts are written by AI from the league's Sleeper data. "After" counts the next 52 weeks of league play, only while the player stayed on that roster.</p>`;
  return o;
}


/* ----- drafts ----- */
let draftYear = null, draftMode = 'round';
const SOURCE_NOTE = {
  'sleeper': 'Drafted on Sleeper.',
  'entered': 'Drafted off Sleeper. Picks are in the order the commish entered them on draft day.',
  'sleeper+entered': 'The first {R} on Sleeper; the rest in the order the commish entered them on draft day.',
  'sleeper+entered-by-team': 'The first {R} on Sleeper. The later rounds were entered team by team, so their pick order is unknown.',
  'entered-by-team': 'Entered team by team after the draft, so the pick order is unknown.',
  'board': "Pick order from the commish's draft board.",
  'board+named': "Pick order from the commish's draft board. Picks with no player on the board aren't shown.",
  'board+entered': "Pick numbers from the commish's draft board. Players are matched to them in the order each team's picks were entered on Sleeper.",
};
// Exact round.pick only where Sleeper recorded it; entered drafts show the overall pick number.
const pickLabel = (d, p) => !p.no ? '–' : p.exact ? `${p.round}.${String(p.slot).padStart(2,'0')}` : '#' + p.no;

function draftRow(d, p, steals){
  return `<li class="dpick"><span class="dno">${pickLabel(d, p)}</span>
    <span class="dpl"><b>${esc(p.name)}</b> <span class="ppos p-${esc(p.pos)}">${esc(p.pos||'?')}</span>${p.rookie?' <span class="pill rk">Rookie</span>':''}${steals.has(p)?' <span class="pill steal">Steal</span>':''}
      <span class="mute small">${esc(oName(p.uid))}</span></span>
    <span class="dpts">${p.started ? pts(p.started) : '<span class="mute">0</span>'}</span></li>`;
}

async function vDrafts(){
  const h = await loadHistory(), ds = (h.drafts||[]).filter(d=>d.picks.length);
  if (!ds.length) return '<a class="back" href="#history">‹ History</a><p class="empty">No drafts found.</p>';
  if (!ds.some(d=>d.season===draftYear)) draftYear = ds.at(-1).season;
  const d = ds.find(x=>x.season===draftYear), live = h.byYear[d.season]?.status !== 'complete';
  // Steals: picks after round 3 whose first-season started points rank in the draft's top 10.
  const top = [...d.picks].sort((a,b)=>b.started-a.started).slice(0,10).filter(p=>p.started>0);
  const steals = new Set(top.filter(p=>p.no ? p.no > d.teams*3 : true).filter(p=>p.no || d.source.includes('by-team')));
  let o = `<a class="back" href="#history">‹ History</a><h2>Drafts</h2>
    <div class="chips" role="group" aria-label="Year">${ds.map(x=>`<button data-dyear="${x.season}" aria-pressed="${x.season===d.season}">${x.season}</button>`).join('')}</div>
    <p class="mute small">${d.date?fmtDate(d.date)+' · ':''}${d.picks.length} picks · ${d.picks.filter(p=>p.rookie).length} rookies. ${esc((SOURCE_NOTE[d.source]||'').replace('{R}', d.sleeperRounds > 1 ? d.sleeperRounds+' rounds were' : 'round was'))}
    Points are what each pick scored in the starting lineup for the team that drafted him, that season${live?' (so far)':''}.</p>
    <div class="chips" role="group" aria-label="Group by"><button data-dmode="round" aria-pressed="${draftMode==='round'}">By round</button><button data-dmode="team" aria-pressed="${draftMode==='team'}">By team</button></div>`;
  if (draftMode === 'team'){
    const by = {}; for (const p of d.picks) (by[p.uid] ??= []).push(p);
    o += Object.entries(by).sort((a,b)=>oName(a[0]).localeCompare(oName(b[0]))).map(([uid, ps])=>{
      const tot = ps.reduce((s,p)=>s+p.started,0);
      return `<div class="card"><h3>${oLink(uid)} <span class="mute small">${ps.length} picks · ${pts(tot)} pts</span></h3><ol class="dlist">${ps.map(p=>draftRow(d,p,steals)).join('')}</ol></div>`;
    }).join('');
  } else {
    const numbered = d.picks.filter(p=>p.no), rest = d.picks.filter(p=>!p.no);
    const rounds = {}; for (const p of numbered) (rounds[p.round] ??= []).push(p);
    o += Object.entries(rounds).map(([r, ps])=>`<div class="card"><h3>Round ${r}${ps.some(p=>!p.exact) && +r > 1 ? ' <span class="mute small">(about)</span>' : ''}</h3><ol class="dlist">${ps.map(p=>draftRow(d,p,steals)).join('')}</ol></div>`).join('');
    if (rest.length){
      const by = {}; for (const p of rest) (by[p.uid] ??= []).push(p);
      o += (d.source.startsWith('board')
        ? `<h2>Not on the draft board</h2><p class="mute small" style="margin-top:-6px">Added on draft day, but the board has no pick for them. Maybe pick-ups during the draft, or picks the board has under another team.</p>`
        : `<h2>Later rounds</h2><p class="mute small" style="margin-top:-6px">Entered team by team, so the order is unknown.</p>`) +
        Object.entries(by).map(([uid, ps])=>`<div class="card"><h3>${oLink(uid)}</h3><ol class="dlist">${ps.map(p=>draftRow(d,p,steals)).join('')}</ol></div>`).join('');
    }
  }
  if (approx_note(d)) o += `<p class="mute small">Rounds marked "about" assume 10 picks a round. Teams sometimes passed or had extra picks, so they're approximate.</p>`;
  return o;
}
const approx_note = d => d.picks.some(p=>p.no && !p.exact && p.round > 1);



/* ----- next year's draft pool: expiring deals, free agents, incoming rookies ----- */
// Players on deals that end this season go into the next draft unless their team extends them (one per team).
// The "likely" tags guess each team's extension from this season's points, position and age.
let poolMode = 'pool', poolPos = '', poolMore = false;
// "By team" shows one team, picked from a dropdown: your matchup team to start with
let poolTeam = null;
const poolTeamRid = () => S.teams[poolTeam] ? +poolTeam : S.teams[muTeam] ? +muTeam : S.seeds[0]?.rid;
const POOL_POS = ['QB','RB','WR','TE','K','DEF'];
const REPL = {QB:20, RB:30, WR:40, TE:12, K:10, DEF:10};      // about how many start each week, league-wide
const POOL_TAGS = {ext:['Likely extended','ok'], toss:['Toss-up','warn'], likely:['Likely in draft',''], out:['In the draft','hot'], fa:['Free agent',''], rookie:['Rookie','']};
const ageMult = (pos, a) => !a ? 1 : pos==='RB' ? (a<=24?1.2:a<=26?1:a<=28?.8:.6) : pos==='QB' ? (a<=27?1.15:a<=33?1:a<=36?.85:.7)
  : (a<=25?1.2:a<=28?1:a<=31?.85:.7);
async function vPool(){
  const cap = await loadCap(), Y = cap.season, next = Y + 1, es = extSeason();
  const sc = S.league.scoring_settings || {};
  const stats = await (S.seasonStats ??= api('/stats/nfl/regular/'+Y).catch(()=>({})));
  // last season too: a player who missed most of this year is judged on last year instead
  const prevStats = await (S.prevStats ??= api('/stats/nfl/regular/'+(Y-1)).catch(()=>({})));
  const score = st => Object.entries(st||{}).reduce((a,[k,v])=>a+(sc[k]!=null && typeof v==='number' ? v*sc[k] : 0),0);
  const ptsOf = id => score(stats[id]);
  const gpOf = id => stats[id]?.gp || 0;
  const played = Math.max(...Object.values(stats).map(x=>x?.gp||0), 1);       // games each team has played so far
  // replacement level: the per-game scoring of about the last weekly starter at each position
  const repl = {}, rank = {};
  for (const pos of POOL_POS){
    const ids = Object.keys(stats).filter(id=>player(id)[1]===pos);
    const per = ids.filter(id=>gpOf(id)>=3).map(id=>ptsOf(id)/gpOf(id)).sort((a,b)=>b-a);
    repl[pos] = per[REPL[pos]-1] ?? 0;
    ids.map(id=>[id,ptsOf(id)]).filter(x=>x[1]>0).sort((a,b)=>b[1]-a[1]).forEach(([id],i)=>rank[id]=pos+(i+1));
  }
  const info = id => { const p = player(id), tot = ptsOf(id), gp = gpOf(id), pos = p[1];
    let per = tot/Math.max(gp,6), prev = null;
    if (gp < played/2){                                         // missed most of the year: use last season if it was better
      const pg = prevStats[id]?.gp || 0, pp = pg >= 6 ? score(prevStats[id])/pg : 0;
      if (pp > per){ per = pp; prev = {ppg:pp, gp:pg}; }
    }
    const value = Math.max(0, per - (repl[pos]||0)) * ageMult(pos, p[4]) * (pos==='K'||pos==='DEF' ? .2 : 1);
    return {pid:id, name:p[0], pos, nfl:p[2], age:p[4], tot, gp, value, rank:rank[id], prev}; };
  // when each player was last added off waivers this season: an extension after Week 6 costs a pick
  const added = {};
  for (const t of Object.values(S.tx)) for (const x of (await Promise.resolve(t).catch(()=>[])) || [])
    if (x.status==='complete' && ['waiver','free_agent'].includes(x.type)) for (const [pid, rid] of Object.entries(x.adds||{}))
      if (!added[pid+'-'+rid] || added[pid+'-'+rid] < x.leg) added[pid+'-'+rid] = x.leg;

  // expiring deals, team by team
  const teams = S.seeds.map(t=>{
    const T = cap.teams[t.rid], used = T.extUsed[es] || [];
    const rows = T.rows.filter(x=>x.y[Y]===1 && !x.y[next]).map(x=>({...info(x.pid), rid:t.rid, again:x.ext, late:(added[x.pid+'-'+t.rid]||0) > 6}));
    for (const r of rows) if (r.late) r.value *= .6;              // a late pickup costs a pick to extend, so less likely
    const can = rows.filter(r=>!used.length && !r.again).sort((a,b)=>b.value-a.value);
    for (const r of rows) r.tag = 'out';
    if (can.length){
      for (const r of can) r.tag = 'likely';
      const [a, b] = can;
      if (a.value > 0){ if (b && b.value >= a.value*.7){ a.tag = b.tag = 'toss'; } else a.tag = 'ext'; }
    }
    rows.sort((a,b)=>b.value-a.value || b.tot-a.tot);
    return {t, T, used, rows};
  });
  const rostered = new Set(S.rosters.flatMap(r=>r.players||[]));
  const fas = Object.keys(stats).filter(id=>!rostered.has(id) && POOL_POS.includes(player(id)[1]) && ptsOf(id)>0)
    .map(id=>({...info(id), tag:'fa'})).sort((a,b)=>b.value-a.value || b.tot-a.tot);
  const rookies = Object.entries(S.players).filter(([,p])=>p[5]===next && POOL_POS.includes(p[1])).map(([id])=>({...info(id), tag:'rookie'}));

  const pill = r => { const [l, c] = POOL_TAGS[r.tag]; return `<span class="pill ${c}">${l}</span>`; };
  const extra = r => [r.again?`<span class="pill">Already extended by this team</span>`:'', r.late&&(r.tag==='ext'||r.tag==='toss')?`<span class="pill">Extending costs a pick</span>`:''].join(' ');
  const line = (r, team) => `<li><b>${esc(r.name)}</b> <span class="mute small">${esc(r.pos)} · ${esc(r.nfl)}${r.age?' · '+r.age:''}</span> ${pill(r)} ${extra(r)}
    <div class="mute small">${r.tot ? `${Y}: ${pts(r.tot)} pts in ${r.gp} games${r.rank?' · '+r.rank:''}` : `No ${Y} points`}${r.prev ? ` · judged on ${Y-1}: ${r.prev.ppg.toFixed(1)} a game in ${r.prev.gp}` : ''}${team && r.rid ? ' · '+tName(r.rid)+' ('+esc(cap.teams[r.rid].tab)+')' : ''}</div></li>`;
  const byPos = r => !poolPos || r.pos===poolPos;
  const exp = teams.flatMap(x=>x.rows);
  const n = k => exp.filter(r=>r.tag===k).length;

  let o = `<a class="back" href="#cap">‹ Cap</a><h2>${next} draft pool</h2>
    <p class="mute small" style="margin:-4px 0 10px">Who's expected to be available in the ${next} draft: players whose deals end after ${Y}, free agents and the incoming rookies.
    Each team gets one extension, so some expiring players will stay put. The tags are a guess at each team's pick, based on ${Y} points per game against a typical starter at his position, and age. Players who missed most of ${Y} are judged on ${Y-1} instead.</p>
    <div class="card poolsum"><div><b>${exp.length}</b><span class="mute small">expiring deals</span></div><div><b>${n('out')+n('likely')}</b><span class="mute small">in the draft or likely</span></div>
      <div><b>${n('toss')}</b><span class="mute small">toss-ups</span></div><div><b>${n('ext')}</b><span class="mute small">likely extended</span></div></div>
    <div class="chips wrap" role="group" aria-label="View">${[['pool','Whole pool'],['team','By team'],['fa','Free agents'],['rookie','Rookies']].map(([k,l])=>`<button data-poolmode="${k}" aria-pressed="${poolMode===k}">${l}</button>`).join('')}</div>
    ${poolMode==='team' ? `<select id="poolTeam" class="recsel" aria-label="Team">${S.seeds.map(t=>`<option value="${t.rid}" ${t.rid===poolTeamRid()?'selected':''}>${esc(t.name)} (${esc(cap.teams[t.rid].tab)})</option>`).join('')}</select>` :
    `<div class="chips wrap poschips" role="group" aria-label="Position"><button data-poolpos="" aria-pressed="${!poolPos}">All</button>${POOL_POS.map(p=>`<button data-poolpos="${p}" aria-pressed="${poolPos===p}">${p}</button>`).join('')}</div>`}`;
  const cap100 = (list, team) => { const show = poolMore ? list : list.slice(0, 60);
    return `<ol class="plist">${show.map(r=>line(r, team)).join('') || '<li class="mute">No one here.</li>'}</ol>${list.length > show.length ? `<button class="btn ghost wpmore" data-poolmore="1">Show all ${list.length}</button>` : ''}`; };
  const rookieNote = `<p class="mute small">Sleeper adds the ${next} rookie class after the NFL draft in late April, so they'll show up here then.</p>`;
  if (poolMode === 'team'){
    o += teams.filter(x=>x.t.rid===poolTeamRid()).map(({t, T, used, rows})=>`<div class="card"><h3>${esc(t.name)} <span class="mute small">${esc(T.tab)} · ${es} extension ${used.length?'used on '+esc(player(used[0])[0]):'<span class="ok">available</span>'} · ${T.used[next]} committed for ${next}</span></h3>
      <ol class="plist">${rows.map(r=>line(r)).join('') || '<li class="mute">No expiring deals.</li>'}</ol></div>`).join('');
  } else if (poolMode === 'fa'){
    o += `<p class="mute small">Not on any team today. Unclaimed free agents go into the draft, but waivers stay open through the last week, so this list will change.</p>` + cap100(fas.filter(byPos), false);
  } else if (poolMode === 'rookie'){
    o += rookies.length ? cap100(rookies.filter(byPos), false) : rookieNote;
  } else {
    const all = [...exp, ...fas.filter(r=>r.value>0 || r.tot > 0)].filter(byPos).sort((a,b)=>b.value-a.value || b.tot-a.tot);
    o += `<p class="mute small">Expiring deals and free agents together, best first. ${rookies.length ? 'Rookies are on their own tab.' : `The ${next} rookies join after the NFL draft.`}</p>` + cap100(all, true);
  }
  return o + `<p class="mute small">Players about to hit the draft can't be traded in the offseason. Extending a waiver pickup added after Week 6 costs a pick (2nd–4th, by length). Over-the-cap teams may not be able to extend anyone.</p>`;
}

/* ----- game-day alerts: sign-up (the sender is tools/alerts.mjs, run by a GitHub Action) ----- */
const ownerLabel = uid => S.cfg.cap?.owners?.[uid]?.tab;
const alertTeamLabel = uid => { const t = Object.values(S.teams).find(t=>t.uid===uid); return t ? `${t.name}${ownerLabel(uid)?' ('+ownerLabel(uid)+')':''}` : 'your team'; };
const allTeamsUid = uid => (S.cfg.alerts?.allTeams || []).includes(uid);
let alertKey = null, alertMsg = '';
const b64ToBytes = s => { s = s.replace(/-/g,'+').replace(/_/g,'/'); s += '='.repeat((4 - s.length % 4) % 4);
  return Uint8Array.from(atob(s), c=>c.charCodeAt(0)); };
async function scriptCall(body){
  const r = await fetch(S.cfg.cap.appsScriptUrl, {method:'POST', headers:{'Content-Type':'text/plain'}, body:JSON.stringify(body)});
  const j = await r.json(); if (!j.ok) throw new Error(j.error || 'The sheet said no'); return j;
}

async function vAlerts(){
  alertKey ??= await fetch('data/alerts-key.json', {cache:'no-cache'}).then(r=>r.ok?r.json():null).catch(()=>null);
  const on = store.get('alerts');
  const head = `<a class="back" href="#home">‹ Home</a><h2>Game-day alerts</h2>
    <p class="mute small" style="margin:-4px 0 12px">About 90 minutes and again 45 minutes before each NFL game, this phone gets a notification if your team needs fixing. No problems, no notification. You can also hear when a new Fake News story drops.</p>`;
  const ready = S.cfg.cap?.appsScriptUrl && alertKey?.publicKey;
  if (!ready) return head + `<div class="card"><p>Alerts aren't switched on yet. The commish still has to finish setting them up.</p></div>`;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent), standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return head + `<div class="card"><p>${ios && !standalone
      ? `On iPhone, alerts only work from the app on your home screen. In Safari, tap <b>Share</b>, then <b>Add to Home Screen</b>. Open the app from there and come back to this page.`
      : `This browser can't get notifications. Try Chrome on Android, or Safari on iPhone after adding the app to your home screen.`}</p></div>`;
  if (Notification.permission === 'denied')
    return head + `<div class="card"><p>Notifications are blocked for this app. Turn them on in your phone's settings (Settings → Notifications on iPhone, or the site settings in Chrome), then come back here.</p></div>`;
  const pick = on?.team || '';
  const teams = S.seeds.slice().sort((a,b)=>(ownerLabel(a.uid)||a.name).localeCompare(ownerLabel(b.uid)||b.name));
  return head + `<form class="card alertf" id="alertForm">
      <label for="alTeam" class="small mute">Your team</label>
      <select id="alTeam" class="recsel" required><option value="" ${pick?'':'selected'} disabled>Pick your team</option>${teams.map(t=>
        `<option value="${esc(t.uid)}" ${t.uid===pick?'selected':''}>${esc(t.name)}${ownerLabel(t.uid)?' · '+esc(ownerLabel(t.uid)):''}</option>`).join('')}</select>
      <p class="mute small" id="alAll" ${allTeamsUid(pick)?'':'hidden'}>The commish and assistant get alerts for every team.</p>
      <p class="small mute" style="margin:10px 0 4px">Tell me about</p>
      <label class="chk"><input type="checkbox" id="alLineup" ${on ? (on.lineup?'checked':'') : 'checked'}><span><b>Lineup problems</b><br><span class="mute small">An empty spot, a starter on bye, or a starter who's Out, Doubtful, on IR or suspended, with the best bench player to start instead.</span></span></label>
      <label class="chk"><input type="checkbox" id="alCap" ${on ? (on.cap?'checked':'') : 'checked'}><span><b>Salary cap</b><br><span class="mute small">When the team is over the cap.</span></span></label>
      <label class="chk"><input type="checkbox" id="alNews" ${on ? (on.news?'checked':'') : 'checked'}><span><b>New Fake News stories</b><br><span class="mute small">The headline, whenever a new story drops (about every 6 hours).</span></span></label>
      <div class="alnewswho" id="alNewsWho" ${(on ? on.news : true) ? '' : 'hidden'}><label for="alNewsTag" class="small mute">Which stories</label>
        <select id="alNewsTag" class="recsel"><option value="">All stories</option>${Object.values(S.cfg.cap?.owners||{}).map(o=>o.tab).filter(Boolean).sort((a,b)=>a.localeCompare(b)).map(t=>
          `<option value="${esc(t)}" ${on?.newsTag===t?'selected':''}>Only stories about ${esc(t)}</option>`).join('')}</select></div>
      <div class="btns"><button class="btn" type="submit">${on ? 'Save changes' : 'Turn on alerts'}</button>${on ? '<button class="btn ghost" type="button" id="alOff">Turn off</button>' : ''}</div>
      ${alertMsg ? `<p class="small" role="status">${esc(alertMsg)}</p>` : ''}
    </form>
    ${on ? `<p class="mute small">Alerts are on for <b>${esc(alertTeamLabel(on.team))}</b>${allTeamsUid(on.team)?' and every other team':''}. <button class="mini" type="button" id="alTest">Show a test alert</button></p>` : ''}
    <p class="mute small">Each phone signs up on its own. ${ios ? 'If you delete the app from your home screen and add it back, turn alerts on again.' : ''}</p>`;
}

async function saveAlerts(){
  const team = $('#alTeam').value, lineup = $('#alLineup').checked, cap = $('#alCap').checked, news = $('#alNews').checked, newsTag = news ? $('#alNewsTag').value : '';
  if (!team){ alertMsg = 'Pick your team first.'; return render(); }
  if (!lineup && !cap && !news){ alertMsg = 'Pick at least one thing to hear about, or tap Turn off.'; return render(); }
  try {
    if (await Notification.requestPermission() !== 'granted'){ alertMsg = 'Notifications weren\'t allowed, so alerts are off.'; return render(); }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:b64ToBytes(alertKey.publicKey)});
    await scriptCall({action:'alertsSave', sub:sub.toJSON(), team, lineup, cap, news, newsTag});
    store.set('alerts', {team, lineup, cap, news, newsTag}); alertMsg = 'Saved. You\'re all set.';
  } catch(e){ alertMsg = 'Couldn\'t turn alerts on: ' + e.message; }
  render();
}
async function alertsOff(){
  try {
    const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
    if (sub){ await scriptCall({action:'alertsRemove', endpoint:sub.endpoint}).catch(()=>{}); await sub.unsubscribe(); }
    store.set('alerts', null); alertMsg = 'Alerts are off on this phone.';
  } catch(e){ alertMsg = 'Couldn\'t turn alerts off: ' + e.message; }
  render();
}
async function alertTest(){
  const reg = await navigator.serviceWorker.ready, on = store.get('alerts');
  reg.showNotification('Lineup alert · test', {body:`This is what an alert for ${alertTeamLabel(on?.team)} will look like.`, icon:'icons/icon-192.png', tag:'alerts-test'});
}

// the Commish page: who has signed up (no phone details are ever sent to the app)
async function alertSignups(){
  if (!S.cfg.cap?.appsScriptUrl) return '';
  try {
    const j = await fetch(S.cfg.cap.appsScriptUrl + '?alerts=summary').then(r=>r.json());
    const rows = (j.phones || []).map(p=>`<li>${esc(alertTeamLabel(p.team))}${allTeamsUid(p.team)?' <span class="pill">every team</span>':''}<br>
      <span class="mute small">${[p.lineup&&'Lineup', p.cap&&'Cap', p.news&&(p.newsTag?`Fake News about ${esc(p.newsTag)}`:'Fake News')].filter(Boolean).join(' + ') || 'Nothing'} · since ${esc(fmtDate(String(p.since).slice(0,10)))}</span></li>`).join('');
    return `<h3 style="margin:18px 0 6px">Alert sign-ups</h3><div class="card"><ul class="log">${rows || '<li class="mute">No phones yet.</li>'}</ul>
      <p class="mute small">One line per phone. To remove one, ask that owner to tap Turn off, or delete it in the Apps Script's Script properties.</p></div>`;
  } catch { return ''; }
}

// usage stats for the commish: per owner (all their phones together), then the screens people open
async function usageCard(){
  if (!S.cfg.cap?.appsScriptUrl) return '';
  const pass = store.get('pass'), off = !!store.get('noCount');
  const toggle = `<p class="small" style="margin:14px 0 0"><button class="btn ghost" id="noCount">${off ? 'Count this phone again' : "Don't count this phone"}</button></p>
    <p class="mute small" style="margin:6px 0 0">${off ? 'This phone isn\'t counted.' : 'This phone is counted.'} Do this on every phone and browser you use, so the numbers are just your league mates.</p>`;
  if (!pass) return `<h3 style="margin:18px 0 6px">App usage</h3><div class="card"><p class="mute small">Unlock editing to see who uses the app.</p>${toggle}</div>`;
  let days;
  try {
    const j = await fetch(S.cfg.cap.appsScriptUrl, {method:'POST', headers:{'Content-Type':'text/plain'}, body:JSON.stringify({action:'usageSummary', pass})}).then(r=>r.json());
    if (!j.ok) throw new Error(j.error || 'no data'); days = j.days || {};
  } catch(e){ return `<h3 style="margin:18px 0 6px">App usage</h3><div class="card"><p class="err">Couldn't load usage: ${esc(e.message)}</p>${toggle}</div>`; }
  const ymd = n => new Date(Date.now() - n*864e5).toLocaleDateString('en-CA', {timeZone:'America/New_York'});
  const d7 = ymd(6), d30 = ymd(29);
  const owners = Object.fromEntries(Object.entries(S.cfg.cap?.owners||{}).map(([u,o])=>[u,o.tab]));
  // a phone keeps the last team it reported, so its earlier, team-less days still count for that owner
  const teamOf = {}, firstSeen = {};
  for (const day of Object.keys(days).sort()) for (const [ph, p] of Object.entries(days[day])){ if (p.t) teamOf[ph] = p.t; firstSeen[ph] ??= day; }
  const rows = {}, screens = {};
  for (const [day, d] of Object.entries(days)) for (const [ph, p] of Object.entries(d)){
    if (day < d30) continue;
    const t = teamOf[ph], key = t && owners[t] ? 'o:'+t : 'p:'+ph;
    const r = rows[key] ??= {name: t && owners[t] ? owners[t] : null, ph, device:p.d, phones:new Set(), days:new Set(), v7:0, v30:0, last:'', s:{}};
    r.phones.add(ph); r.days.add(day); r.v30 += p.n; if (day >= d7) r.v7 += p.n; if ((p.l||'') > r.last) r.last = p.l; r.device = p.d || r.device;
    for (const [k, n] of Object.entries(p.s||{})){ r.s[k] = (r.s[k]||0) + n; screens[k] = (screens[k]||0) + n; }
  }
  const list = Object.values(rows).sort((a,b)=>b.days.size - a.days.size || b.v30 - a.v30);
  // daily totals for the chart: screens opened, and how many people (owners, or unknown phones) opened them
  const daily = Array.from({length:30}, (_, i) => { const day = ymd(29 - i), d = days[day] || {};
    const who = new Set(Object.keys(d).map(ph => teamOf[ph] && owners[teamOf[ph]] ? 'o:'+teamOf[ph] : 'p:'+ph));
    return {day, n:Object.values(d).reduce((a, p) => a + p.n, 0), people:who.size}; });
  USE_DAILY = daily;
  let unknown = 0;
  for (const r of list) if (!r.name) r.name = `Unknown ${r.device || 'phone'} #${++unknown}`, r.hint = `first seen ${fmtDate(firstSeen[r.ph])}`;
  const quiet = Object.values(owners).filter(n => !list.some(r=>r.name===n));
  const ago = t => { if (!t) return '–'; const m = (Date.now() - Date.parse(t))/6e4; return m < 60 ? 'just now' : m < 1440 ? Math.round(m/60)+'h ago' : Math.round(m/1440)+'d ago'; };
  const top = s => Object.entries(s).sort((a,b)=>b[1]-a[1]).slice(0,3).map(([k])=>USE_SCREENS[k]||k).join(', ');
  const sc = Object.entries(screens).sort((a,b)=>b[1]-a[1]), max = sc[0]?.[1] || 1;
  return `<h3 style="margin:18px 0 6px">App usage</h3><div class="card usage">
    ${list.length ? `${useChart(daily)}<div class="scroll"><table class="std hist usetab"><thead><tr><th>Who</th><th>Days</th><th>7d</th><th>30d</th><th>Last</th></tr></thead><tbody>
      ${list.map(r=>`<tr><td><b>${esc(r.name)}</b>${r.phones.size>1?` <span class="mute small">${r.phones.size} devices</span>`:''}<div class="mute small">${esc(r.hint ? r.hint+' · ' : '')}${esc(top(r.s))}</div></td>
        <td>${r.days.size}</td><td>${r.v7}</td><td>${r.v30}</td><td class="small">${ago(r.last)}</td></tr>`).join('')}</tbody></table></div>
      <p class="mute small">Days active and screens opened, last 30 days. 7d and 30d count screens opened.${quiet.length ? ` Not seen in 30 days: ${esc(quiet.join(', '))}.` : ''}
      "Unknown" phones haven't picked a team in Alerts or the Insider yet.</p>
      <h3 style="margin:14px 0 6px">Most-opened screens</h3>
      <ul class="usebars">${sc.map(([k,n])=>`<li><span>${esc(USE_SCREENS[k]||k)}</span><span class="ubar"><i style="width:${Math.max(3, Math.round(n/max*100))}%"></i></span><b>${n}</b></li>`).join('')}</ul>`
    : '<p class="mute">No visits counted yet.</p>'}
    ${toggle}</div>`;
}

// daily screens opened, last 30 days: one series, so bars with no legend; tap a bar for its numbers
function useChart(daily){
  const W = 340, H = 150, L = 28, R = 4, T = 10, B = 22, n = daily.length, bw = (W - L - R) / n;
  const top = Math.max(...daily.map(d => d.n), 1), step = [1,2,5,10,20,25,50,100,200,250,500,1000].find(s => top / s <= 4) || 2000;
  const ymax = Math.ceil(top / step) * step, y = v => T + (H - T - B) * (1 - v / ymax);
  const ticks = Array.from({length: ymax / step + 1}, (_, i) => i * step);
  const lab = day => { const [, m, d] = day.split('-').map(Number); return `${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][m-1]} ${d}`; };
  const bar = (d, i) => { const x = L + i * bw + 1, w = Math.max(1, bw - 2), h = H - B - y(d.n), r = Math.min(4, w / 2, h);
    // rounded top, square at the baseline
    const path = d.n ? `M${x},${H-B} v${-(h - r)} q0,${-r} ${r},${-r} h${w - 2*r} q${r},0 ${r},${r} v${h - r} z` : '';
    return `<g class="ub${i === n - 1 ? ' on' : ''}" data-i="${i}"><rect x="${L + i*bw}" y="${T}" width="${bw}" height="${H - T - B}" fill="transparent"/>${path ? `<path d="${path}"/>` : ''}</g>`; };
  const last = daily[n - 1];
  return `<div class="usechart"><div class="mute small" id="useTip" aria-live="polite">${useTip(last)}</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Screens opened per day, last 30 days">
      ${ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${L - 5}" y="${y(t) + 3.5}" text-anchor="end">${t}</text>`).join('')}
      ${daily.map(bar).join('')}
      ${[0, 14, n - 1].map(i => `<text x="${L + i*bw + bw/2}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}">${lab(daily[i].day)}</text>`).join('')}
    </svg></div>`;
}
const useTip = d => { const [, m, dd] = d.day.split('-').map(Number);
  return `<b>${new Date(2000, m - 1, dd).toLocaleDateString(undefined, {month:'short', day:'numeric'})}:</b> ${d.n} screen${d.n === 1 ? '' : 's'} opened${d.n ? ` by ${d.people} ${d.people === 1 ? 'person' : 'people'}` : ''}`; };
let USE_DAILY = null;

// when the scheduled Fake News session next runs (league.json → news.schedule, UTC), in this phone's time
function nextStoryLine(){
  const sc = S.cfg.news?.schedule; if (!sc?.everyHours) return '';
  const now = new Date(), d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, sc.minute || 0));
  while (d <= now) d.setUTCHours(d.getUTCHours() + sc.everyHours);
  const time = d.toLocaleTimeString(undefined, {hour:'numeric', minute:'2-digit'});
  const day = d.toDateString() === now.toDateString() ? '' : new Date(now.getTime() + 864e5).toDateString() === d.toDateString() ? ' tomorrow' : ' ' + d.toLocaleDateString(undefined, {weekday:'long'});
  return `<p class="nextstory">🗞️ Next scheduled story: <b>${time}${day}</b></p>`;
}
let INS_Q = [];
// the Insider's tip queue, for the commish to read, reorder and moderate (deleting needs the passcode)
async function insiderQueue(){
  if (!S.cfg.cap?.appsScriptUrl) return '';
  try {
    const [j, news] = await Promise.all([fetch(S.cfg.cap.appsScriptUrl + '?insider=queue').then(r=>r.json()), loadNews()]);
    const used = new Set([...(news.stories||[]).map(s=>s.tip?.id).filter(Boolean), ...(news.skippedTips||[])]);
    const q = (j.tips||[]).filter(t=>!used.has(t.id)), pass = store.get('pass');
    INS_Q = q.map(t=>t.id);
    return `<h3 style="margin:18px 0 6px">Insider tip queue</h3><div class="card">${nextStoryLine()}<ul class="log tipq">${q.map((t,i)=>`<li data-tid="${esc(t.id)}"><span class="mute small">#<span class="tipn">${i+1}</span> · ${esc(fmtDate(String(t.at).slice(0,10)))} · ${esc(t.from || 'Anonymous')}</span><br>${esc(t.text)}
      ${pass?`<div class="tipbtns"><button class="mini" data-tipmove="${esc(t.id)}" data-dir="-1" aria-label="Move up">↑ Up</button><button class="mini" data-tipmove="${esc(t.id)}" data-dir="1" aria-label="Move down">↓ Down</button><button class="mini" data-tipmove="${esc(t.id)}" data-dir="top">Make next</button><button class="mini" data-tipdel="${esc(t.id)}">Delete</button></div>`:''}</li>`).join('') || '<li class="mute">No tips waiting.</li>'}</ul>
      <p class="mute small">The next Fake News story uses the top tip, unless a must-write story is due first: every trade, the draft, and a recap of each NFL game day within 4 stories of it ending. ${pass?'':'Unlock editing to reorder or delete tips.'} <span id="tipSave" class="tipsave" aria-live="polite"></span></p></div>`;
  } catch { return ''; }
}

/* ----- win probability, play by play (engine in winprob.js) ----- */
const WPC = {};                       // `${week}-${mid}` → {t, r}
let wpSort = 'time', wpTimer = null, wpMore = false;
const clock = t => new Date(t).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
const dayClock = t => new Date(t).toLocaleDateString(undefined,{weekday:'short'})+' '+clock(t);
const wpPct = p => Math.round(p*100);

async function wpFor(w, a, b){
  const key = `${w}-${a.roster_id}-${b.roster_id}`, c = WPC[key];
  if (c && Date.now() - c.t < 25e3) return c.r;
  const r = await WP.build({season:+S.league.season, week:w, sides:[{pids:a.starters||[]},{pids:b.starters||[]}],
    info:player, scoring:S.league.scoring_settings||{}, actual:Object.assign({}, a.players_points, b.players_points)});
  WPC[key] = {t:Date.now(), r};
  return r;
}

function wpChart(R, A, B){
  const cw = view.clientWidth || 640, W = Math.round(Math.max(320, Math.min(720, cw - 40)));
  const H = W < 500 ? 250 : 300, L = 8, Rr = 8, T = 22, Bt = 44, iw = W-L-Rr, ih = H-T-Bt;
  const X = x => L + x/R.xmax*iw, Y = p => T + (1-p)*ih;
  // step line: the odds hold until the next point
  let d = '', prev = null;
  for (const q of R.points){ const x = X(q.x).toFixed(1), y = Y(q.p).toFixed(1);
    d += prev == null ? `M${x},${y}` : `H${x}V${y}`; prev = y; }
  const grid = [0,0.25,0.75,1].map(p=>`<line class="g" x1="${L}" x2="${W-Rr}" y1="${Y(p)}" y2="${Y(p)}"/>`).join('');
  const days = R.windows.map(w=>`<line class="g" x1="${X(w.x0)}" x2="${X(w.x0)}" y1="${T}" y2="${T+ih}"/>
    <text class="ax" x="${X(w.x0)+3}" y="${T+ih+16}">${esc(dayClock(w.t0))}</text>`).join('');
  const big = R.swings.filter(s=>!s.adjust).sort((a,b)=>Math.abs(b.after-b.before)-Math.abs(a.after-a.before)).slice(0,3)
    .filter(s=>Math.abs(s.after-s.before) >= .05)
    .map(s=>`<circle class="dot ${s.after >= .5 ? 'up' : 'dn'}" r="4.5" cx="${X(s.x)}" cy="${Y(s.after)}"/>`).join('');
  const data = JSON.stringify(R.points.map(q=>[+X(q.x).toFixed(1), +q.p.toFixed(4), q.t, q.s.map(v=>+v.toFixed(2))]));
  const mv = R.swings.filter(s=>Math.abs(s.after-s.before) >= .005).map(s=>[s.t, s.line, Math.round((s.after-s.before)*100), s.game]);
  const sw = JSON.stringify(mv);
  return `<svg class="wp" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(A)} win probability over the matchup, now ${wpPct(R.now)}%" data-pts='${esc(data)}' data-sw='${esc(sw)}' data-a="${esc(A)}" data-b="${esc(B)}" data-t="${T}" data-ih="${ih}">
    ${grid}${days}
    <line class="mid" x1="${L}" x2="${W-Rr}" y1="${Y(.5)}" y2="${Y(.5)}"/>
    <defs><clipPath id="wpTop"><rect x="0" y="0" width="${W}" height="${Y(.5)}"/></clipPath>
      <clipPath id="wpBot"><rect x="0" y="${Y(.5)}" width="${W}" height="${H}"/></clipPath></defs>
    <circle class="key up" cx="${L+5}" cy="${T-11}" r="5"/><text class="lab" x="${L+15}" y="${T-7}">${esc(A)} 100%</text>
    <text class="ax" x="${W-Rr}" y="${Y(.5)-5}" text-anchor="end">50%</text>
    <path class="ln up" clip-path="url(#wpTop)" d="${d}"/><path class="ln dn" clip-path="url(#wpBot)" d="${d}"/>${big}
    <circle class="key dn" cx="${L+5}" cy="${H-9}" r="5"/><text class="lab" x="${L+15}" y="${H-5}">${esc(B)} 100%</text>
    <g class="hov" style="display:none"><line class="cx" y1="${T}" y2="${T+ih}"/><circle class="hd" r="5"/></g>
    <rect class="hit" x="${L}" y="0" width="${iw}" height="${H}"/>
  </svg><div class="wpread" aria-live="polite">${wpRead(R.points.at(-1), mv.at(-1), A, B)}</div>`;
}

function wpPlays(R, A, B){
  const moved = s => Math.abs(s.after-s.before) >= .005;
  let sw = wpSort === 'big' ? R.swings.filter(moved).sort((a,b)=>Math.abs(b.after-b.before)-Math.abs(a.after-a.before)).slice(0,20)
    : R.swings.filter(moved).reverse();
  const extra = wpSort === 'time' && !wpMore ? Math.max(0, sw.length - 15) : 0;
  if (extra) sw = sw.slice(0, 15);
  const row = s => { const dp = Math.round((s.after - s.before)*100);
    return `<li data-x="${s.t}"><span class="sw ${dp===0?'z':dp>0?'up':'dn'}">${dp===0?'±0':(dp>0?'▲':'▼')+' '+Math.abs(dp)}%</span>
      <span class="pl"><span>${esc(s.line)}</span><span class="mute small">${esc(clock(s.t))} · ${esc(s.game)}</span></span></li>`; };
  return `<div class="card wpplays"><div class="chips" role="group" aria-label="Order">
      <button data-wpsort="time" aria-pressed="${wpSort==='time'}">Latest</button>
      <button data-wpsort="big" aria-pressed="${wpSort==='big'}">Big swings</button></div>
    <p class="mute small">Plays that moved the odds by 1% or more.<br><i class="sq up"></i>▲ good for ${A} · <i class="sq dn"></i>▼ good for ${B}</p>
    <ol class="wpl">${sw.map(row).join('') || '<li class="mute">No plays have moved the odds yet.</li>'}</ol>
    ${extra ? `<button class="mini wpmore" data-wpmore="1">Show ${extra} earlier plays</button>` : ''}</div>`;
}

function wpHover(svg, clientX){
  const P = JSON.parse(svg.dataset.pts), box = svg.getBoundingClientRect(), vb = svg.viewBox.baseVal;
  const x = (clientX - box.left) / box.width * vb.width;
  let k = 0; for (let i = 0; i < P.length; i++) if (P[i][0] <= x) k = i;
  const q = P[k], T = +svg.dataset.t, ih = +svg.dataset.ih, y = T + (1-q[1])*ih;
  const g = svg.querySelector('.hov'); g.style.display = '';
  g.querySelector('.cx').setAttribute('x1', q[0]); g.querySelector('.cx').setAttribute('x2', q[0]);
  g.querySelector('.hd').setAttribute('cx', q[0]); g.querySelector('.hd').setAttribute('cy', y);
  g.querySelector('.hd').setAttribute('class', 'hd ' + (q[1] >= .5 ? 'up' : 'dn'));
  const S2 = JSON.parse(svg.dataset.sw), last = S2.filter(x=>x[0] <= q[2]).at(-1);
  svg.nextElementSibling.innerHTML = wpRead(q, last, svg.dataset.a, svg.dataset.b);
}
// the box under the plot: when, the odds and score then, and the play that last moved them
function wpRead(q, sw, A, B){
  const t = q.t ?? q[2], p = q.p ?? q[1], sc = q.s ?? q[3];
  const play = sw ? `<span class="sw ${sw[2]===0?'z':sw[2]>0?'up':'dn'}">${sw[2]===0?'±0':(sw[2]>0?'▲':'▼')+' '+Math.abs(sw[2])}%</span>
    <span class="pl"><span>${esc(sw[1])}</span><span class="mute small">${esc(clock(sw[0]))} · ${esc(sw[3])}</span></span>` : '<span class="mute">No plays yet.</span>';
  return `<div class="mute small"><b>${esc(dayClock(t))}</b> · ${esc(A)} ${wpPct(p)}% (${pts(sc[0])}) · ${esc(B)} ${wpPct(1-p)}% (${pts(sc[1])})</div><div class="rp">${play}</div>`;
}

/* ----- Locker Room (#chat): a league-wide message board, Yik Yak style. Posts and replies live in the Apps Script's
   "Chat" tab (chatPost, chatVote, chatDelete; read with ?chat=feed&me=<phone id>). No sign-in: a post carries the username this
   phone chose (kept on this phone, change it any time) or none. The phone id (the same random one usage stats use) lets a phone
   vote once per post and delete its own posts; the script only keeps a scrambled version of it. -5 votes and a post disappears. ----- */
const CHAT_MAX = 280;
let CHAT = {posts:null, err:'', sort: store.get('chatSort') || 'hot', open:new Set(), busy:false}, chatTimer = null;
function phoneId(){
  let phone = store.get('phoneId');
  if (!phone){ phone = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => (b % 36).toString(36)).join('') + Date.now().toString(36).slice(-4); store.set('phoneId', phone); }
  return phone;
}
const chatName = () => store.get('chatAnon') === false ? (store.get('chatName') || '').trim() : '';
const chatAgo = iso => { const m = Math.max(0, (Date.now() - Date.parse(iso)) / 6e4);
  return m < 1 ? 'now' : m < 60 ? Math.floor(m) + 'm' : m < 1440 ? Math.floor(m / 60) + 'h' : Math.floor(m / 1440) + 'd'; };
async function chatCall(body){
  const r = await fetch(S.cfg.cap.appsScriptUrl, {method:'POST', headers:{'Content-Type':'text/plain'}, body:JSON.stringify({...body, phone:phoneId()})}).then(r=>r.json());
  if (!r.ok) throw new Error(r.error || 'Something went wrong');
  return r;
}
async function chatLoad(){
  try {
    const j = await fetch(S.cfg.cap.appsScriptUrl + '?chat=feed&me=' + encodeURIComponent(phoneId())).then(r=>r.json());
    if (!j.ok) throw new Error(j.error || 'no feed');
    CHAT.posts = j.posts || []; CHAT.err = '';
  } catch(e) { if (!CHAT.posts) CHAT.err = "Couldn't load the Locker Room. Pull down or tap ↻ to try again."; }
}
const chatBy = p => (p.name ? `<b>${esc(p.name)}</b>` : '<span class="anon">Anonymous</span>') + (p.mine ? ' <span class="pill">You</span>' : '');
const chatText = t => esc(t).replace(/\n/g, '<br>');
function chatVotes(p){
  return `<div class="vote" role="group" aria-label="Votes">
    <button data-chatvote="${esc(p.id)}" data-v="1" aria-pressed="${p.my===1}" aria-label="Upvote">▲</button>
    <b aria-label="Score ${p.score}">${p.score}</b>
    <button data-chatvote="${esc(p.id)}" data-v="-1" aria-pressed="${p.my===-1}" aria-label="Downvote">▼</button></div>`;
}
function chatDel(p){ return p.mine || isCommish() ? `<button class="linkish" data-chatdel="${esc(p.id)}">Delete</button>` : ''; }
function drawChat(){
  const el = $('#chatFeed'); if (!el) return;
  if (CHAT.err){ el.innerHTML = `<p class="err">${esc(CHAT.err)}</p>`; return; }
  if (!CHAT.posts){ el.innerHTML = '<p class="empty">Loading the Locker Room…</p>'; return; }
  const top = CHAT.posts.filter(p=>!p.parent), kids = {};
  for (const p of CHAT.posts) if (p.parent) (kids[p.parent] ||= []).push(p);
  const hot = p => (p.score + 1 + (kids[p.id]||[]).length * 0.5) / Math.pow((Date.now() - Date.parse(p.at)) / 36e5 + 2, 1.5);
  top.sort(CHAT.sort === 'new' ? (a,b)=>a.at < b.at ? 1 : -1 : (a,b)=>hot(b) - hot(a) || (a.at < b.at ? 1 : -1));
  el.innerHTML = top.map(p=>{
    const rs = (kids[p.id]||[]).sort((a,b)=>a.at < b.at ? -1 : 1), open = CHAT.open.has(p.id);
    return `<article class="card yak" data-post="${esc(p.id)}">
      <div class="yakmain"><div class="yakby">${chatBy(p)} <span class="mute small">· ${chatAgo(p.at)}</span></div>
        <p class="yaktext">${chatText(p.text)}</p>
        <div class="yakfoot"><button class="linkish" data-chatopen="${esc(p.id)}" aria-expanded="${open}">💬 ${rs.length ? rs.length + (rs.length === 1 ? ' reply' : ' replies') : 'Reply'}</button>${chatDel(p)}</div></div>
      ${chatVotes(p)}
      ${open ? `<div class="yakthread">${rs.map(r=>`<div class="yak reply"><div class="yakmain"><div class="yakby">${chatBy(r)} <span class="mute small">· ${chatAgo(r.at)}</span></div>
          <p class="yaktext">${chatText(r.text)}</p>${chatDel(r) ? `<div class="yakfoot">${chatDel(r)}</div>` : ''}</div>${chatVotes(r)}</div>`).join('')}
        <form class="yakreply" data-chatreply="${esc(p.id)}"><textarea rows="1" maxlength="${CHAT_MAX}" placeholder="Reply${chatName() ? ' as ' + esc(chatName()) : ' anonymously'}…" aria-label="Reply"></textarea><button class="btn">Reply</button></form></div>` : ''}
    </article>`; }).join('') || '<p class="empty">Nothing yet. Start something.</p>';
}
function chatAsLine(){
  const anon = store.get('chatAnon') !== false, nm = (store.get('chatName') || '').trim();
  return `<div class="chips" role="group" aria-label="Post as"><button data-chatmode="anon" aria-pressed="${anon}">Anonymous</button><button data-chatmode="name" aria-pressed="${!anon}">${nm && !anon ? esc(nm) : 'Username'}</button></div>
    ${anon ? '' : `<input id="chatName" class="chatname" maxlength="20" autocomplete="nickname" placeholder="Pick a username" value="${esc(nm)}" aria-label="Username">`}`;
}
async function vChat(){
  const back = '<a class="back" href="#home">‹ Home</a>';
  if (!S.cfg.cap?.appsScriptUrl) return back + `<h2>Locker Room</h2><p class="mute">The Locker Room isn't connected yet: the commish still has to finish setting up the app's Google Apps Script.</p>`;
  clearInterval(chatTimer);
  chatTimer = setInterval(async ()=>{
    if (location.hash !== '#chat'){ clearInterval(chatTimer); return; }
    if (document.hidden || CHAT.busy) return;
    const typing = [...document.querySelectorAll('#chatFeed textarea')].some(t=>t.value || t === document.activeElement);
    await chatLoad(); if (!typing) drawChat();
  }, 30e3);
  chatLoad().then(drawChat);
  setTimeout(drawChat);
  return back + `<h2>Locker Room</h2>
    <div class="card chatbox"><div id="chatAs">${chatAsLine()}</div>
      <form id="chatForm"><textarea id="chatText" rows="3" maxlength="${CHAT_MAX}" placeholder="Say something to the whole league…" aria-label="New post"></textarea>
        <div class="chatsend"><span class="mute small" id="chatCount">0/${CHAT_MAX}</span><span class="err small" id="chatMsg" role="status"></span><button class="btn" id="chatPost">Post</button></div></form></div>
    <div class="chips" role="group" aria-label="Sort">${[['hot','Hot'],['new','New']].map(([k,l])=>`<button data-chatsort="${k}" aria-pressed="${CHAT.sort===k}">${l}</button>`).join('')}</div>
    <div id="chatFeed" aria-live="polite"></div>
    <p class="mute small">Everyone in the league sees every post. "Anonymous" means no name is sent at all; your username stays on this phone and you can change it any time. Your phone gets a scrambled id so it can vote once per post and delete its own posts. Posts voted down to −5 disappear, and the commish can delete any post. Keep it to fantasy football and league trash talk: nothing about anyone's real job, family or love life. Posts older than 30 days drop off.</p>`;
}
async function chatSend(text, parent, btn, msg){
  text = text.trim(); if (!text || CHAT.busy) return false;
  CHAT.busy = true; if (btn) btn.disabled = true; if (msg) msg.textContent = '';
  try {
    const r = await chatCall({action:'chatPost', text, name:chatName(), parent:parent || ''});
    CHAT.posts = r.posts; if (parent) CHAT.open.add(parent);
    return true;
  } catch(e) { if (msg) msg.textContent = e.message; else alert(e.message); return false; }
  finally { CHAT.busy = false; if (btn) btn.disabled = false; }
}
async function chatVote(id, v){
  const p = CHAT.posts?.find(x=>x.id === id); if (!p) return;
  const want = p.my === v ? 0 : v, was = {score:p.score, my:p.my};
  p.score += want - p.my; p.my = want; drawChat();
  try { const r = await chatCall({action:'chatVote', id, v:want}); p.score = r.score; p.my = r.my; }
  catch(e) { Object.assign(p, was); alert(e.message); }
  if (p.score <= -5) CHAT.posts = CHAT.posts.filter(x=>x.id !== id && x.parent !== id);
  drawChat();
}
async function chatDelete(id){
  const p = CHAT.posts?.find(x=>x.id === id); if (!p) return;
  if (!confirm(p.mine ? 'Delete your post?' : 'Delete this post for everyone?')) return;
  try { await chatCall({action:'chatDelete', id, pass: p.mine ? undefined : store.get('pass')});
    CHAT.posts = CHAT.posts.filter(x=>x.id !== id && x.parent !== id); drawChat(); }
  catch(e) { alert(e.message); }
}

/* ---------- router ---------- */
const routes = { alerts:vAlerts, home:vHome, matchups:vMatchups, standings:vStandings, cap:vCap, moves:vMoves, rules:vRules, commish:vCommish, history:vHistory, insider:vInsider, chat:vChat, trades:vTrades, drafts:vDrafts, caphistory:vCapHistory, pool:vPool, news:vNews };
// Pages that sit under a tab: team-<rid> under Cap, owner-<uid> and trade-<id> under History.
const sub = h => h.startsWith('team-') ? ['cap', ()=>vTeam(h.slice(5))] : h.startsWith('owner-') ? ['history', ()=>vOwner(h.slice(6))]
  : h.startsWith('story-') ? ['home', ()=>vStory(h.slice(6))] : h.startsWith('power-') ? ['standings', ()=>vPower(h.slice(6))] : h.startsWith('season-') ? ['history', ()=>vSeason(h.slice(7))]
  : h.startsWith('trade-') ? ['history', ()=>vTrade(h.slice(6))] : h.startsWith('wp-') ? ['matchups', ()=>{ location.replace('#matchups'); return vMatchups(); }]
  : h.startsWith('mu-') ? ['matchups', ()=>{ muTeam = +h.slice(3); store.set('muTeam', muTeam); S.week = Math.max(1, Math.min(lastWeek(), S.state?.display_week || S.week));
      location.replace('#matchups'); return vMatchups(); }] : null;
/* ----- usage stats: which screens each phone opens, for the commish (see apps-script.gs) ----- */
// A random phone id, the team this phone picked (alerts or the Insider), the device type and the screen name. Nothing else.
// "Don't count this phone" on the Commish page turns it off (store 'noCount').
const USE_SCREENS = {home:'Home', matchups:'Matchups', standings:'Standings', power:'Power rankings', cap:'Cap', team:'Team cap pages',
  commish:'Commish', caphistory:'Cap history', pool:'Draft pool', history:'History', owner:'Owner pages', season:'Season pages',
  trades:'Trade blog', trade:'Trade pages', drafts:'Drafts', news:'Fake News archive', story:'Fake News stories', insider:'Insider', chat:'Locker Room',
  alerts:'Alerts', moves:'Moves', rules:'Rules'};
const myTeam = () => { const a = store.get('alerts')?.team, i = store.get('insiderFrom'); return a || (i && i !== 'anon' ? i : ''); };
function deviceKind(){
  const u = navigator.userAgent, app = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const d = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1) ? 'iPad' : /Android/.test(u) ? 'Android'
    : /Mac/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows' : 'Other';
  return d + (app ? ' app' : ' browser');
}
let lastHit = {screen:'', t:0};
function countView(screen){
  const url = S.cfg?.cap?.appsScriptUrl;
  if (!url || store.get('noCount') || !USE_SCREENS[screen]) return;
  if (screen === lastHit.screen && Date.now() - lastHit.t < 60e3) return;     // a refresh or a quick back-and-forth counts once
  lastHit = {screen, t:Date.now()};
  const phone = phoneId();
  fetch(url, {method:'POST', keepalive:true, headers:{'Content-Type':'text/plain'},
    body:JSON.stringify({action:'usageHit', phone, screen, team:myTeam(), device:deviceKind()})}).catch(()=>{});
}

async function render(){
  const h = location.hash.slice(1) || 'home', sp = sub(h);
  const tab = sp ? sp[0] : (routes[h] ? h : 'home');
  countView(sp ? h.split('-')[0] : tab);
  document.querySelectorAll('#tabs a').forEach(a=>a.toggleAttribute('aria-current', a.dataset.t===({alerts:'home',moves:'home',news:'home',insider:'home',chat:'home',commish:'cap',caphistory:'cap',pool:'cap',trades:'history',drafts:'history'}[tab]||tab)));
  if (tab === 'rules'){ view.innerHTML = vRules(); drawRules(); return; }
  if (!S.league){ view.innerHTML = vSetup(S.err); return; }
  if (tab === 'cap' || tab === 'commish') view.innerHTML = '<p class="empty">Working out the cap…</p>';
  if (tab === 'history' && !HIST) view.innerHTML = '<p class="empty">Loading league history…</p>';
  if (tab !== 'matchups') clearTimeout(wpTimer);
  try {
    const html = sp ? await sp[1]() : await routes[tab]();
    if ((location.hash.slice(1) || 'home') === h){ view.innerHTML = html; tipFix(view.querySelector('.tipq')); }
    if (h === 'news') drawNews();
    if (h === 'history' && histTab === 'nicks') drawNicks();
  } catch(e) {
    view.innerHTML = `<p class="err">Couldn't load this: ${esc(e.message)}. Tap ↻ to try again.</p>`;
  }
}

// Tip queue: move the card on screen right away (a short slide), then save the new order in the background.
function tipFix(ul){ if (!ul) return; const lis = [...ul.querySelectorAll('li[data-tid]')];
  if (!lis.length && !ul.querySelector('li')) ul.innerHTML = '<li class="mute">No tips waiting.</li>';
  lis.forEach((li, i)=>{ const n = li.querySelector('.tipn'); if (n) n.textContent = i + 1;
    li.querySelectorAll('[data-tipmove]').forEach(x=>{ const d = x.dataset.dir;
      x.disabled = d === '-1' ? i === 0 : d === '1' ? i === lis.length - 1 : false;
      if (d === 'top') x.hidden = i === 0; }); }); }
let tipSaveT = null, tipSaved = null, tipBusy = false;
function tipMove(id, dir){
  const ul = view.querySelector('.tipq'), i = INS_Q.indexOf(id); if (!ul || i < 0) return;
  if (!tipSaved) tipSaved = INS_Q.slice();
  const ids = INS_Q.slice(); ids.splice(i, 1);
  ids.splice(dir === 'top' ? 0 : Math.max(0, Math.min(ids.length, i + +dir)), 0, id);
  if (ids.join() === INS_Q.join()) return;
  const lis = [...ul.querySelectorAll('li[data-tid]')], before = new Map(lis.map(li=>[li, li.getBoundingClientRect().top]));
  INS_Q = ids;
  ids.forEach(t=>{ const li = lis.find(x=>x.dataset.tid === t); if (li) ul.appendChild(li); });
  tipFix(ul);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  lis.forEach(li=>{ const dy = before.get(li) - li.getBoundingClientRect().top; if (!dy || calm) return;
    li.animate([{transform:`translateY(${dy}px)`}, {transform:'none'}], {duration:220, easing:'ease-out'}); });
  const moved = lis.find(x=>x.dataset.tid === id);
  if (moved){ moved.classList.remove('flash'); void moved.offsetWidth; moved.classList.add('flash');
    if (dir === 'top') moved.scrollIntoView({block:'nearest', behavior: calm ? 'auto' : 'smooth'}); }
  tipStatus('Saving…'); clearTimeout(tipSaveT); tipSaveT = setTimeout(tipSave, 700);
}
function tipStatus(t){ const el = $('#tipSave'); if (el) el.textContent = t; }
async function tipSave(){
  if (tipBusy){ tipSaveT = setTimeout(tipSave, 300); return; }
  tipBusy = true; const ids = INS_Q.slice();
  try {
    const r = await fetch(S.cfg.cap.appsScriptUrl, {method:'POST', headers:{'Content-Type':'text/plain'}, body:JSON.stringify({action:'insiderOrder', ids, pass:store.get('pass')})}).then(r=>r.json());
    if (!r.ok) throw new Error(r.error === 'Unknown action' ? 'The Apps Script needs the latest code to reorder tips (paste it in and redeploy).' : r.error);
    if (ids.join() === INS_Q.join()){ tipSaved = null; tipStatus('Saved ✓'); setTimeout(()=>{ if ($('#tipSave')?.textContent === 'Saved ✓') tipStatus(''); }, 2000); }
  } catch(err){
    clearTimeout(tipSaveT); tipStatus('');
    alert("Couldn't save the new order: " + err.message);
    const back = tipSaved; tipSaved = null; if (back){ INS_Q = back; const ul = view.querySelector('.tipq');
      if (ul){ back.forEach(t=>{ const li = ul.querySelector(`li[data-tid="${CSS.escape(t)}"]`); if (li) ul.appendChild(li); }); tipFix(ul); } }
  } finally { tipBusy = false; }
}

const useShow = e => { const g = e.target.closest?.('.usechart .ub'); if (!g || !USE_DAILY) return;
  view.querySelectorAll('.usechart .ub.on').forEach(x=>x.classList.remove('on')); g.classList.add('on');
  const t = $('#useTip'); if (t) t.innerHTML = useTip(USE_DAILY[+g.dataset.i]); };
view.addEventListener('pointerover', useShow); view.addEventListener('pointerdown', useShow);
view.addEventListener('click', e=>{
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.chatvote){ chatVote(b.dataset.chatvote, +b.dataset.v); return; }
  if (b.dataset.chatdel){ chatDelete(b.dataset.chatdel); return; }
  if (b.dataset.chatopen){ const id = b.dataset.chatopen; CHAT.open.has(id) ? CHAT.open.delete(id) : CHAT.open.add(id); drawChat();
    if (CHAT.open.has(id)) view.querySelector(`form[data-chatreply="${id}"] textarea`)?.focus(); return; }
  if (b.dataset.chatsort){ CHAT.sort = b.dataset.chatsort; store.set('chatSort', CHAT.sort);
    view.querySelectorAll('[data-chatsort]').forEach(x=>x.setAttribute('aria-pressed', x === b)); drawChat(); return; }
  if (b.dataset.chatmode){ store.set('chatAnon', b.dataset.chatmode === 'anon'); $('#chatAs').innerHTML = chatAsLine();
    if (b.dataset.chatmode === 'name') $('#chatName')?.focus(); drawChat(); return; }
  if (b.id==='insAnyway'){ sendTip(true); return; }
  if (b.id==='insAsIs'){ sendTip(false, true); return; }
  if (b.id==='noCount'){ store.set('noCount', !store.get('noCount')); render(); return; }
  if (b.id==='prev' || b.id==='next'){
    S.week = Math.max(1, Math.min(lastWeek(), S.week + (b.id==='next'?1:-1))); render();
  }
  if (b.dataset.edit){ openEditor({pid:b.dataset.edit, rid:b.dataset.rid}); return; }
  if (b.dataset.new){ openEditor({type:b.dataset.new, rid:b.dataset.rid}); return; }
  if (b.dataset.tipmove){ tipMove(b.dataset.tipmove, b.dataset.dir); return; }
  if (b.dataset.tipdel){ if (!confirm('Delete this tip?')) return; b.disabled = true;
    const li = b.closest('li');
    fetch(S.cfg.cap.appsScriptUrl, {method:'POST', headers:{'Content-Type':'text/plain'}, body:JSON.stringify({action:'insiderDelete', id:b.dataset.tipdel, pass:store.get('pass')})})
      .then(r=>r.json()).then(r=>{ if (!r.ok) throw new Error(r.error);
        INS_Q = INS_Q.filter(x=>x !== b.dataset.tipdel);
        li.classList.add('gone'); setTimeout(()=>{ const ul = li.parentNode; li.remove(); tipFix(ul); }, 250); })
      .catch(err=>{ alert(err.message); b.disabled = false; }); return; }
  if (b.dataset.del){ if (!confirm('Delete this edit?')) return; b.disabled = true;
    Cap.writeLedger(S.cfg.cap, store.get('pass'), {action:'delete', id:b.dataset.del}).then(()=>{ S.cap = null; render(); })
      .catch(err=>{ b.disabled = false; alert(err.message); }); return; }
  if (b.dataset.share){ shareStory(b); return; }
  if (b.id==='alOff'){ alertsOff(); return; }
  if (b.id==='alTest'){ alertTest(); return; }
  if (b.id==='lock'){ store.set('pass', null); try{localStorage.removeItem('pass')}catch{} render(); return; }
  if (b.dataset.who !== undefined){ tradeWho = b.dataset.who; render(); return; }
  if (b.dataset.dyear){ draftYear = +b.dataset.dyear; render(); return; }
  if (b.dataset.dmode){ draftMode = b.dataset.dmode; render(); return; }
  if (b.dataset.htab){ histTab = b.dataset.htab; render(); return; }
  if (b.dataset.stdtab){ stdTab = b.dataset.stdtab; render(); return; }
  if (b.dataset.capyear){ capYear = +b.dataset.capyear; render(); return; }
  if (b.dataset.wpsort){ wpSort = b.dataset.wpsort; wpMore = false; render(); return; }
  if (b.dataset.wpmore){ wpMore = true; render(); return; }
  if (b.dataset.newstag){ newsQ = b.dataset.newstag; newsMonth = ''; location.hash = '#news'; return; }
  if (b.dataset.poolmode){ poolMode = b.dataset.poolmode; poolMore = false; render(); return; }
  if (b.dataset.poolpos !== undefined){ poolPos = b.dataset.poolpos; poolMore = false; render(); return; }
  if (b.dataset.poolmore){ poolMore = true; render(); return; }
  if (b.dataset.cat){ ruleCat = b.dataset.cat; view.querySelectorAll('[data-cat]').forEach(x=>x.setAttribute('aria-pressed', x===b)); drawRules(); }
});
view.addEventListener('pointermove', e=>{ const s = e.target.closest('svg.wp'); if (s) wpHover(s, e.clientX); });
view.addEventListener('pointerdown', e=>{ const s = e.target.closest('svg.wp'); if (s) wpHover(s, e.clientX); });
view.addEventListener('click', e=>{ const li = e.target.closest('.wpl li[data-x]'), s = view.querySelector('svg.wp'); if (!li || !s) return;
  const P = JSON.parse(s.dataset.pts), t = +li.dataset.x, q = P.filter(p=>p[2] <= t).at(-1) || P[0];
  const box = s.getBoundingClientRect(); wpHover(s, box.left + q[0]/s.viewBox.baseVal.width*box.width + 0.01);
  s.scrollIntoView({block:'nearest', behavior:'smooth'}); });
view.addEventListener('input', e=>{
  if (e.target.id==='chatText'){ const c = $('#chatCount'); if (c) c.textContent = e.target.value.length + '/' + CHAT_MAX; }
  if (e.target.id==='chatName'){ store.set('chatName', e.target.value.slice(0, 20)); const bn = view.querySelector('[data-chatmode="name"]'); if (bn) bn.textContent = e.target.value.trim() || 'Username'; }
  if (e.target.id==='q'){ ruleQ = e.target.value; drawRules(); } if (e.target.id==='newsQ'){ newsQ = e.target.value; drawNews(); } if (e.target.id==='nickQ'){ nickQ = e.target.value; drawNicks(); } });
view.addEventListener('change', e=>{ if (e.target.id==='recCat'){ recCat = e.target.value; render(); }
  if (e.target.id==='h2hFormer'){ h2hFormer = e.target.checked; render(); }
  if (e.target.id==='alTeam'){ $('#alAll').hidden = !allTeamsUid(e.target.value); }
  if (e.target.id==='alNews'){ $('#alNewsWho').hidden = !e.target.checked; }
  if (e.target.id==='newsMonth'){ newsMonth = e.target.value; drawNews(); }
  if (e.target.id==='nickOwner'){ nickOwner = e.target.value; drawNicks(); }
  if (e.target.id==='nickTeam'){ nickTeam = e.target.value; drawNicks(); }
  if (e.target.id==='seasonTeam'){ seasonTeam[e.target.dataset.year] = e.target.value; render(); }
  if (e.target.id==='poolTeam'){ poolTeam = +e.target.value; render(); }
  if (e.target.id==='muPick'){ wpMore = false; muTeam = +e.target.value; store.set('muTeam', muTeam); render(); }
  if (e.target.id==='capPhase'){ capPhase = e.target.value; render(); } });
view.addEventListener('submit', async e=>{
  if (e.target.id==='alertForm'){ e.preventDefault(); saveAlerts(); return; }
  if (e.target.id==='insForm'){ e.preventDefault(); sendTip(); return; }
  if (e.target.id==='chatForm'){ e.preventDefault(); const t = $('#chatText');
    if (await chatSend(t.value, '', $('#chatPost'), $('#chatMsg'))){ t.value = ''; $('#chatCount').textContent = '0/' + CHAT_MAX; CHAT.sort === 'new' || (CHAT.sort = 'new', store.set('chatSort', 'new'),
      view.querySelectorAll('[data-chatsort]').forEach(x=>x.setAttribute('aria-pressed', x.dataset.chatsort === 'new'))); drawChat(); }
    return; }
  if (e.target.dataset.chatreply){ e.preventDefault(); const t = e.target.querySelector('textarea');
    if (await chatSend(t.value, e.target.dataset.chatreply, e.target.querySelector('button'))) drawChat();
    return; }
  if (e.target.id==='passForm'){
    e.preventDefault(); const pw = $('#pass').value; if (!pw) return;
    if (canWrite()){ try { await Cap.writeLedger(S.cfg.cap, pw, {action:'check'}); } catch(err){ alert(err.message); return; } }
    store.set('pass', pw); render(); return;
  }
  if (e.target.id!=='setupForm') return;
  e.preventDefault();
  const v = $('#lid').value.replace(/\D/g,'');
  if (!v) return;
  store.set('leagueId', v); await boot();
});
addEventListener('hashchange', ()=>{ render(); scrollTo(0,0); });
$('#refresh').addEventListener('click', ()=>{ NEWS = null; boot(true); });

async function boot(force){
  const btn = $('#refresh'); btn.classList.add('spin');
  if (!S.cfg || force) await loadConfig();
  if (force) HIST = null;
  document.title = $('#lgName').textContent = S.cfg.appName || 'League HQ';
  S.err = null;
  if (leagueId()){
    try {
      await Promise.all([loadLeague(), loadPlayers()]);
      const st = S.state, phase = postseason() ? 'Playoffs · Week '+S.week : st.season_type==='regular' ? 'Week '+S.week : 'Offseason';
      $('#lgSub').textContent = `${S.league.season} season · ${phase}`;
    } catch(e) {
      S.league = null; S.err = "That league didn't load. Check the ID and your connection.";
      $('#lgSub').textContent = 'Not connected';
    }
  } else $('#lgSub').textContent = 'Not connected';
  btn.classList.remove('spin');
  render();
}

boot();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(reg => {
  // when a new version takes over, reload once so the page runs the new code
  let had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) location.reload(); had = true; });
  reg.update().catch(()=>{});
}).catch(()=>{});
}
