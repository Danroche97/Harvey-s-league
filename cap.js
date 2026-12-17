// Salary cap engine: reads each owner's tab of the contract sheet (live), matches it to Sleeper rosters,
// and works out cap use. Rules: IR players count; waiver/FA pickups not on the sheet get a 1-year deal.
window.Cap = (() => {
  const TEAM = {cardinals:'ARI',falcons:'ATL',ravens:'BAL',bills:'BUF',panthers:'CAR',bears:'CHI',bengals:'CIN',browns:'CLE',
    cowboys:'DAL',broncos:'DEN',lions:'DET',packers:'GB',texans:'HOU',colts:'IND',jaguars:'JAX',jags:'JAX',chiefs:'KC',raiders:'LV',
    chargers:'LAC',rams:'LAR',dolphins:'MIA',vikings:'MIN',patriots:'NE',pats:'NE',saints:'NO',giants:'NYG',jets:'NYJ',eagles:'PHI',
    steelers:'PIT','49ers':'SF',niners:'SF',seahawks:'SEA',buccaneers:'TB',bucs:'TB',commanders:'WAS',titans:'TEN'};
  const NICK = {'matt stafford':'matthew stafford','cee dee lamb':'ceedee lamb','hollywood brown':'marquise brown',
    'gabe davis':'gabriel davis','chig okonkwo':'chigoziem okonkwo','tank dell':'nathaniel dell','josh palmer':'joshua palmer'};

  const norm = s => { let n = String(s).toLowerCase().replace(/\+/g,'').replace(/[.'’\-]/g,'')
      .replace(/\b(jr|sr|ii|iii|iv|v)\b/g,'').replace(/\s+/g,' ').trim(); return NICK[n] || n; };
  const pos = p => (p === 'DST' || p === 'D/ST') ? 'DEF' : (p || '').toUpperCase();

  function lev(a, b){
    const m = a.length, n = b.length, d = Array.from({length:n+1}, (_, j) => j);
    for (let i = 1; i <= m; i++){ let prev = d[0]; d[0] = i;
      for (let j = 1; j <= n; j++){ const t = d[j]; d[j] = Math.min(d[j]+1, d[j-1]+1, prev + (a[i-1] === b[j-1] ? 0 : 1)); prev = t; } }
    return d[n];
  }
  const similar = (a, b) => 1 - lev(a, b) / Math.max(a.length, b.length, 1);

  function csv(text){
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++){
      const c = text[i];
      if (q){ if (c === '"'){ if (text[i+1] === '"'){ f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ','){ row.push(f); f = ''; }
      else if (c === '\n'){ row.push(f); rows.push(row); row = []; f = ''; }
      else if (c !== '\r') f += c;
    }
    if (f || row.length){ row.push(f); rows.push(row); }
    return rows;
  }

  function parseTab(text, tab){
    const rows = csv(text), head = rows[0] || [], yc = [];
    head.forEach((h, i) => { if (/^\d{4}$/.test(h.trim())) yc.push([i, +h]); });
    const out = [];
    for (const r of rows.slice(1)){
      const name = (r[0] || '').trim();
      if (/^total$/i.test(name)) break;
      if (!name || /^#N\/A/.test(name)) continue;
      const years = {};
      for (const [i, y] of yc){ const v = parseFloat(r[i]); if (v > 0) years[y] = v; }
      // a contract can run past the last year column: keep counting down
      let last = yc.length ? yc[yc.length-1] : null;
      if (last && years[last[1]] > 1) for (let k = 1, v = years[last[1]] - 1; v > 0; k++, v--) years[last[1]+k] = v;
      const p = pos(r[1]);
      out.push({ tab, raw:name, name:name.replace(/\+/g,'').trim(), pos:p, age:r[2] || '', ext:name.includes('+'), years,
        key: p === 'DEF' ? (TEAM[norm(name)] || name.trim().toUpperCase()) : norm(name) });
    }
    return out;
  }

  async function fetchTab(sheetId, gid){
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&headers=1&gid=${gid}`);
    if (!r.ok) throw new Error('Contract sheet returned ' + r.status);
    return r.text();
  }

  // ---- main ----
  async function build({cfg, league, rosters, users, player, allMoves}){
    const C = cfg.cap, season = +league.season;
    const tabs = Object.entries(C.owners || {});
    const texts = await Promise.all(tabs.map(([, o]) => fetchTab(C.sheetId, o.gid).catch(() => null)));
    const sheet = {}; tabs.forEach(([uid, o], i) => { sheet[uid] = texts[i] ? parseTab(texts[i], o.tab) : null; });
    const failed = tabs.filter((_, i) => !texts[i]).map(([, o]) => o.tab);

    // latest waiver / free-agent add of each player, by roster
    const adds = {};
    for (const t of allMoves) if (t.status === 'complete' && (t.type === 'waiver' || t.type === 'free_agent'))
      for (const [pid, rid] of Object.entries(t.adds || {})){
        const k = pid + ':' + rid; if (!adds[k] || adds[k].created < t.created) adds[k] = {created:t.created, week:t.leg, type:t.type, bid:t.settings?.waiver_bid};
      }

    const overrides = {}; for (const c of C.contracts || []) overrides[c.id || norm(c.player)] = c;
    const keyOf = id => { const p = player(id); return p[1] === 'DEF' ? id : norm(p[0]); };
    const claimed = new Set();
    const findIn = (rows, id, fuzzy) => {
      const p = player(id), k = keyOf(id);
      let hit = rows.find(s => !claimed.has(s) && s.key === k);
      if (!hit && fuzzy){
        let best = 0;
        for (const s of rows){ if (claimed.has(s) || s.pos !== p[1] || p[1] === 'DEF') continue;
          let sc = similar(s.key, k);
          const a = s.key.split(' '), b = k.split(' ');  // "AD Mitchell" vs "Adonai Mitchell"
          if (a.length > 1 && a[a.length-1] === b[b.length-1] && a[0][0] === b[0][0]) sc = Math.max(sc, .85);
          if (sc >= .8 && sc > best){ best = sc; hit = s; } }
      }
      return hit;
    };

    const teams = {}, notes = {typos:[], pickups:[], unknown:[], wrongTab:[], gone:[]};
    const userName = Object.fromEntries(users.map(u => [u.user_id, u.display_name]));
    for (const r of rosters){
      const rows = sheet[r.owner_id] || [], ids = r.players || [], ir = new Set(r.reserve || []);
      const res = {};
      for (const fuzzy of [false, true]) for (const id of ids){
        if (res[id]) continue;
        const s = findIn(rows, id, fuzzy);
        if (s){ claimed.add(s); res[id] = {src:'sheet', years:s.years, ext:s.ext, age:s.age, sheetName:s.raw};
          if (fuzzy) notes.typos.push({rid:r.roster_id, tab:s.tab, sheet:s.name, sleeper:player(id)[0]}); }
      }
      teams[r.roster_id] = {res, rows, ir, ids};
    }
    // second pass: players sitting on another owner's tab (traded, sheet not updated yet), then overrides, pickups, unknown
    for (const r of rosters){
      const T = teams[r.roster_id];
      for (const id of T.ids){
        if (T.res[id]) continue;
        const nm = player(id)[0];
        const o = overrides[id] || overrides[norm(nm)], a = adds[id + ':' + r.roster_id];
        let s = null;
        if (!o && !a) for (const [uid, rows] of Object.entries(sheet)) if (rows && uid !== r.owner_id && (s = findIn(rows, id, true))) break;
        if (o) T.res[id] = {src:'commish', years:o.years};
        else if (s){ claimed.add(s); T.res[id] = {src:'other', years:s.years, ext:s.ext, age:s.age, tab:s.tab};
          notes.wrongTab.push({rid:r.roster_id, name:nm, tab:s.tab, own:C.owners[r.owner_id]?.tab}); }
        else if (a){ T.res[id] = {src:'pickup', years:{[season]: C.freeAgentYears || 1}, add:a};
          notes.pickups.push({rid:r.roster_id, name:nm, pos:player(id)[1], tab:C.owners[r.owner_id]?.tab, add:a}); }
        else { T.res[id] = {src:'unknown', years:{}}; notes.unknown.push({rid:r.roster_id, name:nm, pos:player(id)[1]}); }
      }
    }
    // sheet rows no longer on any roster
    for (const [uid, rows] of Object.entries(sheet)) for (const s of rows || [])
      if (!claimed.has(s) && (s.years[season] || 0) > 0)
        notes.gone.push({tab:s.tab, name:s.name, left:s.years[season], guaranteed:Math.max(0, s.years[season] - 2)});

    const years = [season, season+1, season+2, season+3, season+4];
    const pen = (uid, y) => (C.penalties || []).filter(p => (p.owner === uid || p.tab === C.owners[uid]?.tab) && +p.season === y)
      .reduce((a, p) => a + (+p.years || 0), 0);
    for (const r of rosters){
      const T = teams[r.roster_id];
      T.tab = C.owners[r.owner_id]?.tab; T.owner = userName[r.owner_id];
      T.used = {}; T.penalty = {};
      for (const y of years){ T.penalty[y] = pen(r.owner_id, y); T.used[y] = T.penalty[y] + T.ids.reduce((a, id) => a + (T.res[id].years[y] || 0), 0); }
      T.room = C.limit - T.used[season];
    }
    return {season, years, limit:C.limit, teams, notes, failed, at:new Date()};
  }

  return {build, parseTab, norm};
})();
