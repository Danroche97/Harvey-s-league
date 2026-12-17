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
const DEMO = new URLSearchParams(location.search).has('demo');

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
  if (DEMO) return window.DEMO_DATA(path);
  const r = await fetch(API + path);
  if (!r.ok) throw new Error('Sleeper said ' + r.status + ' for ' + path);
  return r.json();
}

const S = { cfg:null, state:null, league:null, users:[], rosters:[], teams:{}, players:{}, matchups:{}, tx:{}, week:1 };

async function loadConfig(){
  try { const r = await fetch('league.json', {cache:'no-cache'}); S.cfg = await r.json(); }
  catch { S.cfg = { rules:[], announcements:[], rulings:[] }; }
}
function leagueId(){ return DEMO ? 'demo' : (S.cfg.leagueId || store.get('leagueId') || '').trim(); }

async function loadPlayers(){
  // ~5 MB from Sleeper, so keep a slim copy and refresh once a day (Sleeper asks apps to do this)
  const cached = store.get('players');
  if (cached && Date.now() - cached.t < 864e5 && !DEMO) { S.players = cached.p; return; }
  try {
    const all = await api('/players/nfl'), p = {};
    for (const [id,x] of Object.entries(all))
      p[id] = [x.full_name || [x.first_name,x.last_name].filter(Boolean).join(' ') || id, x.position || '', x.team || 'FA'];
    S.players = p; if (!DEMO) store.set('players', {t:Date.now(), p});
  } catch { if (cached) S.players = cached.p; }
}
const player = id => S.players[id] || (/^[A-Z]{2,3}$/.test(id) ? [id+' D/ST','DEF',id] : [id,'','']);

async function loadLeague(){
  const id = leagueId();
  const [state, league, users, rosters] = await Promise.all([
    api('/state/nfl'), api('/league/'+id), api('/league/'+id+'/users'), api('/league/'+id+'/rosters')]);
  Object.assign(S, {state, league, users, rosters});
  const byUser = Object.fromEntries(users.map(u=>[u.user_id,u]));
  S.teams = {};
  for (const r of rosters){
    const u = byUser[r.owner_id] || {}, s = r.settings || {};
    S.teams[r.roster_id] = {
      rid:r.roster_id, owner:u.display_name || 'Open team',
      name:(u.metadata && u.metadata.team_name) || u.display_name || 'Team '+r.roster_id,
      avatar:u.avatar, wins:s.wins|0, losses:s.losses|0, ties:s.ties|0,
      pf:(s.fpts|0)+(s.fpts_decimal|0)/100, pa:(s.fpts_against|0)+(s.fpts_against_decimal|0)/100,
      roster:r
    };
  }
  const w = state.season_type === 'regular' || state.season_type === 'post' ? (state.display_week || state.week) : (state.week || 1);
  S.week = Math.max(1, Math.min(w || 1, lastWeek()));
  S.matchups = {}; S.tx = {};
}
const lastWeek = () => { const st = S.league?.settings || {}; return (st.playoff_week_start || 15) + 2; };

async function matchups(w){ return S.matchups[w] ??= api('/league/'+leagueId()+'/matchups/'+w); }
async function moves(w){ return S.tx[w] ??= api('/league/'+leagueId()+'/transactions/'+w); }

function pairUp(list){
  const g = {};
  for (const m of list || []) if (m.matchup_id != null) (g[m.matchup_id] ??= []).push(m);
  return Object.values(g);
}

/* ---------- pieces ---------- */
const av = t => t?.avatar ? `<img class="av" alt="" loading="lazy" src="${AVATAR+esc(t.avatar)}">` : '<span class="av"></span>';
const tName = rid => esc(S.teams[rid]?.name || 'Team '+rid);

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

/* ---------- views ---------- */
async function vHome(){
  const c = S.cfg, ann = c.announcements || [];
  let h = ann.slice(0,2).map(a=>`<div class="card notice"><div class="mute small">${fmtDate(a.date)} · from the commish</div>
    <h3 style="margin:4px 0">${esc(a.title)}</h3>${md(a.body)}</div>`).join('');
  const list = await matchups(S.week), scored = (list||[]).filter(m=>m.points>0).sort((x,y)=>y.points-x.points);
  if (scored.length){
    const hi = scored[0], lo = scored[scored.length-1];
    h += `<div class="spot"><div class="card"><span class="mute small">Week ${S.week} high</span><b>${pts(hi.points)}</b>${tName(hi.roster_id)}</div>
      <div class="card lo"><span class="mute small">Week ${S.week} low</span><b>${pts(lo.points)}</b>${tName(lo.roster_id)}</div></div>`;
  }
  h += `<h2>Week ${S.week} matchups</h2>` + (pairUp(list).map(p=>matchupCard(p,false)).join('') || '<p class="empty">No matchups this week.</p>');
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
  const t = Object.values(S.teams).sort((a,b)=>(b.wins+b.ties/2)-(a.wins+a.ties/2) || b.pf-a.pf);
  const cut = S.league?.settings?.playoff_teams || 6;
  return `<h2>Standings</h2><div class="scroll"><table><thead><tr><th>#</th><th>Team</th><th>W-L</th><th>PF</th><th>PA</th></tr></thead><tbody>`+
    t.map((x,i)=>`<tr class="${i===cut-1?'cut':''}"><td>${i+1}</td><td class="tm"><a href="#team-${x.rid}">${av(x)}<span>${esc(x.name)}</span></a></td>
      <td>${x.wins}-${x.losses}${x.ties?'-'+x.ties:''}</td><td>${pts(x.pf)}</td><td>${pts(x.pa)}</td></tr>`).join('')+
    `</tbody></table></div><p class="mute small">Dashed line = playoff cut (top ${cut}). Tap a team to see its roster.</p>`;
}

