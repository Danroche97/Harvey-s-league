/* Pick 'Em: weekly NFL picks against the line, read from and written to the group's Google Sheet. */
const Sc = window.PickemScoring;
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';
const S = {cfg: null, archive: null, weeks: [], live: false, me: null, pin: null, pinSet: {}, seeds: null, loading: false, saving: {}};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const store = {get: (k, d) => { try { return JSON.parse(localStorage.getItem('pk:' + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem('pk:' + k, JSON.stringify(v))};
const DIV = {AFC: {East: ['BUF', 'MIA', 'NE', 'NYJ'], North: ['BAL', 'CIN', 'CLE', 'PIT'], South: ['HOU', 'IND', 'JAX', 'TEN'], West: ['DEN', 'KC', 'LV', 'LAC']},
  NFC: {East: ['DAL', 'NYG', 'PHI', 'WAS'], North: ['CHI', 'DET', 'GB', 'MIN'], South: ['ATL', 'CAR', 'NO', 'TB'], West: ['ARI', 'LAR', 'SF', 'SEA']}};
const OUT = {dog: ['Underdog won', 'o-dog'], ats: ['Covered', 'o-ats'], fav: ['Favorite won', 'o-fav'], miss: ['Wrong', 'o-miss'], none: ['No pick', 'o-miss'], push: ['Push', 'o-push'], bad: ['No pick', 'o-miss']};

/* ---------- data ---------- */
async function getJSON(u, opt){ const r = await fetch(u, opt); if (!r.ok) throw new Error(r.status + ' ' + u); return r.json(); }

async function load(){
  S.loading = true; $('#refresh').classList.add('spin');
  try {
    S.cfg = S.cfg || await getJSON('config.json', {cache: 'no-cache'});
    $('#appName').textContent = S.cfg.appName;
    S.me = store.get('me', null); S.pin = store.get('pin', null);
    S.archive = S.archive || await getJSON(`data/${S.cfg.season}.json`, {cache: 'no-cache'}).catch(() => null);
    let weeks = (S.archive?.weeks || []).map(w => ({...w, label: w.label || `Week ${w.week}`}));
    S.live = false;
    if (S.cfg.appsScriptUrl){
      try {
        const q = S.me && S.pin ? `?name=${encodeURIComponent(S.me)}&pin=${encodeURIComponent(S.pin)}` : '';
        const j = await getJSON(S.cfg.appsScriptUrl + q);
        if (j.ok){
          S.live = true; S.pinSet = j.pinSet || {};
          if (S.me && S.pin && j.me !== S.me){ toast('Your PIN didn\'t work. Pick your name again.'); store.set('pin', null); S.pin = null; }
          weeks = j.weeks.map(w => {
            const old = weeks.find(x => x.week === w.week);
            return {...w, sheet: w.sheet || old?.sheet};
          });
        }
      } catch (e) { console.warn('Apps Script', e); toast('Couldn\'t reach the sheet. Showing the last saved copy.'); }
    }
    await addScores(weeks);
    S.weeks = weeks;
    loadSeeds(); loadFpi();
    $('#sub').textContent = `${S.cfg.season} season · ${S.me ? 'You are ' + S.me : 'Tap 👤 to pick who you are'}`;
  } catch (e) {
    console.error(e); $('#view').innerHTML = `<p class="empty">Couldn't load: ${esc(e.message)}</p>`;
  } finally { S.loading = false; $('#refresh').classList.remove('spin'); }
  render();
}

// ESPN scoreboard per week: kickoff, status, scores. Finished weeks are kept on the phone.
async function espnWeek(w){
  const key = `espn:${S.cfg.season}:${w.week}`, hit = store.get(key, null);
  if (hit) return hit;
  const urls = w.week > 18 ? [1, 2, 3, 5].map(n => `${ESPN}/scoreboard?dates=${S.cfg.season}&seasontype=3&week=${n}`)
    : [`${ESPN}/scoreboard?dates=${S.cfg.season}&seasontype=2&week=${w.week}`];
  const evs = (await Promise.all(urls.map(u => getJSON(u).catch(() => ({events: []}))))).flatMap(j => j.events || []);
  const games = evs.map(e => {
    const c = e.competitions[0], a = c.competitors.find(x => x.homeAway === 'away'), h = c.competitors.find(x => x.homeAway === 'home');
    return {id: e.id, kickoff: e.date, state: c.status.type.state, detail: c.status.type.shortDetail,
      away: Sc.team(a.team.abbreviation), home: Sc.team(h.team.abbreviation), as: a.score != null ? +a.score : null, hs: h.score != null ? +h.score : null};
  });
  if (games.length && games.every(g => g.state === 'post') && w.week <= 18) store.set(key, games);
  return games;
}

async function addScores(weeks){
  await Promise.all(weeks.filter(w => w.games?.length).map(async w => {
    const espn = await espnWeek(w);
    for (const g of w.games){
      const L = Sc.parseLine(g.lineText) || {};
      g.fav = L.fav ?? g.fav ?? null; g.line = L.line ?? g.line ?? null;
      const e = espn.find(x => x.away === g.away && x.home === g.home), flip = !e && espn.find(x => x.away === g.home && x.home === g.away), m = e || flip;
      g.kickoff = m?.kickoff || g.kickoff || null; g.state = m?.state || (g.awayScore != null ? 'post' : 'pre'); g.detail = m?.detail || '';
      if (m && m.as != null && m.state !== 'pre'){ g.awayScore = e ? m.as : m.hs; g.homeScore = e ? m.hs : m.as; }
      g.final = g.state === 'post' && g.awayScore != null;
      g.started = g.started || g.state !== 'pre' || (g.kickoff && Date.now() >= Date.parse(g.kickoff));
    }
  }));
}

async function loadSeeds(){
  const hit = store.get('seeds', null);
  if (hit && Date.now() - hit.at < 3600e3){ S.seeds = hit.seeds; return; }
  try {
    const j = await getJSON(`https://site.api.espn.com/apis/v2/sports/football/nfl/standings?season=${S.cfg.season}`);
    const seeds = {};
    for (const c of j.children || []) for (const e of c.standings?.entries || []){
      const st = Object.fromEntries((e.stats || []).map(s => [s.name, s.value]));
      seeds[Sc.team(e.team.abbreviation)] = {conf: c.abbreviation, seed: st.playoffSeed, clincher: (e.stats.find(s => s.name === 'clincher') || {}).displayValue || ''};
    }
    S.seeds = seeds; store.set('seeds', {at: Date.now(), seeds});
    if (/^#standings/.test(location.hash)) render();
  } catch (e) { console.warn('standings', e); }
}

// ESPN's Football Power Index: each team's chance to win its division and make the playoffs
async function loadFpi(){
  const hit = store.get('fpi', null);
  if (hit && Date.now() - hit.at < 3600e3){ S.fpi = hit.fpi; return; }
  try {
    const j = await getJSON(`https://site.api.espn.com/apis/fitt/v3/sports/football/nfl/powerindex?season=${S.cfg.season}`);
    const keys = (j.categories || []).find(c => c.name === 'projections')?.names || [];
    const fpi = {};
    for (const t of j.teams || []){
      const v = t.categories.find(c => c.name === 'projections')?.values || [], at = k => +v[keys.indexOf(k)] || 0;
      const div = at('probwindiv'), po = at('probmakeplayoffs');
      fpi[Sc.team(t.team.abbreviation)] = {div, po, wc: Math.max(0, po - div),
        rec: `${t.categories.find(c => c.name === 'fpi')?.values?.slice(11, 13).join('-') || ''}`};
    }
    S.fpi = fpi; store.set('fpi', {at: Date.now(), fpi});
    if (/^#preseason/.test(location.hash)) render();
  } catch (e) { console.warn('fpi', e); }
}

/* ---------- scoring helpers ---------- */
const names = () => S.cfg.players;
const cell = (w, n, i) => (w.picks?.[n] || [])[i] || {text: ''};
function result(w, n, i){
  const g = w.games[i], c = cell(w, n, i);
  if (c.hidden) return {outcome: 'hidden', pts: 0};
  const r = Sc.scorePick(c.text, !!c.lock, {...g, final: g.final});
  if (r.outcome === 'pending' && g.started && g.awayScore != null){
    const p = Sc.scorePick(c.text, !!c.lock, {...g, final: true});
    return {...r, live: p};
  }
  if (r.outcome === 'none' && !g.final) return {outcome: g.started ? 'pending' : 'open', pts: 0};
  return r;
}
function weekScore(w, n){
  let base = 0, lock = 0, lockGame = null, wins = 0, done = 0;
  (w.games || []).forEach((g, i) => {
    const r = result(w, n, i), c = cell(w, n, i);
    if (!g.final) return;
    done++;
    if (c.lock && c.text){ lock += r.pts; lockGame = {i, ...r}; } else base += r.pts;
    if (['dog', 'ats', 'fav'].includes(r.outcome)) wins++;
  });
  const adj = (S.cfg.adjustments || []).filter(a => a.week === w.week && a.name === n).reduce((a, b) => a + b.pts, 0);
  return {base, lock, lockGame, wins, done, adj, total: base + lock + adj};
}
function season(){
  const rows = names().map(n => ({n, total: 0, weeks: {}, lockW: 0, lockL: 0, lockPts: 0, wins: 0, picks: 0, dog: 0, best: null, segs: S.cfg.segments.map(() => 0)}));
  for (const w of S.weeks){
    if (!w.games?.length) continue;
    for (const r of rows){
      const s = weekScore(w, r.n);
      if (!s.done) continue;
      r.weeks[w.week] = s; r.total += s.total; r.wins += s.wins; r.picks += s.done;
      const si = S.cfg.segments.findIndex(([a, b]) => w.week >= a && w.week <= b);
      if (si >= 0) r.segs[si] += s.total;
      if (s.lockGame){ s.lockGame.pts > 0 ? r.lockW++ : s.lockGame.pts < 0 ? r.lockL++ : 0; r.lockPts += s.lockGame.pts; }
      w.games.forEach((g, i) => { if (g.final && result(w, r.n, i).outcome === 'dog') r.dog++; });
      if (w.games.every(g => g.final) && (!r.best || s.total > r.best.total)) r.best = {week: w.week, total: s.total};
    }
  }
  // the playoff-picks bonus only counts once the regular season is over; until then it's a projection
  const bonus = playoffBonus(), w18 = S.weeks.find(w => w.week === 18), over = !!w18?.games?.length && w18.games.every(g => g.final);
  rows.forEach(r => { r.bonus = bonus?.[r.n]?.pts || 0; r.bonusFinal = over; r.grand = r.total + (over ? r.bonus : 0); });
  return rows.sort((a, b) => b.grand - a.grand);
}
function currentWeek(){
  const ws = S.weeks.filter(w => w.week <= 18 || w.games?.length);
  return (ws.find(w => !w.games?.length || w.games.some(g => !g.final)) || ws.at(-1))?.week || 1;
}

// preseason playoff picks: 3 for the right team in the right spot, 1 for a playoff team in the wrong spot
function playoffBonus(){
  const spots = S.archive?.standings?.playoffPicks, seeds = S.seeds;
  if (!spots?.length || !seeds) return null;
  const out = {};
  for (const n of names()){
    let pts = 0; const marks = [];
    for (const s of spots){
      const t = s.picks[n], sd = seeds[t], div = (s.spot.match(/East|North|South|West/) || [])[0];
      let m = 0;
      if (sd && sd.seed >= 1 && sd.seed <= 7){
        const divWinner = sd.seed <= 4;
        if (div) m = divWinner && DIV[s.conf][div].includes(t) ? 3 : 1;
        else m = divWinner ? 1 : 3;
      }
      pts += m; marks.push(m);
    }
    out[n] = {pts, marks};
  }
  return out;
}

/* ---------- views ---------- */
const VIEWS = {preseason: viewPreseason, picks: viewPicks, weeks: viewWeeks, standings: viewStandings, survivor: viewSurvivor, rules: viewRules, me: viewMe};
function render(){
  if (!S.cfg || !S.weeks) return;
  const [t, arg] = (location.hash.slice(1) || 'picks').split('/');
  const v = VIEWS[t] || viewPicks;
  document.querySelectorAll('#tabs a').forEach(a => a.toggleAttribute('aria-current', a.dataset.t === t || (!VIEWS[t] && a.dataset.t === 'picks')));
  $('#view').innerHTML = v(arg);
  $('.weeknav [aria-current]')?.scrollIntoView({inline: 'center', block: 'nearest'});
  wire();
}
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

const kick = iso => iso ? new Date(iso).toLocaleString([], {weekday: 'short', hour: 'numeric', minute: '2-digit'}) : '';
function weekNav(base, wk){
  const ws = S.weeks.filter(w => w.games?.length || w.week === currentWeek());
  return `<div class="weeknav" role="navigation" aria-label="Weeks">${ws.map(w =>
    `<a href="#${base}/${w.week}" class="chip"${w.week === wk ? ' aria-current="page"' : ''}>${w.week > 18 ? 'Playoffs' : 'Wk ' + w.week}</a>`).join('')}</div>`;
}
function optionsFor(g){
  const dog = g.fav === g.away ? g.home : g.away, lineTxt = g.line ? String(g.line) : '0';
  const ats = t => g.line ? `${t} ${t === g.fav ? '-' : '+'}${lineTxt}` : null;
  return [
    {text: ats(g.away), team: g.away, kind: 'ats', hint: '+2'},
    {text: ats(g.home), team: g.home, kind: 'ats', hint: '+2'},
    {text: `${g.away} ML`, team: g.away, kind: 'su', hint: g.away === dog && g.line ? '+3' : '+1'},
    {text: `${g.home} ML`, team: g.home, kind: 'su', hint: g.home === dog && g.line ? '+3' : '+1'}].filter(o => o.text);
}
function badge(r, lock){
  if (!r || r.outcome === 'open' || r.outcome === 'hidden') return '';
  if (r.outcome === 'pending'){
    if (r.live) return `<span class="badge live ${OUT[r.live.outcome]?.[1] || ''}" title="If it ended now">${r.live.pts > 0 ? '+' : ''}${r.live.pts} if it ends now</span>`;
    return `<span class="badge">Live</span>`;
  }
  const [label, cls] = OUT[r.outcome] || ['', ''];
  return `<span class="badge ${cls}">${label} · ${r.pts > 0 ? '+' : ''}${r.pts}${lock ? ' 🔒' : ''}</span>`;
}

function viewPicks(arg){
  const wk = +arg || currentWeek(), w = S.weeks.find(x => x.week === wk);
  let h = weekNav('picks', wk);
  if (!S.me) h += `<div class="card notice"><b>Who are you?</b><p class="small">Pick your name to make picks. Everyone's picks show up once each game kicks off.</p><a class="btn" href="#me">Pick my name</a></div>`;
  else if (S.live && !S.pin) h += `<div class="card notice"><b>Enter your PIN</b><p class="small">Your PIN keeps your picks yours.</p><a class="btn" href="#me">Enter PIN</a></div>`;
  if (!S.live) h += `<p class="small mute">Read-only for now: picks still go in the sheet until the commish connects it to the app.</p>`;
  if (!w || !w.games?.length) return h + `<p class="empty">No lines for ${wk > 18 ? 'the playoffs' : 'Week ' + wk} yet. The commish posts them on Wednesday.</p>`;
  const mine = S.me ? weekScore(w, S.me) : null, lockI = S.me ? (w.picks?.[S.me] || []).findIndex(c => c.lock && c.text) : -1;
  const open = w.games.filter(g => !g.started).length;
  h += `<div class="weekhead"><h2>${esc(w.label || 'Week ' + wk)}</h2><span class="mute small">${open ? `${open} game${open > 1 ? 's' : ''} still open · picks lock at kickoff` : 'All games locked'}</span></div>`;
  if (mine) h += `<p class="small">${esc(S.me)}: <b>${mine.total} pts</b> ${open || w.games.some(g => !g.final) ? 'so far this week' : 'this week'}${lockI >= 0 ? ` · 🔒 on ${esc(cell(w, S.me, lockI).text)}` : open ? ' · no mortal lock yet' : ' · no mortal lock'}</p>`;
  let round = null;
  w.games.forEach((g, i) => {
    if (g.round && g.round !== round){ round = g.round; h += `<h3 class="round">${esc(round)}</h3>`; }
    const c = S.me ? cell(w, S.me, i) : null, p = c && Sc.parsePick(c.text, g);
    const canEdit = S.live && S.me && S.pin && !g.started && !c?.hidden;
    const status = g.final ? 'Final' : g.started ? esc(g.detail || 'Live') : kick(g.kickoff) || esc(g.date);
    const sc = t => g.awayScore != null && g.started ? `<b class="sc">${t === 'a' ? g.awayScore : g.homeScore}</b>` : '';
    h += `<article class="card game${g.started ? ' locked' : ''}" data-i="${i}">
      <div class="gtop"><span class="mute small">${status}</span><span class="line">${esc(g.lineText || 'No line')}</span></div>
      <div class="teams"><span>${esc(g.away)} ${sc('a')}</span><span class="at">@</span><span>${esc(g.home)} ${sc('h')}</span></div>`;
    if (canEdit){
      h += `<div class="opts">${optionsFor(g).map(o => {
        const on = p && p.team === o.team && p.kind === o.kind;
        return `<button class="opt${on ? ' on' : ''}" data-act="pick" data-i="${i}" data-text="${esc(o.text)}" aria-pressed="${on}">${esc(o.text)}<small>${c.lock && on ? (o.hint === '+3' ? '+6' : o.hint === '+2' ? '+4' : '+2') + ' / -3' : o.hint}</small></button>`;
      }).join('')}</div>
      <div class="gfoot">${c.text ? `<button class="lockbtn${c.lock ? ' on' : ''}" data-act="lock" data-i="${i}" aria-pressed="${!!c.lock}">🔒 ${c.lock ? 'Mortal lock' : 'Make this my mortal lock'}</button>
        <button class="link" data-act="clear" data-i="${i}">Clear</button>` : '<span class="mute small">No pick yet. No pick by kickoff is an L.</span>'}
        ${S.saving[wk + ':' + i] ? '<span class="mute small">Saving…</span>' : ''}</div>`;
    } else if (S.me && c){
      const r = result(w, S.me, i);
      h += `<div class="mine"><span>${c.text ? `You: <b>${c.lock ? '🔒 ' : ''}${esc(c.text)}</b>` : g.started ? 'You: <b>L</b> (no pick)' : 'No pick yet'}</span>${badge(r, c.lock)}</div>`;
    }
    h += g.started ? everyone(w, i) : pickedCount(w, i);
    h += `</article>`;
  });
  return h;
}
function pickedCount(w, i){
  const done = names().filter(n => cell(w, n, i).text || cell(w, n, i).hidden);
  return `<p class="small mute who">${done.length} of ${names().length} picked${done.length ? ': ' + done.map(esc).join(', ') : ''}</p>`;
}
function everyone(w, i){
  const g = w.games[i], tally = {};
  const rows = names().map(n => {
    const c = cell(w, n, i), r = result(w, n, i), p = Sc.parsePick(c.text, g);
    if (p?.team) tally[p.team] = (tally[p.team] || 0) + 1;
    return `<li class="${n === S.me ? 'me' : ''}"><span>${esc(n)}</span><span class="${c.lock ? 'b' : ''}">${c.lock ? '🔒 ' : ''}${esc(c.text || 'L')}</span>${badge(r, c.lock)}</li>`;
  }).join('');
  const t = [g.away, g.home].map(x => `${tally[x] || 0} on ${x}`).join(' · ');
  return `<details class="all"><summary class="small">Everyone's picks <span class="mute">(${t})</span></summary><ul class="plist">${rows}</ul></details>`;
}

function viewWeeks(arg){
  const wk = +arg || currentWeek(), w = S.weeks.find(x => x.week === wk);
  let h = weekNav('weeks', wk);
  if (!w || !w.games?.length) return h + `<p class="empty">No games on the sheet for this week yet.</p>`;
  const ns = names(), sc = Object.fromEntries(ns.map(n => [n, weekScore(w, n)]));
  const hi = Math.max(...ns.map(n => sc[n].total)), fin = w.games.every(g => g.final);
  h += `<div class="weekhead"><h2>${esc(w.label || 'Week ' + wk)}</h2><span class="small mute">Red = underdog won · blue = covered · yellow = favorite won · 🔒 = mortal lock</span></div>
  <div class="gridwrap" tabindex="0" role="region" aria-label="Every pick for ${esc(w.label)}"><table class="grid"><thead><tr><th>Game</th>${ns.map(n => `<th class="${n === S.me ? 'me' : ''}">${esc(n)}</th>`).join('')}</tr></thead><tbody>`;
  w.games.forEach((g, i) => {
    h += `<tr><th><b>${esc(g.away)} @ ${esc(g.home)}</b><small>${esc(g.lineText)}${g.final ? ` · ${g.awayScore}-${g.homeScore}` : g.started ? ' · live' : ''}</small></th>`;
    for (const n of ns){
      const c = cell(w, n, i), r = result(w, n, i);
      const txt = c.hidden ? '✓' : c.text || (g.started ? 'L' : '');
      const cls = r.outcome === 'pending' && r.live ? 'pend' : (OUT[r.outcome]?.[1] || '');
      h += `<td class="${cls}${c.lock ? ' b' : ''}" title="${esc(OUT[r.outcome]?.[0] || '')}${r.pts ? ` ${r.pts > 0 ? '+' : ''}${r.pts}` : ''}">${c.lock ? '🔒' : ''}${esc(txt)}</td>`;
    }
    h += `</tr>`;
  });
  const row = (label, f, cls = '') => `<tr class="${cls}"><th>${label}</th>${ns.map(n => `<td>${f(n)}</td>`).join('')}</tr>`;
  h += row('Picks', n => sc[n].base, 'tot');
  h += row('Mortal lock', n => sc[n].lockGame ? (sc[n].lock > 0 ? '+' : '') + sc[n].lock : '', 'tot');
  if (ns.some(n => sc[n].adj)) h += row('Commish adj.', n => sc[n].adj || '', 'tot');
  h += row('Total', n => `<b class="${fin && sc[n].total === hi ? 'hi' : ''}">${sc[n].total}</b>`, 'tot');
  if (fin && w.sheet?.total){
    const diff = ns.filter(n => w.sheet.total[n] !== '' && +w.sheet.total[n] !== sc[n].total);
    if (diff.length) h += row('Sheet says', n => diff.includes(n) ? `<span class="warn">${esc(w.sheet.total[n])}</span>` : '', 'tot');
  }
  h += `</tbody></table></div>`;
  if (!fin) h += `<p class="small mute">Totals count finished games only. ✓ means picked, shown once that game kicks off.</p>`;
  return h;
}

function viewStandings(){
  const rows = season(), lead = rows[0]?.grand || 0, bonus = playoffBonus(), cw = currentWeek();
  const segNames = S.cfg.segments.map(([a, b]) => `Wk ${a}–${b}`);
  let h = `<h2>Standings</h2><ol class="board">`;
  rows.forEach((r, k) => {
    const last = r.weeks[cw] || r.weeks[cw - 1];
    h += `<li class="card${r.n === S.me ? ' me' : ''}"><span class="rk">${k + 1}</span><div><b>${esc(r.n)}</b>
      <span class="small mute">🔒 ${r.lockW}-${r.lockL} (${r.lockPts > 0 ? '+' : ''}${r.lockPts}) · ${r.picks ? Math.round(100 * r.wins / r.picks) : 0}% right${r.bonus ? ` · ${r.bonusFinal ? '' : 'on pace for '}+${r.bonus} playoff picks` : ''}</span></div>
      <div class="pts"><b>${r.grand}</b><span class="small mute">${k ? `−${lead - r.grand}` : 'leader'}</span></div></li>`;
  });
  h += `</ol>`;
  // segments
  h += `<h2>By thirds</h2><div class="tablewrap"><table class="tbl"><thead><tr><th></th>${segNames.map(s => `<th>${s}</th>`).join('')}</tr></thead><tbody>`;
  const segMax = S.cfg.segments.map((_, i) => Math.max(...rows.map(r => r.segs[i])));
  for (const r of [...rows].sort((a, b) => a.n.localeCompare(b.n))) h += `<tr><th>${esc(r.n)}</th>${r.segs.map((v, i) => `<td class="${v && v === segMax[i] ? 'hi' : ''}">${v}</td>`).join('')}</tr>`;
  h += `</tbody></table></div>`;
  // week by week
  const ws = S.weeks.filter(w => w.games?.some(g => g.final));
  h += `<h2>Week by week</h2><div class="gridwrap" tabindex="0" role="region" aria-label="Points each week"><table class="grid wk"><thead><tr><th>Wk</th>${names().map(n => `<th>${esc(n)}</th>`).join('')}</tr></thead><tbody>`;
  for (const w of ws){
    const vals = names().map(n => rows.find(r => r.n === n).weeks[w.week]?.total ?? ''), fin = w.games.every(g => g.final);
    const hi = Math.max(...vals.filter(v => v !== '')), lo = Math.min(...vals.filter(v => v !== ''));
    h += `<tr><th><a href="#weeks/${w.week}">${w.week > 18 ? 'PO' : w.week}</a>${fin ? '' : '*'}</th>${vals.map(v => `<td class="${fin && v === hi ? 'hi' : fin && v === lo ? 'lo' : ''}">${v}</td>`).join('')}</tr>`;
  }
  h += `</tbody></table></div><p class="small mute">Gold = week's best, grey = week's worst. * = week still going.</p>`;
  // fun facts
  const best = rows.filter(r => r.best).sort((a, b) => b.best.total - a.best.total)[0];
  const locks = [...rows].sort((a, b) => b.lockPts - a.lockPts), dogs = [...rows].sort((a, b) => b.dog - a.dog);
  h += `<h2>Bragging rights</h2><div class="facts">
    ${best ? `<div class="card"><span class="small mute">Best week</span><b>${best.best.total}</b>${esc(best.n)}, week ${best.best.week}</div>` : ''}
    <div class="card"><span class="small mute">Mortal lock king</span><b>${locks[0].lockPts > 0 ? '+' : ''}${locks[0].lockPts}</b>${esc(locks[0].n)} (${locks[0].lockW}-${locks[0].lockL})</div>
    <div class="card"><span class="small mute">Worst locks</span><b>${locks.at(-1).lockPts}</b>${esc(locks.at(-1).n)} (${locks.at(-1).lockW}-${locks.at(-1).lockL})</div>
    <div class="card"><span class="small mute">Underdog whisperer</span><b>${dogs[0].dog}</b>${esc(dogs[0].n)}'s outright upsets</div></div>`;
  if (S.archive?.standings?.playoffPicks?.length) h += `<p class="small"><a href="#preseason">Preseason picks and each one's chances →</a></p>`;
  h += sheetCheck();
  return h;
}

// Where the sheet's hand-typed totals differ from the app's (ESPN scores + the rules)
function sheetCheck(){
  const items = [];
  for (const w of S.weeks){
    if (!w.games?.length || !w.games.every(g => g.final) || !w.sheet?.total) continue;
    for (const n of names()){
      const s = weekScore(w, n), st = w.sheet.total[n];
      if (st === '' || st == null || +st === s.total - s.adj) continue;
      const why = [];
      w.games.forEach((g, i) => {
        const c = cell(w, n, i), r = result(w, n, i);
        if (c.mark !== undefined && !c.lock){
          const sheetPts = {dog: 3, ats: 2, fav: 1}[c.mark] || 0;
          if (sheetPts !== r.pts) why.push(`${c.text} (${g.away} ${g.awayScore}, ${g.home} ${g.homeScore}) is worth ${r.pts}, the sheet counted ${sheetPts}`);
        }
      });
      items.push(`<li><b>Week ${w.week}, ${esc(n)}:</b> sheet ${esc(st)}, app ${s.total - s.adj}${s.adj ? ` (${s.total} with the commish's ${s.adj > 0 ? '+' : ''}${s.adj})` : ''}.${why.length ? ' ' + esc(why.join('; ')) + '.' : ''}</li>`);
    }
  }
  return `<details class="card check"><summary><b>Sheet check</b> <span class="mute small">${items.length ? `${items.length} difference${items.length > 1 ? 's' : ''}` : 'all weeks match'}</span></summary>
    <p class="small mute">The app scores every pick from ESPN's final scores and the rules, and the app's score is the one that counts. This lists every finished week where the sheet's hand-typed total doesn't match, so the sheet can be fixed. To keep a different score for a week, the commish adds it under <code>adjustments</code> in config.json.</p><ul class="small">${items.join('') || '<li>Every week matches.</li>'}</ul></details>`;
}

// Preseason picks: division winners and wild cards, with the
// chance each one comes true from ESPN's FPI. A division pick hits if that team wins the division; a wild-card
// pick hits if that team gets a wild card. A playoff team in the wrong spot still earns 1.
function spotChance(s, t){
  const f = S.fpi?.[t]; if (!f) return null;
  const div = /East|North|South|West/.test(s.spot);
  return {hit: div ? f.div : f.wc, any: f.po, exp: div ? 3 * f.div + (f.po - f.div) : 3 * f.wc + f.div};
}
const pct = x => x == null ? '–' : x >= 99.95 ? '✓' : x < 0.05 ? '✗' : x < 1 ? '<1%' : x > 99 ? '>99%' : Math.round(x) + '%';
const heat = x => x == null ? '' : x >= 99.95 ? 'o-ats' : x < 0.05 ? 'dead' : x >= 50 ? 'p-hi' : x >= 15 ? 'p-mid' : 'p-lo';
function viewPreseason(arg){
  const spots = S.archive?.standings?.playoffPicks || [], ns = names();
  if (!spots.length) return `<h2>Preseason picks</h2><p class="empty">No preseason picks in the sheet.</p>`;
  const who = ns.includes(arg) ? arg : ns.includes(S.me) ? S.me : ns[0];
  let h = `<h2>Preseason picks</h2><p class="small mute">Made before Week 1 and locked for the season. Chances are ESPN's Football Power Index${S.fpi ? '' : ' (loading…)'}: for a division pick, the chance that team wins the division; for a wild card, the chance it gets a wild card.</p>`;
  // projected bonus
  if (S.fpi){
    const rows = ns.map(n => ({n, exp: spots.reduce((a, s) => a + (spotChance(s, s.picks[n])?.exp || 0) / 100, 0),
      max: 3 * spots.length, now: playoffBonus()?.[n]?.pts})).sort((a, b) => b.exp - a.exp);
    h += `<div class="tablewrap"><table class="tbl"><thead><tr><th>Projected bonus</th><th>Expected</th><th>If it ended today</th></tr></thead><tbody>
      ${rows.map(r => `<tr class="${r.n === S.me ? 'me' : ''}"><td><a href="#preseason/${encodeURIComponent(r.n)}">${esc(r.n)}</a></td><td><b>${r.exp.toFixed(1)}</b></td><td>${r.now ?? '–'}</td></tr>`).join('')}
      </tbody></table></div><p class="small mute">Expected = 3 × chance of the exact spot + 1 × chance of making the playoffs in another spot, added up over all 14 picks.</p>`;
  }
  // one person's card
  h += `<div class="weeknav" role="navigation" aria-label="People">${ns.map(n => `<a class="chip" href="#preseason/${encodeURIComponent(n)}"${n === who ? ' aria-current="page"' : ''}>${esc(n)}</a>`).join('')}</div>`;
  h += `<div class="card"><h3>${esc(who)}'s picks</h3>`;
  for (const conf of ['AFC', 'NFC']){
    h += `<p class="small mute conf">${conf}</p><ul class="fut">`;
    for (const s of spots.filter(x => x.conf === conf)){
      const t = s.picks[who], c = spotChance(s, t), x = c?.hit;
      h += `<li><span class="spot">${esc(s.spot.replace(/^(AFC|NFC) /, ''))}</span><b>${esc(t || '—')}</b>
        <span class="bar" aria-hidden="true"><i class="${heat(x)}" style="width:${x == null ? 0 : Math.max(2, x)}%"></i></span><span class="p ${heat(x)}">${pct(x)}</span></li>`;
    }
    h += `</ul>`;
  }
  h += `</div>`;
  // everyone
  h += `<h2>Everyone's picks</h2><div class="gridwrap" tabindex="0" role="region" aria-label="Everyone's preseason picks"><table class="grid fgrid"><thead><tr><th>Spot</th>${ns.map(n => `<th class="${n === S.me ? 'me' : ''}">${esc(n)}</th>`).join('')}</tr></thead><tbody>`;
  for (const s of spots) h += `<tr><th>${esc(s.conf)} ${esc(s.spot.replace(/^(AFC|NFC) /, ''))}</th>${ns.map(n => {
    const x = spotChance(s, s.picks[n])?.hit; return `<td class="${heat(x)}">${esc(s.picks[n] || '')}<small>${pct(x)}</small></td>`; }).join('')}</tr>`;
  h += `</tbody></table></div><p class="small mute">✓ = locked in, ✗ = can't happen any more.</p>`;
  return h;
}

function viewSurvivor(){
  const sv = S.archive?.survivor;
  if (!sv) return `<h2>Survivor</h2><p class="empty">No survivor picks.</p>`;
  const winOf = {};
  for (const w of S.weeks) for (const g of w.games || []) if (g.final && g.awayScore !== g.homeScore){
    winOf[w.week] = winOf[w.week] || {};
    winOf[w.week][g.away] = g.awayScore > g.homeScore; winOf[w.week][g.home] = g.homeScore > g.awayScore;
  }
  // Lose (or skip a week) and you're out, unless everyone still alive loses that week: then the week is skipped
  // and nobody is. Each team can only be used once, including teams picked in a skipped week.
  const ns = names(), out = {}, cells = {}, used = Object.fromEntries(ns.map(n => [n, new Set()]));
  for (const row of sv.weeks){
    const alive = ns.filter(n => !out[n]), lost = [];
    cells[row.week] = {};
    for (const n of ns){
      const txt = row.picks[n] || '', t = Sc.team(txt.split(/[\s(]/)[0]), won = winOf[row.week]?.[t];
      if (out[n]){ cells[row.week][n] = ['dead', txt]; continue; }
      const again = t && used[n].has(t);
      if (t) used[n].add(t);
      if (again){ lost.push(n); cells[row.week][n] = ['o-miss b', txt + ' (used) ✗']; }
      else if (!txt || won === false){ lost.push(n); cells[row.week][n] = ['o-miss b', txt ? txt + ' ✗' : '—']; }
      else cells[row.week][n] = [won ? 'o-ats' : '', txt];
    }
    if (lost.length && lost.length === alive.length) lost.forEach(n => cells[row.week][n] = ['o-fav', (row.picks[n] || '—') + ' ✗']);
    else lost.forEach(n => out[n] = row.week);
  }
  const left = ns.filter(n => !out[n]), champ = left.length === 1 ? left[0] : S.cfg.survivorChampion;
  let h = `<h2>Survivor</h2>`;
  if (champ) h += `<div class="card champ"><span class="small">Survivor champion</span><b>🏆 ${esc(champ)}</b></div>`;
  else if (left.length) h += `<p>Still alive: <b>${left.map(esc).join(', ')}</b></p>`;
  h += `<div class="gridwrap" tabindex="0" role="region" aria-label="Survivor picks"><table class="grid"><thead><tr><th>Wk</th>${ns.map(n => `<th>${esc(n)}</th>`).join('')}</tr></thead><tbody>`;
  for (const row of sv.weeks)
    h += `<tr><th>${row.week}</th>${ns.map(n => { const [c, t] = cells[row.week][n]; return `<td class="${c}">${esc(t)}</td>`; }).join('')}</tr>`;
  h += `</tbody></table></div><p class="small mute">Blue = survived the week. ✗ = knocked out. Yellow ✗ = everyone left lost that week, so the week was skipped (those teams are still used up). Faded picks came after being knocked out (for the love of the game).</p>`;
  return h;
}

function viewRules(){
  const P = Sc.POINTS;
  return `<h2>How it works</h2>
  <div class="card"><h3>Picks</h3><p>Every Wednesday the commish posts a line for each game. Lines don't move after that.</p>
  <p>For each game, pick one:</p><ul><li><b>A side against the spread</b>, like <i>SEA -3.5</i> or <i>NE +3.5</i>. Right if that team covers.</li>
  <li><b>A team straight up</b> (<i>ML</i>). Right if that team wins. Riskier on the underdog, so it pays more.</li></ul>
  <p>You can change a pick until that game kicks off. After kickoff it's locked. <b>No pick by kickoff is an automatic L.</b></p>
  <p>Nobody sees anyone else's pick on a game until it kicks off.</p></div>
  <div class="card"><h3>Points</h3><table class="tbl"><thead><tr><th></th><th>Pick</th><th>🔒 Lock</th></tr></thead><tbody>
  <tr><td><span class="dot o-dog"></span>Underdog wins straight up</td><td>${P.reg.dog}</td><td>${P.lock.dog}</td></tr>
  <tr><td><span class="dot o-ats"></span>Covers the spread</td><td>${P.reg.ats}</td><td>${P.lock.ats}</td></tr>
  <tr><td><span class="dot o-fav"></span>Favorite wins straight up</td><td>${P.reg.fav}</td><td>${P.lock.fav}</td></tr>
  <tr><td><span class="dot o-miss"></span>Wrong</td><td>${P.reg.miss}</td><td>${P.lock.miss}</td></tr></tbody></table></div>
  <div class="card"><h3>Mortal lock</h3><p>One per week (one per round in the playoffs). It doubles the points if you're right and costs 3 if you're wrong. In the sheet it's the <b>bold</b> pick. You can move it until the game it's on kicks off.</p></div>
  <div class="card"><h3>Season</h3><p>Points add up all season. The standings also split the season into thirds (weeks ${S.cfg.segments.map(s => s.join('–')).join(', ')}). </p></div>
  <div class="card"><h3>Preseason picks</h3><p>Before Week 1, everyone picks each division winner and three wild cards per conference. They can't be changed once the season starts.</p>
  <ul><li><b>3 points</b> for each correct division winner, and for each correct wild card (any of the three wild-card slots).</li>
  <li><b>1 point</b> if you picked a team as a wild card and it won its division instead, or picked it to win the division and it got a wild card.</li></ul>
  <p>The points count once Week 18 is over. Until then, the Preseason tab shows each pick's chances.</p></div>
  <div class="card"><h3>Playoffs</h3><p>Same picks and points, one round at a time. One mortal lock per round.</p></div>
  <div class="card"><h3>Survivor</h3><p>Pick one team to win each week. Lose, or miss a week, and you're out. You can use each team only once.</p>
  <p>If everyone still alive loses in the same week, that week is skipped and nobody's out. The teams picked that week are still used up.</p></div>
  <div class="card"><h3>The sheet</h3><p>The Google Sheet is still the official record. The app saves your picks into your column there.${S.cfg.sheetId ? ` <a href="https://docs.google.com/spreadsheets/d/${esc(S.cfg.sheetId)}/edit" target="_blank" rel="noopener">Open the sheet</a>.` : ''}</p></div>`;
}

function viewMe(){
  const ns = names();
  let h = `<h2>Who are you?</h2><p class="small mute">Pick your name. ${S.live ? 'The first time, you choose a PIN, and you\'ll need it to change your picks on any phone.' : ''}</p>
  <div class="namegrid">${ns.map(n => `<button class="opt${n === S.me ? ' on' : ''}" data-act="name" data-n="${esc(n)}">${esc(n)}</button>`).join('')}</div>`;
  const n = S.pending || S.me;
  if (S.live && n && (S.pending || !S.pin)){
    const isNew = !S.pinSet[n.toLowerCase()];
    h += `<form class="card pinform" data-n="${esc(n)}" data-new="${isNew}"><h3>${esc(n)}</h3>
      <label>${isNew ? 'Choose a PIN (4 to 8 digits)' : 'Your PIN'}<input name="pin" inputmode="numeric" pattern="[0-9]*" minlength="4" maxlength="8" autocomplete="${isNew ? 'new-password' : 'current-password'}" required></label>
      ${isNew ? '<label>Type it again<input name="pin2" inputmode="numeric" pattern="[0-9]*" minlength="4" maxlength="8" autocomplete="new-password" required></label>' : '<p class="small mute">Forgot it? The commish can reset it.</p>'}
      <button class="btn" type="submit">${isNew ? 'Save my PIN' : 'Sign in'}</button></form>`;
  } else if (S.me) h += `<p>You're <b>${esc(S.me)}</b>${S.pin ? ' and signed in' : ''}. <button class="link" data-act="signout">Sign out</button></p>`;
  if (S.live) h += `<details class="card"><summary>Commish: reset someone's PIN</summary><form class="resetform">
    <label>Name<select name="n">${ns.map(x => `<option>${esc(x)}</option>`).join('')}</select></label>
    <label>Commish code<input name="admin" type="password" autocomplete="off" required></label><button class="btn" type="submit">Reset PIN</button></form></details>`;
  return h;
}

/* ---------- actions ---------- */
async function post(body){
  const r = await fetch(S.cfg.appsScriptUrl, {method: 'POST', headers: {'Content-Type': 'text/plain'}, body: JSON.stringify(body)});
  return r.json();
}
function wire(){
  $('#view').querySelectorAll('[data-act]').forEach(b => b.onclick = () => act(b.dataset.act, b));
  const f = $('.pinform');
  if (f) f.onsubmit = async e => {
    e.preventDefault();
    const n = f.dataset.n, pin = f.pin.value.trim(), isNew = f.dataset.new === 'true';
    if (isNew && pin !== f.pin2.value.trim()) return toast('The PINs don\'t match');
    const j = await post({action: isNew ? 'claim' : 'check', name: n, pin}).catch(() => ({ok: false, error: 'No connection'}));
    if (!j.ok) return toast(j.error || 'That didn\'t work');
    store.set('me', n); store.set('pin', pin); S.pending = null;
    toast(`Signed in as ${n}`); location.hash = '#picks'; load();
  };
  const rf = $('.resetform');
  if (rf) rf.onsubmit = async e => {
    e.preventDefault();
    const j = await post({action: 'reset', name: rf.n.value, admin: rf.admin.value}).catch(() => ({ok: false, error: 'No connection'}));
    toast(j.ok ? `${rf.n.value}'s PIN is cleared. They choose a new one next time.` : j.error);
    if (j.ok) load();
  };
}
async function act(a, el){
  if (a === 'name'){
    const n = el.dataset.n;
    if (!S.live){ store.set('me', n); S.me = n; location.hash = '#picks'; return load(); }
    if (n === S.me && S.pin) return;
    S.pending = n; return render();
  }
  if (a === 'signout'){ store.set('me', null); store.set('pin', null); S.me = S.pin = null; return load(); }
  const wk = +(location.hash.split('/')[1]) || currentWeek(), w = S.weeks.find(x => x.week === wk), i = +el.dataset.i, g = w.games[i];
  const c = {...cell(w, S.me, i)};
  let text = c.text, lock = !!c.lock;
  if (a === 'pick'){ text = el.dataset.text === c.text ? '' : el.dataset.text; if (!text) lock = false; }
  if (a === 'clear'){ text = ''; lock = false; }
  if (a === 'lock') lock = !lock;
  if (g.started) return toast('That game has kicked off');
  const before = (w.picks[S.me] || []).map(x => ({...x}));
  // optimistic: one lock per week (per round in the playoffs)
  w.picks[S.me] = w.picks[S.me] || [];
  if (lock) w.picks[S.me].forEach((x, j) => { if (j !== i && x.lock && w.games[j].round === g.round) x.lock = false; });
  w.picks[S.me][i] = {text, lock: lock && !!text};
  S.saving[wk + ':' + i] = true; render();
  const j = await post({action: 'pick', name: S.me, pin: S.pin, week: wk, game: i, text, lock}).catch(() => ({ok: false, error: 'No connection. Your pick was not saved.'}));
  delete S.saving[wk + ':' + i];
  if (!j.ok){ w.picks[S.me] = before; toast(j.error || 'Not saved'); }
  else toast(text ? `Saved: ${text}${lock ? ' 🔒' : ''}` : 'Pick cleared');
  render();
}

let toastT;
function toast(m){
  const t = $('#toast'); t.textContent = m; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 3500);
}

$('#refresh').onclick = () => !S.loading && load();
$('#meBtn').onclick = () => location.hash = '#me';
// refresh every minute while a game is on, and when the app comes back to the front
setInterval(() => { const w = S.weeks.find(x => x.week === currentWeek()); if (!document.hidden && w?.games?.some(g => g.started && !g.final)) load(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.cfg && !S.loading) load(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
load();
