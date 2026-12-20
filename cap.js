// Automatic salary cap.
// Start from a frozen snapshot of contracts (contracts.json), then replay, in time order:
//   - every Sleeper transaction after the snapshot (pickups = 1-yr deals, drops void with dead cap, trades move the deal)
//   - every commish edit from the "App Ledger" tab of the Google Sheet
// A contract is {L, s}: L years left in season s. In season y it has L - (y - s) years left.
window.Cap = (() => {
  const norm = s => String(s||'').toLowerCase().replace(/\+/g,'').replace(/[.'’\-]/g,'')
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g,'').replace(/\s+/g,' ').trim();
  // a deal that starts in a later season (an extension signed ahead) leaves the old deal running until then
  const left = (c, y) => !c ? 0 : y < c.s ? left(c.pre, y) : Math.max(0, c.L - (y - c.s));
  const deadFor = n => Math.max(0, n - 2);          // guaranteed years: all but the last two

  function lev(a, b){
    const m = a.length, n = b.length, d = Array.from({length:n+1}, (_, j) => j);
    for (let i = 1; i <= m; i++){ let p = d[0]; d[0] = i;
      for (let j = 1; j <= n; j++){ const t = d[j]; d[j] = Math.min(d[j]+1, d[j-1]+1, p + (a[i-1] === b[j-1] ? 0 : 1)); p = t; } }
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

  /* ---------- the edit log ---------- */
  const HEAD = ['When','Type','Team','Player','Years','Season','Note','Id'];
  async function readLedger(C){
    if (C.appsScriptUrl){
      try { const r = await fetch(C.appsScriptUrl); const j = await r.json(); if (j.ok) return {rows:j.rows, via:'script'}; } catch {}
    }
    const sid = C.ledgerSheetId || C.sheetId;          // the App Ledger tab lives in the app-data sheet, not the cap sheet
    if (!sid) return {rows:[], via:'none'};
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${sid}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent(C.ledgerTab || 'App Ledger')}`);
    if (!r.ok) return {rows:[], via:'none'};
    const t = csv(await r.text());
    if ((t[0]?.[1] || '').trim() !== 'Type') return {rows:[], via:'missing'};   // tab not created yet
    return {rows: t.slice(1).filter(x => x[1]?.trim()).map(x => Object.fromEntries(HEAD.map((h, i) => [h, (x[i] ?? '').trim()]))), via:'sheet'};
  }
  async function writeLedger(C, pass, body){
    // text/plain keeps this a "simple" request, so the browser doesn't need a CORS preflight
    const r = await fetch(C.appsScriptUrl, {method:'POST', headers:{'Content-Type':'text/plain'}, body:JSON.stringify({pass, ...body})});
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || 'The sheet refused the edit');
    return j;
  }

  /* ---------- engine ---------- */
  function build({cfg, base, leagues, rosters, users, player, ledger, allIds}){
    const C = cfg.cap, season = +leagues[0].league.season;
    const tabOf = {}, ridOfTab = {}, rosterOf = {};
    for (const r of rosters){ const t = C.owners?.[r.owner_id]?.tab; tabOf[r.roster_id] = t || ('Team '+r.roster_id); if (t) ridOfTab[t.toLowerCase()] = r.roster_id; rosterOf[r.roster_id] = r; }

    const K = {};                                     // pid → {r, L, s, ext, from, since}
    for (const [pid, c] of Object.entries(base.contracts)) K[pid] = {r:c.r, L:c.L, s:base.season, ext:c.ext, from:c.from};
    const dead = (base.dead || []).map(d => ({...d}));
    // who has extended whom: a team can't extend the same player twice, but a new team can
    const extBy = {}; for (const [pid, c] of Object.entries(base.contracts)) if (c.ext) extBy[pid] = new Set([c.r]);
    const extUsed = {};                               // roster id → {season: [pid]}
    const log = [], problems = [];
    const note = (r, when, text, kind, ref) => log.push({r, when, text, kind, ref});
    const nm = pid => player(pid)[0];

    // events: transactions after the snapshot, and ledger rows
    const ev = [];
    for (const {league, txs} of leagues) for (const t of txs)
      if (t.status === 'complete' && t.created > base.asOf) ev.push({when:t.created, season:+league.season, tx:t});
    (ledger || []).forEach((row, i) => { const w = Date.parse(row.When); ev.push({when: isNaN(w) ? Infinity : w, i, row}); });
    ev.sort((a, b) => a.when - b.when || (a.i ?? 0) - (b.i ?? 0));

    const findPlayer = (name, rid) => {
      const k = norm(name); if (!k) return null;
      if (/^\d+$|^[A-Z]{2,3}$/.test(name.trim()) && (player(name.trim())[1])) return name.trim();   // a Sleeper id
      const pool = rid ? (rosterOf[rid]?.players || []) : [];
      let best = null, sc = 0;
      for (const id of pool){ const s = similar(norm(nm(id)), k); if (s > sc){ sc = s; best = id; } }
      if (sc >= .8) return best;
      const seen = new Set([...Object.keys(K), ...dead.map(d => d.pid).filter(Boolean), ...Object.keys(base.contracts)]);
      for (const id of seen) if (norm(nm(id)) === k) return id;
      for (const id of allIds || []) if (norm(nm(id)) === k) return id;   // anyone in Sleeper's player list
      return null;
    };

    for (const e of ev){
      if (e.tx){
        const t = e.tx, y = e.season, adds = t.adds || {}, drops = t.drops || {}, wk = t.leg;
        for (const [pid, from] of Object.entries(drops)){
          if (pid in adds) continue;                  // moving teams, handled below
          const c = K[pid], n = left(c, y);
          if (c){                                     // Sleeper's drop is the truth, even if our record had him elsewhere
            delete K[pid];
            const g = deadFor(n);
            if (g){ dead.push({r:from, L:g, s:y, pid, why:`Dropped with ${n} yrs left`}); note(from, e.when, `Dropped ${nm(pid)} (${n} yrs left) → ${g}-yr dead cap`, 'dead', t.transaction_id); }
            else note(from, e.when, `Dropped ${nm(pid)} → contract voided`, 'drop', t.transaction_id);
          }
        }
        for (const [pid, to] of Object.entries(adds)){
          const from = drops[pid];
          if (from != null && K[pid]){                // trade or commish move: the deal goes with him
            K[pid].r = to; note(to, e.when, `Got ${nm(pid)} with ${left(K[pid], y)} yrs left`, 'trade', t.transaction_id);
            note(from, e.when, `Sent ${nm(pid)} away`, 'trade', t.transaction_id);
          } else {
            K[pid] = {r:to, L:C.freeAgentYears || 1, s:y, ext:false, from:'pickup'};
            note(to, e.when, `Added ${nm(pid)} → ${C.freeAgentYears || 1}-yr deal${wk ? ' (week '+wk+')' : ''}`, 'add', t.transaction_id);
          }
        }
        continue;
      }
      // commish edit
      const row = e.row, type = norm(row.Type), rid = ridOfTab[norm(row.Team)] ?? (+row.Team || null);
      const yrs = parseFloat(row.Years), ys = parseInt(row.Season) || season, when = e.when === Infinity ? null : e.when;
      const bad = msg => problems.push({row, msg});
      if (!rid && type !== 'void'){ bad(`Unknown team “${row.Team}”. Use the owner's tab name, like DR or Miller.`); continue; }
      const pid = row.Player ? findPlayer(row.Player, rid) : null;
      if (row.Player && !pid){ bad(`Couldn't find a player called “${row.Player}”.`); continue; }
      if (type === 'contract' || type === 'extension' || type === 'sign'){
        if (!pid || isNaN(yrs)){ bad('A contract needs a player and a number of years.'); continue; }
        if (type === 'extension'){
          // flag, never block: the commish sorts it out with the owner
          if (extBy[pid]?.has(rid)) bad(`${tabOf[rid]} already extended ${nm(pid)} once. A team can't extend the same player twice.`);
          const u = ((extUsed[rid] ??= {})[ys] ??= []);
          if (u.length) bad(`${tabOf[rid]} already used its ${ys} extension on ${nm(u[0])}. It's one extension per offseason.`);
          if (yrs > 5) bad(`Extensions are up to 5 years. ${nm(pid)} got ${yrs}.`);
          u.push(pid); (extBy[pid] ??= new Set()).add(rid);
        }
        K[pid] = {r:rid, L:yrs, s:ys, from:'commish', pre: ys > season ? K[pid] : null};
        note(rid, when, `${type === 'extension' ? 'Extended' : 'Set'} ${nm(pid)} to ${yrs} yrs (${ys})${row.Note ? ' · '+row.Note : ''}`, 'edit', row.Id);
      } else if (type === 'dead cap' || type === 'deadcap' || type === 'penalty'){
        if (isNaN(yrs)){ bad('Dead cap needs a number of years.'); continue; }
        dead.push({r:rid, L:yrs, s:ys, pid, why:row.Note || 'Commish penalty', edit:row.Id});
        note(rid, when, `Dead cap: ${yrs} yrs from ${ys}${pid ? ' · '+nm(pid) : ''}${row.Note ? ' · '+row.Note : ''}`, 'edit', row.Id);
      } else if (type === 'clear dead cap' || type === 'remove dead cap'){
        const before = dead.length;
        for (let i = dead.length - 1; i >= 0; i--) if (dead[i].r === rid && (!pid || dead[i].pid === pid)) dead.splice(i, 1);
        if (before === dead.length) bad('No dead cap matched this row.');
        else note(rid, when, `Cleared dead cap${pid ? ' for '+nm(pid) : ''}${row.Note ? ' · '+row.Note : ''}`, 'edit', row.Id);
      } else if (type === 'void'){
        if (!pid){ bad('Void needs a player.'); continue; }
        const r0 = K[pid]?.r; delete K[pid];
        note(r0 ?? rid, when, `Voided ${nm(pid)}'s contract, no dead cap${row.Note ? ' · '+row.Note : ''}`, 'edit', row.Id);
      } else bad(`Unknown type “${row.Type}”. Use Contract, Extension, Dead cap, Clear dead cap or Void.`);
    }

    // roll up by team, using Sleeper's rosters for who is where
    const years = [season, season+1, season+2, season+3, season+4];
    const teams = {}, unsigned = [], misplaced = [];
    for (const r of rosters){
      const ids = r.players || [], ir = new Set(r.reserve || []);
      const rows = ids.map(pid => {
        const c = K[pid];
        if (!c || left(c, season) === 0) unsigned.push({r:r.roster_id, pid, expired:!!c});
        else if (c.r !== r.roster_id) misplaced.push({r:r.roster_id, pid, was:c.r});
        return {pid, c, ir:ir.has(pid), ext:!!extBy[pid]?.has(r.roster_id), y:Object.fromEntries(years.map(y => [y, left(c, y)]))};
      });
      const D = dead.filter(d => d.r === r.roster_id && years.some(y => left(d, y)))
        .map(d => ({...d, y:Object.fromEntries(years.map(y => [y, left(d, y)]))}));
      const used = Object.fromEntries(years.map(y => [y, rows.reduce((a, x) => a + x.y[y], 0) + D.reduce((a, d) => a + d.y[y], 0)]));
      teams[r.roster_id] = {tab:tabOf[r.roster_id], rows, dead:D, used, room:C.limit - used[season], over:Math.max(0, used[season] - C.limit),
        extUsed:extUsed[r.roster_id] || {}, canExtend:pid => !extBy[pid]?.has(r.roster_id),
        log:log.filter(l => l.r === r.roster_id).sort((a, b) => (b.when ?? 9e15) - (a.when ?? 9e15))};
    }
    return {season, years, limit:C.limit, teams, unsigned, misplaced, problems, log:log.sort((a, b) => (b.when ?? 9e15) - (a.when ?? 9e15)),
      asOf:base.asOf, ledger:ledger || [], left};
  }

  return {build, readLedger, writeLedger, norm, deadFor};
})();