async function vTeam(rid){
  const t = S.teams[rid]; if (!t) return '<p class="empty">Team not found.</p>';
  const r = t.roster, starters = new Set(r.starters||[]), order = ['QB','RB','WR','TE','K','DEF'];
  const row = id => { const p = player(id); return `<li><span class="pos">${esc(p[1])}</span><span class="nm">${esc(p[0])}</span><span class="mute small">${esc(p[2])}</span></li>`; };
  const bench = (r.players||[]).filter(id=>!starters.has(id) && !(r.reserve||[]).includes(id) && !(r.taxi||[]).includes(id))
    .sort((a,b)=>order.indexOf(player(a)[1])-order.indexOf(player(b)[1]));
  const sec = (title, ids) => ids.length ? `<h3 style="margin:18px 0 4px">${title}</h3><ol>${ids.map(row).join('')}</ol>` : '';
  return `<a class="back" href="#standings">‹ Standings</a>
    <div class="card" style="display:flex;gap:12px;align-items:center;margin-top:6px">${av(t)}<div><h2 style="margin:0">${esc(t.name)}</h2>
    <span class="mute">${esc(t.owner)} · ${t.wins}-${t.losses}${t.ties?'-'+t.ties:''} · ${pts(t.pf)} PF</span></div></div>
    <div class="roster">${sec('Starters',(r.starters||[]).filter(id=>id!=='0'))}${sec('Bench',bench)}${sec('IR',r.reserve||[])}${sec('Taxi',r.taxi||[])}</div>`;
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
    return `<div class="card tx"><div class="mute small"><span class="pill ${x.type==='trade'?'hot':''}">${esc(label)}</span>
      ${new Date(x.created).toLocaleString(undefined,{weekday:'short',hour:'numeric',minute:'2-digit'})}${bid}</div>`+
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
  return `<h2>House rules</h2><p class="mute small" style="margin:0">Our homebrew rules, kept by ${esc(S.cfg.commissioner||'the commish')}. Sleeper doesn't enforce these.</p>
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
    <p>Paste your league ID. In Sleeper, open the league, then <strong>Settings → General</strong>, and scroll to the bottom. It's also the long number in the league's web address.</p>
    <form id="setupForm"><label for="lid" class="small mute">League ID</label>
    <input id="lid" inputmode="numeric" autocomplete="off" placeholder="1048123456789012345">
    <button class="btn" type="submit">Load league</button></form>
    ${err?`<p class="err">${esc(err)}</p>`:''}
    <p class="mute small">You can still read the house rules while you're not connected.</p></div>`;
}

/* ---------- router ---------- */
const routes = { home:vHome, matchups:vMatchups, standings:vStandings, moves:vMoves, rules:vRules };
async function render(){
  const h = location.hash.slice(1) || 'home';
  const tab = h.startsWith('team-') ? 'standings' : (routes[h] ? h : 'home');
  document.querySelectorAll('#tabs a').forEach(a=>a.toggleAttribute('aria-current', a.dataset.t===tab));
  if (tab === 'rules'){ view.innerHTML = vRules(); drawRules(); return; }
  if (!S.league){ view.innerHTML = vSetup(S.err); return; }
  try {
    view.innerHTML = h.startsWith('team-') ? await vTeam(h.slice(5)) : await routes[tab]();
  } catch(e) {
    view.innerHTML = `<p class="err">Couldn't reach Sleeper: ${esc(e.message)}. Pull to refresh or tap ↻.</p>`;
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
      $('#lgName').textContent = S.league.name || S.cfg.appName;
      const st = S.state, phase = st.season_type==='regular' ? 'Week '+S.week : st.season_type==='post' ? 'Playoffs · Week '+S.week : 'Offseason';
      $('#lgSub').textContent = `${S.league.season} season · ${phase}`;
    } catch(e) {
      S.league = null; S.err = "That league didn't load. Check the ID and your connection.";
      $('#lgSub').textContent = 'Not connected';
    }
  } else $('#lgSub').textContent = 'Not connected';
  btn.classList.remove('spin');
  render();
}

if (DEMO){ const s = document.createElement('script'); s.src = 'demo.js'; s.onload = ()=>boot(); document.body.append(s); }
else boot();

if ('serviceWorker' in navigator && !DEMO) navigator.serviceWorker.register('sw.js').catch(()=>{});
}
