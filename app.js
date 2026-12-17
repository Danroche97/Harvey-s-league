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
  const cached = store.get('players');
  if (cached && Date.now() - cached.t < 864e5) { S.players = cached.p; return; }
  try {
    const all = await api('/players/nfl'), p = {};
    for (const [id,x] of Object.entries(all))
      p[id] = [x.full_name || [x.first_name,x.last_name].filter(Boolean).join(' ') || id, x.position || '', x.team || 'FA', x.injury_status || ''];
    S.players = p; store.set('players', {t:Date.now(), p});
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
  const weeks = Array.from({length:lastWeek()+1}, (_,i)=>i);
  const all = (await Promise.all(weeks.map(w=>moves(w).catch(()=>[])))).flat();
  return S.cap = await Cap.build({cfg:S.cfg, league:S.league, rosters:S.rosters, users:S.users, player, allMoves:all});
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

function matchupCard(pair, open){
  const [a,b] = pair, lead = (b && b.points > a.points) ? b : a;
  const side = m => m ? `<div class="side ${m===lead && m.points>0 ? 'lead':''}">${av(S.teams[m.roster_id])}
      <span class="nm">${tName(m.roster_id)}</span><span class="pts">${pts(m.points)}</span></div>` : '<div class="side mute">Bye</div>';
  const pos = S.league?.roster_positions || [];
  const lineup = m => !m ? '<ol></ol>' : '<ol>'+(m.starters||[]).map((id,i)=>{
      const p = player(id), slot = (pos[i]||'').replace('SUPER_FLEX','SF').replace('REC_FLEX','RF').replace('WRRB_FLEX','W/R');
      return id==='0' ? `<li><span class="pos">${esc(slot)}</span><span class="mute">Empty</span></li>`
        : `<li><span class="pos">${esc(slot)}</span><span>${esc(p[0])}</span><span>${pts(m.starters_points?.[i])}</span></li>`;
    }).join('')+'</ol>';
  return `<details class="card mu" ${open?'open':''}><summary>${side(a)}${side(b)}</summary>
    <div class="lineups">${lineup(a)}${lineup(b)}</div></details>`;
}

/* Sleeper bracket → rounds of games with that week's scores */
async function bracket(list, title, note){
  if (!list?.length) return '';
  const rounds = Math.max(...list.map(m=>m.r)), out = [];
  for (let r = 1; r <= rounds; r++){
    const wk = playoffStart() + r - 1, ms = await matchups(wk).catch(()=>[]);
    const score = rid => { const m = (ms||[]).find(x=>x.roster_id===rid); return m && m.points ? pts(m.points) : ''; };
    const src = n => { const g = list.find(x=>x.m===n); return g ? [g.t1,g.t2].map(t=>S.teams[t]?.seed).filter(Boolean).join(' v ') : ''; };
    const games = list.filter(m=>m.r===r && (m.t1 || m.t2 || m.t1_from || m.t2_from)).sort((a,b)=>(a.p||0)-(b.p||0) || a.m-b.m).map(m=>{
      const lab = m.p===1 ? (r===rounds ? 'Final' : '') : m.p===3 ? '3rd place' : m.p===5 ? '5th place' : '';
      const row = (rid, from) => rid ? `<div class="bt ${m.w===rid?'won':''} ${m.l===rid?'lost':''}"><span class="sd">${S.teams[rid]?.seed||''}</span>
          <span class="nm">${tName(rid)}</span><span class="sc">${score(rid)}</span></div>`
        : `<div class="bt mute"><span class="sd"></span><span class="nm">${from ? (from.w?'Winner':'Loser')+' of '+(src(from.w||from.l)||'round '+(r-1)) : (r>1 ? 'To be decided (reseeds)' : 'Bye')}</span></div>`;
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
  const who = [fin?.w, fin?.l, third?.w, third?.l];
  return `<h2>Draft lottery odds</h2><div class="card">`+L.map((x,i)=>`<div class="odds"><span class="nm">${esc(x.place)}<br>
    <span class="mute small">${who[i] ? tName(who[i]) : 'To be decided'}</span></span>
    <span class="obar"><i style="width:${(x.chances/23*100).toFixed(0)}%"></i></span><b>${esc(x.chances)}/75</b></div>`).join('')+
    `<p class="mute small">Top 3 picks of rounds 1 and 2 are drawn. Out of 75 total chances.</p></div>`;
}

/* ---------- views ---------- */
async function vHome(){
  const c = S.cfg, ann = c.announcements || [];
  let h = ann.slice(0,2).map(a=>`<div class="card notice"><div class="mute small">${fmtDate(a.date)} · from the commish</div>
    <h3 style="margin:4px 0">${esc(a.title)}</h3>${md(a.body)}</div>`).join('');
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
  if (postseason()) h += await bracket(S.lb, 'Toilet Bowl', 'Winning this gets you the best lottery odds.');
  else h += `<h2>Week ${S.week} matchups</h2>` + (pairUp(list).map(p=>matchupCard(p,false)).join('') || '<p class="empty">No matchups this week.</p>');
  h += `<a class="card link" href="#moves">This week's moves <span>›</span></a>`;
  const rl = (c.rulings||[]).slice(0,3);
  if (rl.length) h += '<h2>Latest rulings</h2>' + rl.map(r=>`<div class="card"><div class="mute small">${fmtDate(r.date)}</div><h3>${esc(r.title)}</h3>${md(r.body)}</div>`).join('');
  return h;
}

async function vMatchups(){
  const list = await matchups(S.week);
  return weekBar('Matchups') + (pairUp(list).map(p=>matchupCard(p,true)).join('') || '<p class="empty">No matchups for this week.</p>');
}

function weekBar(label){
  return `<div class="wk"><button id="prev" aria-label="Previous week">‹</button><h2>${label} · Week ${S.week}</h2>
    <button id="next" aria-label="Next week">›</button></div>`;
}

async function vStandings(){
  const cut = playoffTeams(), n = S.seeds.length;
  const tag = t => t.seed <= 2 && cut >= 6 ? '<span class="pill">Bye</span>' : t.seed <= cut ? '<span class="pill">Playoffs</span>'
    : t.seed === n ? '<span class="pill hot">League loser</span>' : '<span class="pill">Toilet Bowl</span>';
  let h = `<h2>Standings</h2><div class="scroll"><table class="std"><thead><tr><th>#</th><th>Team</th><th>W-L</th><th>PF</th><th>PA</th></tr></thead><tbody>`+
    S.seeds.map(x=>`<tr class="${x.seed===cut?'cut':''}"><td>${x.seed}</td><td class="tm"><a href="#team-${x.rid}">${av(x)}<span>${esc(x.name)}<br>${tag(x)}</span></a></td>
      <td>${x.wins}-${x.losses}${x.ties?'-'+x.ties:''}</td><td>${pts(x.pf)}</td><td>${pts(x.pa)}</td></tr>`).join('')+
    `</tbody></table></div><p class="mute small">Records include the weekly game against the league median. Ties are broken by points for. The lowest seed is the league loser.</p>`;
  if (postseason()){
    h += await bracket(S.wb, 'Playoffs');
    h += await bracket(S.lb, 'Toilet Bowl', 'Winning this gets you the best lottery odds.');
    h += lottery();
  }
  return h;
}

/* ----- cap ----- */
const capBar = (used, limit) => { const pct = Math.min(100, used/limit*100);
  return `<span class="cbar ${used>limit?'over':''}"><i style="width:${pct}%"></i></span>`; };

async function vCap(){
  const cap = await loadCap(), y = cap.season;
  const rows = S.seeds.slice().sort((a,b)=>cap.teams[b.rid].used[y]-cap.teams[a.rid].used[y]).map(t=>{
    const T = cap.teams[t.rid], u = T.used[y];
    return `<a class="card capt" href="#team-${t.rid}">${av(t)}<span class="nm">${esc(t.name)}<br><span class="mute small">${esc(T.tab||t.owner)} · ${T.used[y+1]} committed for ${y+1}</span></span>
      <span class="num"><b class="${u>cap.limit?'over':''}">${u}</b><span class="mute small">/${cap.limit}</span><br>
      <span class="small ${T.room<0?'over':'mute'}">${T.room<0?'Over by '+(-T.room):T.room+' left'}</span></span>${capBar(u,cap.limit)}</a>`;
  }).join('');
  return `<h2>Salary cap · ${y}</h2>
    <p class="mute small" style="margin:-4px 0 12px">${cap.limit}-year cap. Contract lengths come live from the contract sheet. IR players count. Pickups not on the sheet are counted as 1-year deals.</p>
    ${cap.failed.length?`<p class="err">Couldn't read these sheet tabs: ${esc(cap.failed.join(', '))}. Is the sheet still shared by link?</p>`:''}
    ${rows}${sheetCheck(cap)}`;
}

function sheetCheck(cap){
  const N = cap.notes, li = a => a.map(x=>`<li>${x}</li>`).join('');
  const parts = [];
  if (N.unknown.length) parts.push(`<h3>Need a contract from the commish</h3><ul>${li(N.unknown.map(x=>`<b>${esc(x.name)}</b> ${esc(x.pos)} · ${tName(x.rid)}`))}</ul>`);
  if (N.wrongTab.length) parts.push(`<h3>On another owner's tab</h3><p class="mute small">Probably traded. Move these rows to the new owner's tab.</p><ul>${li(N.wrongTab.map(x=>`<b>${esc(x.name)}</b>: on ${esc(x.tab)}'s tab, now on ${esc(x.own)}'s team`))}</ul>`);
  if (N.pickups.length) parts.push(`<h3>Pickups to add to the sheet (1 year)</h3><ul>${li(N.pickups.map(x=>`<b>${esc(x.name)}</b> ${esc(x.pos)} → ${esc(x.tab)} <span class="mute small">(${x.add.type==='waiver'?'waivers':'free agent'}, week ${esc(x.add.week)})</span>`))}</ul>`);
  if (N.gone.length) parts.push(`<h3>On the sheet but no longer rostered</h3><p class="mute small">Dropped players. Remove them from the sheet${N.gone.some(g=>g.guaranteed)?', and log a cap penalty for any guaranteed years':''}.</p><ul>${li(N.gone.map(x=>`<b>${esc(x.name)}</b> · ${esc(x.tab)} · ${x.left} yr left${x.guaranteed?` <span class="over">· ${x.guaranteed} guaranteed yr → penalty</span>`:''}`))}</ul>`);
  if (N.typos.length) parts.push(`<h3>Spelling differences (matched automatically)</h3><ul>${li(N.typos.map(x=>`${esc(x.tab)}: “${esc(x.sheet)}” = ${esc(x.sleeper)}`))}</ul>`);
  return `<details class="card check"${N.unknown.length?' open':''}><summary><h3>Sheet check <span class="pill ${N.unknown.length?'hot':''}">${N.unknown.length+N.wrongTab.length+N.pickups.length+N.gone.length} to tidy</span></h3>
    <span class="mute small">For the commish: where the contract sheet and Sleeper disagree.</span></summary>
    ${parts.join('') || '<p>The sheet matches Sleeper.</p>'}</details>`;
}

async function vTeam(rid){
  const t = S.teams[rid]; if (!t) return '<p class="empty">Team not found.</p>';
  let cap = null; try { cap = await loadCap(); } catch {}
  const head = `<a class="back" href="#standings">‹ Standings</a>
    <div class="card" style="display:flex;gap:12px;align-items:center;margin-top:6px">${av(t)}<div><h2 style="margin:0">${esc(t.name)}</h2>
    <span class="mute">${esc(t.owner)} · seed ${t.seed} · ${t.wins}-${t.losses}${t.ties?'-'+t.ties:''} · ${pts(t.pf)} PF</span></div></div>`;
  const r = t.roster, ir = new Set(r.reserve||[]), starters = new Set(r.starters||[]);
  if (!cap){
    return head + '<p class="err">The contract sheet didn\'t load, so contracts are hidden.</p>';
  }
  const T = cap.teams[rid], Y = cap.years.slice(0,4), y = cap.season;
  const ids = (r.players||[]).slice().sort((a,b)=>(T.res[b].years[y]||0)-(T.res[a].years[y]||0) || player(a)[0].localeCompare(player(b)[0]));
  const row = id => {
    const p = player(id), c = T.res[id], yrs = c.years[y]||0, g = Math.max(0, yrs-2);
    const tags = [ir.has(id)?'<span class="pill hot">IR</span>':'', c.ext?'<span class="pill">Extended</span>':'',
      c.src==='pickup'?`<span class="pill">Pickup · 1 yr</span>`:'', c.src==='other'?`<span class="pill">On ${esc(c.tab)}'s tab</span>`:'',
      c.src==='unknown'?'<span class="pill hot">No contract yet</span>':''].join(' ');
    return `<tr><td class="pl"><b>${esc(p[0])}</b> <span class="mute small">${esc(p[1])} ${esc(p[2])}</span> ${tags}
      ${g?`<div class="mute small">Cutting him: 1-yr penalty for ${y}${g>1?'–'+(y+g-1):''}</div>`:''}</td>
      ${Y.map(yy=>`<td>${c.years[yy]||'<span class="mute">–</span>'}</td>`).join('')}</tr>`;
  };
  const penRow = Y.some(yy=>T.penalty[yy]) ? `<tr><td class="pl">Cap penalties</td>${Y.map(yy=>`<td>${T.penalty[yy]||''}</td>`).join('')}</tr>` : '';
  return head + `<div class="card capsum"><div><span class="mute small">${y} cap used</span><b class="${T.room<0?'over':''}">${T.used[y]}<span class="mute">/${cap.limit}</span></b></div>
      <div><span class="mute small">Room</span><b class="${T.room<0?'over':''}">${T.room}</b></div>
      <div><span class="mute small">${y+1} committed</span><b>${T.used[y+1]}</b></div>${capBar(T.used[y],cap.limit)}</div>
    <h3 style="margin:18px 0 6px">Contracts</h3>
    <div class="scroll"><table class="ctab"><thead><tr><th>Player</th>${Y.map(yy=>`<th>${yy}</th>`).join('')}</tr></thead><tbody>
    ${ids.map(row).join('')}${penRow}<tr class="tot"><td class="pl">Total</td>${Y.map(yy=>`<td>${T.used[yy]}</td>`).join('')}</tr></tbody></table></div>
    <p class="mute small">From the ${esc(T.tab||'')} tab of the contract sheet. Years shown are what's left on each deal in that season.</p>`;
}

async function vMoves(){
  const list = (await moves(S.week) || []).filter(x=>x.status==='complete').sort((a,b)=>b.created-a.created);
  const item = x => {
    const by = {};
    for (const [p,rid] of Object.entries(x.adds||{})) (by[rid] ??= {a:[],d:[]}).a.push(p);
    for (const [p,rid] of Object.entries(x.drops||{})) (by[rid] ??= {a:[],d:[]}).d.push(p);
    for (const pk of x.draft_picks||[]) (by[pk.owner_id] ??= {a:[],d:[],pk:[]}, by[pk.owner_id].pk ??= []).push(`${pk.season} round ${pk.round} pick`);
    const label = {trade:'Trade', waiver:'Waiver', free_agent:'Free agent'}[x.type] || x.type;
    const bid = x.settings?.waiver_bid != null ? ` · $${esc(x.settings.waiver_bid)} FAAB` : '';
    const deal = x.type !== 'trade' && x.adds ? ' · 1-yr deal' : '';
    return `<div class="card tx"><div class="mute small"><span class="pill ${x.type==='trade'?'hot':''}">${esc(label)}</span>
      ${new Date(x.created).toLocaleString(undefined,{weekday:'short',hour:'numeric',minute:'2-digit'})}${bid}${deal}</div>`+
      Object.entries(by).map(([rid,v])=>`<p><span class="who">${tName(rid)}</span><br>`+
        v.a.map(p=>`<span class="add">+ ${esc(player(p)[0])}</span> <span class="mute small">${esc(player(p)[1])}</span>`).join('<br>')+
        (v.a.length&&v.d.length?'<br>':'')+
        v.d.map(p=>`<span class="drop">− ${esc(player(p)[0])}</span> <span class="mute small">${esc(player(p)[1])}</span>`).join('<br>')+
        (v.pk||[]).map(s=>`<br><span class="add">+ ${esc(s)}</span>`).join('')+'</p>').join('')+'</div>';
  };
  return weekBar('Moves') + (list.map(item).join('') || '<p class="empty">No completed moves this week.</p>');
}

let ruleCat = 'All', ruleQ = '';
function vRules(){
  const rules = S.cfg.rules || [], cats = ['All', ...new Set(rules.map(r=>r.category).filter(Boolean)), ...(S.cfg.rulings?.length?['Rulings']:[])];
  const links = [S.cfg.bylawsUrl && `<a href="${esc(S.cfg.bylawsUrl)}" target="_blank" rel="noopener">Full by-laws</a>`,
    S.cfg.cap?.sheetId && `<a href="https://docs.google.com/spreadsheets/d/${esc(S.cfg.cap.sheetId)}/edit" target="_blank" rel="noopener">Contract sheet</a>`].filter(Boolean).join(' · ');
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

/* ---------- router ---------- */
const routes = { home:vHome, matchups:vMatchups, standings:vStandings, cap:vCap, moves:vMoves, rules:vRules };
async function render(){
  const h = location.hash.slice(1) || 'home';
  const tab = h.startsWith('team-') ? 'standings' : (routes[h] ? h : 'home');
  document.querySelectorAll('#tabs a').forEach(a=>a.toggleAttribute('aria-current', a.dataset.t===(tab==='moves'?'home':tab)));
  if (tab === 'rules'){ view.innerHTML = vRules(); drawRules(); return; }
  if (!S.league){ view.innerHTML = vSetup(S.err); return; }
  if (tab === 'cap' || h.startsWith('team-')) view.innerHTML = '<p class="empty">Reading the contract sheet…</p>';
  try {
    const html = h.startsWith('team-') ? await vTeam(h.slice(5)) : await routes[tab]();
    if ((location.hash.slice(1) || 'home') === h) view.innerHTML = html;
  } catch(e) {
    view.innerHTML = `<p class="err">Couldn't load this: ${esc(e.message)}. Tap ↻ to try again.</p>`;
  }
}

view.addEventListener('click', e=>{
  const b = e.target.closest('button'); if (!b) return;
  if (b.id==='prev' || b.id==='next'){
    S.week = Math.max(1, Math.min(lastWeek(), S.week + (b.id==='next'?1:-1))); render();
  }
  if (b.dataset.cat){ ruleCat = b.dataset.cat; view.querySelectorAll('[data-cat]').forEach(x=>x.setAttribute('aria-pressed', x===b)); drawRules(); }
});
view.addEventListener('input', e=>{ if (e.target.id==='q'){ ruleQ = e.target.value; drawRules(); } });
view.addEventListener('submit', async e=>{
  if (e.target.id!=='setupForm') return;
  e.preventDefault();
  const v = $('#lid').value.replace(/\D/g,'');
  if (!v) return;
  store.set('leagueId', v); await boot();
});
addEventListener('hashchange', ()=>{ render(); scrollTo(0,0); });
$('#refresh').addEventListener('click', ()=>boot(true));

async function boot(force){
  const btn = $('#refresh'); btn.classList.add('spin');
  if (!S.cfg || force) await loadConfig();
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
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(()=>{});
}
