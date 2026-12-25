// Win probability for one fantasy matchup, rebuilt play by play.
//
// Sleeper doesn't publish its win %, so this computes one the same way: each starter's points so far,
// plus their Sleeper projection for the part of their NFL game still to play, gives both teams' expected
// final scores. Uncertainty shrinks as games run down, and a normal model turns the gap into a win %.
// ESPN's play-by-play (every play, with the time it happened) is replayed in order, and each play that
// involves one of the starters is scored with the league's settings. Whatever the plays can't explain
// (bonuses, D/ST points allowed, stat corrections) is added at the end of that player's game, so the
// line always finishes on Sleeper's real score.
(function(root){
  const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';
  const SL = 'https://api.sleeper.app';
  const ABBR = {WSH:'WAS'};                                  // ESPN → Sleeper team codes
  const ab = a => ABBR[a] || a;
  const getJSON = u => fetch(u).then(r => { if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); });

  // ---- names: ESPN writes "J.Allen", "Ja.Chase", "A.St. Brown" ----
  const SUFFIX = /\s+(jr\.?|sr\.?|ii|iii|iv|v)$/i;
  function keysFor(full){
    const n = String(full).replace(SUFFIX, '').trim(), sp = n.indexOf(' ');
    if (sp < 0) return [];
    const first = n.slice(0, sp).replace(/[^A-Za-z]/g, ''), last = n.slice(sp + 1);
    return [...new Set([1, 2, 3].map(k => first.slice(0, k)).filter(Boolean))].map(f => `${f}.${last}`);
  }
  // earliest mention of any candidate in text[from, to)
  function find(text, cands, from = 0, to = text.length){
    let best = null;
    for (const c of cands) for (const k of c.keys){
      for (let i = text.indexOf(k, from); i >= 0 && i < to; i = text.indexOf(k, i + 1)){
        const pre = text[i - 1], post = text[i + k.length];
        if ((pre && /[A-Za-z.]/.test(pre)) || (post && /[A-Za-z]/.test(post))) continue;
        if (!best || i < best.i) best = {c, i, end:i + k.length};
        break;
      }
    }
    return best;
  }
  // last mention of a candidate that ends before index `before`
  function findBefore(text, cands, before){
    let best = null;
    for (const c of cands) for (const k of c.keys){
      let i = text.lastIndexOf(k, before - k.length);
      while (i >= 0){
        const pre = text[i - 1], post = text[i + k.length];
        if (!(pre && /[A-Za-z.]/.test(pre)) && !(post && /[A-Za-z]/.test(post))) break;
        i = text.lastIndexOf(k, i - 1);
      }
      if (i >= 0 && (!best || i > best.i)) best = {c, i, end:i + k.length};
    }
    return best;
  }

  // ---- scoring ----
  const fgBand = d => d < 20 ? '0_19' : d < 30 ? '20_29' : d < 40 ? '30_39' : d < 50 ? '40_49' : '50p';
  function projected(stats, pos, S){
    if (!stats) return 0;
    if (pos === 'K' || pos === 'DEF') return stats.pts_ppr ?? stats.pts_half_ppr ?? 0;
    let p = 0; for (const [k, v] of Object.entries(stats)) if (typeof v === 'number' && S[k] != null) p += S[k] * v;
    return p;
  }

  // Fantasy points a single ESPN play gives the starters it mentions. Driven by the play's text, since
  // ESPN labels a catch that ends in a fumble as a "Fumble Recovery", and a penalty after the play
  // changes its yardage figure. off/def: Sleeper codes for the team with the ball and the other team.
  function scorePlay(pl, off, def, cands, defPid, S){
    const out = [], type = pl.type?.text || '';
    let text = pl.text || '';
    const rv = text.lastIndexOf('REVERSED.'); if (rv >= 0) text = text.slice(rv + 9).trim();     // replay: keep the ruling that stood
    if (/PENALTY/.test(text) && /No Play/i.test(text)) return out;
    const offC = cands.filter(c => c.team === off), D = defPid?.[def];
    const add = (c, pts, what) => { if (c && pts) out.push({pid:c.pid, pts:Math.round(pts * 100) / 100, what, who:c.short}); };
    const at = s => { const i = text.indexOf(s); return i < 0 ? Infinity : i; };
    const iPen = at('PENALTY'), iInt = at('INTERCEPTED'), iFum = at('FUMBLES'), iLat = at('Lateral'), iTd = at('TOUCHDOWN');
    const iTp = at('TWO-POINT'), iXp = at(' extra point');
    const mainEnd = Math.min(iPen, iFum, iLat, iTp, iXp, iTd, text.length);
    const offTd = iTd < Math.min(iInt, iFum, iPen) && !/NULLIFIED/.test(text);
    const yardsAfter = from => { const m = text.slice(from, mainEnd).match(/for (-?\d+) yards?|for no gain/); return m ? +(m[1] || 0) : null; };
    const kick = /punts|kicks| field goal|extra point|Kneel|spiked|Aborted/i.test(text.slice(0, mainEnd)) && !/ pass /.test(text.slice(0, mainEnd));
    const iPass = text.indexOf(' pass '), iSack = text.indexOf(' sacked');

    if (iSack >= 0 && iSack < mainEnd){
      add(findBefore(text, offC, iSack + 1)?.c, S.pass_sack || 0, 'sacked');
      add(D, S.sack || 0, 'sack');
    } else if (iPass >= 0 && iPass < mainEnd){
      const qb = findBefore(text, offC, iPass + 1);
      if (iInt < Infinity){
        add(qb?.c, (S.pass_int || 0) + (iTd > iInt && iTd < Infinity ? S.pass_int_td || 0 : 0), iTd > iInt && iTd < Infinity ? 'threw a pick-six' : 'threw an interception');
        add(D, (S.int || 0) + (iTd > iInt && iTd < Infinity ? S.def_td || 6 : 0), iTd > iInt && iTd < Infinity ? 'pick-six' : 'interception');
      } else if (!/ incomplete/.test(text.slice(iPass, mainEnd))){
        const to = text.indexOf(' to ', iPass), r0 = to >= 0 ? find(text, offC.filter(c => c !== qb?.c), to, mainEnd) : null;
        const r = r0 && r0.i === to + 4 ? r0 : null;                // the receiver is named right after "to"
        if (!r){ add(qb?.c, (yardsAfter(iPass) ?? (pl.statYardage || 0)) * (S.pass_yd || 0) + (offTd ? S.pass_td || 0 : 0), `${yardsAfter(iPass) ?? (pl.statYardage || 0)}-yd ${offTd ? 'TD ' : ''}pass`); }
        else {
        const y = yardsAfter(r.end) ?? (pl.statYardage || 0);
        add(qb?.c, y * (S.pass_yd || 0) + (offTd ? S.pass_td || 0 : 0), `${y}-yd ${offTd ? 'TD ' : ''}pass${r ? ' to ' + r.c.short : ''}`);
        add(r.c, (S.rec || 0) + (S['bonus_rec_' + r.c.pos.toLowerCase()] || 0) + y * (S.rec_yd || 0) + (offTd ? S.rec_td || 0 : 0), `${y}-yd ${offTd ? 'TD ' : ''}catch`);
        }
      }
    } else if (!kick){
      // a run: the ball carrier is the first name in the play
      // skip formation notes, "X reported in as eligible." and "Direct snap to X."
      const lead = /^\s*(?:\([^)]*\)\s*|[A-Z][\w'.-]*(?: [A-Z][\w'.-]*)? reported in as eligible\.\s*|Direct snap to [A-Z][\w'.-]*?\.\s+)*/.exec(text)[0];
      const start = lead.length, r = find(text, offC.filter(c => c.pos !== 'K' && c.pos !== 'DEF'), start, mainEnd);
      if (r && r.i === start){
        const y = yardsAfter(r.end) ?? (pl.statYardage || 0);
        add(r.c, y * (S.rush_yd || 0) + (offTd ? S.rush_td || 0 : 0), `${y}-yd ${offTd ? 'TD ' : ''}run`);
      }
    }
    // fumbles by the offense (not by a defender after an interception)
    if (iFum < Infinity && iFum < iInt){
      const lost = /Fumble Recovery \(Opponent\)|Fumble Return Touchdown/.test(type);
      if (lost){ add(findBefore(text, offC, iFum)?.c, S.fum_lost || 0, 'lost a fumble');
        add(D, (S.fum_rec || 0) + (S.ff || 0) + (/Touchdown/.test(type) ? S.fum_rec_td || S.def_td || 6 : 0), 'fumble recovery'); }
      else add(D, S.ff || 0, 'forced fumble');
    }
    if (/ field goal is GOOD/i.test(text)){
      const d = +(text.match(/(\d+) yard field goal/)?.[1] || pl.statYardage || 0);
      add(find(text, offC)?.c, (S.fgm || 0) + (S['fgm_' + fgBand(d)] || 0) + d * (S.fgm_yds || 0) + Math.max(0, d - 30) * (S.fgm_yds_over_30 || 0), `${d}-yd field goal`);
    } else if (/ field goal is (No Good|BLOCKED)/i.test(text)){
      const d = +(text.match(/(\d+) yard field goal/)?.[1] || pl.statYardage || 0);
      add(find(text, offC)?.c, (S.fgmiss || 0) + (S['fgmiss_' + fgBand(d)] || 0), `missed a ${d}-yd field goal`);
      if (/BLOCKED/i.test(text)) add(D, S.blk_kick || 0, 'blocked field goal');
    }
    if (iXp < Infinity){
      const k = findBefore(text, cands.filter(c => c.pos === 'K'), iXp + 1);
      if (/extra point is GOOD/i.test(text)) add(k?.c, S.xpm || 0, 'extra point');
      else if (/extra point is (No Good|BLOCKED)/i.test(text)) add(k?.c, S.xpmiss || 0, 'missed an extra point');
    }
    const tp = text.match(/TWO-POINT CONVERSION ATTEMPT\.(.*?)ATTEMPT SUCCEEDS/i);
    if (tp){
      const base = text.indexOf(tp[1]), seg = tp[1];
      if (/ pass /.test(seg)){
        const pi = base + seg.indexOf(' pass '), qb = findBefore(text, offC, pi + 1), r = find(text, offC.filter(c => c !== qb?.c), pi, base + seg.length);
        add(qb?.c, S.pass_2pt || 0, 'two-point pass'); add(r?.c, S.rec_2pt || 0, 'two-point catch');
      } else add(find(text, offC, base, base + seg.length)?.c, S.rush_2pt || 0, 'two-point run');
    }
    if (type === 'Safety') add(D, S.safe || 0, 'safety');
    return out;
  }

  const Phi = z => { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp(-z * z / 2);
    const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; };

  // sides: [{label, pids}, {label, pids}]  info: pid → [name, pos, team]  actual: pid → Sleeper points
  async function build({season, week, sides, info, scoring:S, actual = {}, fetchJSON = getJSON, now = Date.now()}){
    const all = sides.flatMap((s, k) => s.pids.filter(p => p && p !== '0').map(pid => ({pid, side:k})));
    const sideOf = Object.fromEntries(all.map(x => [x.pid, x.side]));
    const cands = all.map(({pid}) => { const [name, pos, team] = info(pid);
      return {pid, pos, team:pos === 'DEF' ? pid : team, keys:pos === 'DEF' ? [] : keysFor(name), short:pos === 'DEF' ? `${pid} D/ST` : name}; });
    const defPid = Object.fromEntries(cands.filter(c => c.pos === 'DEF').map(c => [c.team, c]));
    const teamsNeeded = new Set(cands.map(c => c.team));

    const [board, proj] = await Promise.all([
      fetchJSON(`${ESPN}/scoreboard?dates=${season}&seasontype=2&week=${week}`),
      fetchJSON(`${SL}/projections/nfl/${season}/${week}?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF`).catch(() => []),
    ]);
    const P = {}; for (const r of proj || []) if (sideOf[r.player_id] != null) P[r.player_id] = Math.max(0, projected(r.stats, cands.find(c => c.pid === r.player_id).pos, S));

    // games this matchup cares about
    const games = [];
    for (const ev of board.events || []){
      const comp = ev.competitions[0], idTo = {}, teams = [];
      for (const c of comp.competitors){ idTo[c.team.id] = ab(c.team.abbreviation); teams.push(ab(c.team.abbreviation)); }
      if (!teams.some(t => teamsNeeded.has(t))) continue;
      games.push({id:ev.id, name:ev.shortName, teams, idTo, kick:Date.parse(ev.date), state:comp.status?.type?.state || 'pre', plays:[]});
    }
    await Promise.all(games.filter(g => g.state !== 'pre').map(async g => {
      const s = await fetchJSON(`${ESPN}/summary?event=${g.id}`);
      const seen = new Set(), plays = [];
      for (const d of [...(s.drives?.previous || []), ...(s.drives?.current ? [s.drives.current] : [])])
        for (const p of d.plays || []) if (!seen.has(p.id)){ seen.add(p.id); plays.push(p); }
      plays.sort((a, b) => +a.sequenceNumber - +b.sequenceNumber);
      let last = g.kick;
      for (const p of plays){
        const t = Date.parse(p.wallclock) || last; last = Math.max(last, t);
        const per = p.period?.number || 1, [mm, ss] = String(p.clock?.displayValue || '15:00').split(':').map(Number);
        const done = per > 4 ? 1 : ((per - 1) * 15 + (15 - (mm + (ss || 0) / 60))) / 60;
        g.plays.push({t:last, done:Math.min(1, Math.max(0, done)), raw:p});
      }
      g.end = g.state === 'post' ? (g.plays.at(-1)?.t || g.kick) : null;
    }));
    const gameOf = {}; for (const c of cands) gameOf[c.pid] = games.find(g => g.teams.includes(c.team)) || null;

    // how far through its game a player is at time t (0 = not started, 1 = over)
    const progress = (g, t) => {
      if (!g || t < g.kick || !g.plays.length) return 0;
      if (g.end && t >= g.end) return 1;
      let lo = 0, hi = g.plays.length - 1, k = -1;
      while (lo <= hi){ const m = (lo + hi) >> 1; if (g.plays[m].t <= t){ k = m; lo = m + 1; } else hi = m - 1; }
      return k < 0 ? 0 : g.plays[k].done;
    };

    // events from every play
    const events = [];
    for (const g of games) for (const p of g.plays){
      const off = g.idTo[p.raw.start?.team?.id] || g.idTo[p.raw.team?.id]; if (!off) continue;
      const def = g.teams.find(t => t !== off);
      const ev = scorePlay(p.raw, off, def, cands.filter(c => g.teams.includes(c.team)), defPid, S);
      if (ev.length) events.push({t:p.t, game:g.name, play:p.raw.id, text:p.raw.text, items:ev});
    }
    // reconcile with Sleeper's real points
    const fromPlays = {}; for (const e of events) for (const i of e.items) fromPlays[i.pid] = (fromPlays[i.pid] || 0) + i.pts;
    for (const c of cands){
      const g = gameOf[c.pid]; if (!g || g.state === 'pre') continue;
      const diff = (actual[c.pid] || 0) - (fromPlays[c.pid] || 0);
      if (Math.abs(diff) < 0.05) continue;
      const t = g.end || g.plays.at(-1)?.t || g.kick;
      events.push({t:t + 1, game:g.name, play:'adj-' + c.pid, adjust:true, items:[{pid:c.pid, pts:diff, who:c.short,
        what:c.pos === 'DEF' ? 'points and yards allowed, bonuses' : g.end ? 'bonuses and stat corrections' : 'scoring not matched to a play yet'}]});
    }
    events.sort((a, b) => a.t - b.t);

    // the timeline: a point every 2 minutes while a relevant game is on, plus one after every scoring play
    const live = games.some(g => g.state === 'in');
    const started = games.filter(g => g.plays.length);
    const windows = [];
    for (const g of started.sort((a, b) => a.plays[0].t - b.plays[0].t)){
      const t0 = Math.min(g.kick, g.plays[0].t), t1 = g.end || Math.max(now, g.plays.at(-1).t);
      const w = windows.at(-1);
      if (w && t0 <= w.t1 + 20 * 6e4) w.t1 = Math.max(w.t1, t1); else windows.push({t0, t1});
    }
    const GAP = 25 * 6e4; let x = GAP;                         // compress the hours between game windows
    for (const w of windows){ w.x0 = x; w.x1 = x + (w.t1 - w.t0); x = w.x1 + GAP; }
    const xOf = t => { if (!windows.length || t < windows[0].t0) return 0;
      for (let i = 0; i < windows.length; i++){ const w = windows[i];
        if (t <= w.t1) return t < w.t0 ? w.x0 - GAP / 2 : w.x0 + (t - w.t0);
      } return windows.at(-1).x1; };

    const scored = {}, prob = t => {
      let m = 0, v = 0;
      for (const c of cands){
        const g = gameOf[c.pid], rem = g ? 1 - progress(g, t) : 0, pr = P[c.pid] || 0;
        const sd = (0.35 * pr + 1.5) * Math.sqrt(rem);
        m += (sideOf[c.pid] === 0 ? 1 : -1) * ((scored[c.pid] || 0) + pr * rem); v += pr || rem ? sd * sd : 0;
      }
      return v > 1e-9 ? Phi(m / Math.sqrt(v)) : m > 0 ? 1 : m < 0 ? 0 : 0.5;
    };
    const totals = () => [0, 1].map(k => cands.filter(c => sideOf[c.pid] === k).reduce((a, c) => a + (scored[c.pid] || 0), 0));
    const ticks = []; for (const w of windows) for (let t = w.t0; t <= w.t1; t += 2 * 6e4) ticks.push(t);
    const points = [{t:windows[0]?.t0 ?? now, x:0, p:prob(-Infinity), s:[0, 0], pre:true}];
    const swings = [];
    let ei = 0;
    const end = windows.length ? windows.at(-1).t1 : now;
    for (const t of [...ticks, end]){
      while (ei < events.length && events[ei].t <= t){
        const e = events[ei++], before = prob(e.t);
        const delta = [0, 0];
        for (const i of e.items){ scored[i.pid] = (scored[i.pid] || 0) + i.pts; delta[sideOf[i.pid]] += i.pts; }
        const after = prob(e.t);
        points.push({t:e.t, x:xOf(e.t), p:after, s:totals()});
        swings.push({t:e.t, x:xOf(e.t), game:e.game, before, after, delta, adjust:!!e.adjust,
          line:e.items.map(i => `${i.who}: ${i.what}`).join(' · '), items:e.items.map(i => ({...i, side:sideOf[i.pid]}))});
      }
      points.push({t, x:xOf(t), p:prob(t), s:totals()});
    }
    while (ei < events.length){ const e = events[ei++], before = prob(e.t);
      const delta = [0, 0]; for (const i of e.items){ scored[i.pid] = (scored[i.pid] || 0) + i.pts; delta[sideOf[i.pid]] += i.pts; }
      const after = prob(e.t); points.push({t:e.t, x:xOf(e.t), p:after, s:totals()});
      swings.push({t:e.t, x:xOf(e.t), game:e.game, before, after, delta, adjust:!!e.adjust,
        line:e.items.map(i => `${i.who}: ${i.what}`).join(' · '), items:e.items.map(i => ({...i, side:sideOf[i.pid]}))}); }
    points.sort((a, b) => a.x - b.x || a.t - b.t);
    const proj0 = [0, 1].map(k => cands.filter(c => sideOf[c.pid] === k).reduce((a, c) => a + (P[c.pid] || 0), 0));
    // what each side is still projected to add from here: each starter's projection times the share of his game left
    const remaining = [0, 1].map(k => cands.filter(c => sideOf[c.pid] === k).reduce((a, c) => { const g = gameOf[c.pid];
      return a + (P[c.pid] || 0) * (!g || g.state === 'post' ? 0 : 1 - progress(g, now)); }, 0));
    return {points, swings, windows, xmax:windows.length ? windows.at(-1).x1 : 1, live, now:points.at(-1).p, projected:proj0, remaining,
      games:games.map(g => ({name:g.name, state:g.state})), fromPlays, P};
  }

  // Every lineup's projected final, for the league median: points so far plus each starter's Sleeper projection
  // times the share of his game still to play (from the scoreboard's quarter and clock; no play-by-play needed).
  // lineups: [{pids, points}]
  async function finals({season, week, lineups, info, scoring:S, fetchJSON = getJSON}){
    const [board, proj] = await Promise.all([
      fetchJSON(`${ESPN}/scoreboard?dates=${season}&seasontype=2&week=${week}`),
      fetchJSON(`${SL}/projections/nfl/${season}/${week}?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF`).catch(() => []),
    ]);
    const left = {};   // NFL team -> share of its game still to play
    for (const ev of board.events || []){ const c = ev.competitions?.[0]; if (!c) continue;
      const st = c.status || {}, state = st.type?.state || 'pre', per = st.period || 1, clock = +st.clock || 0;
      const l = state === 'post' ? 0 : state === 'pre' ? 1 : per > 4 ? 0.02 : Math.max(0, Math.min(1, 1 - ((per - 1) * 900 + (900 - clock)) / 3600));
      for (const t of c.competitors) left[ab(t.team.abbreviation)] = l; }
    const byPid = {}; for (const r of proj || []) byPid[r.player_id] = r.stats;
    return lineups.map(L => (L.points || 0) + L.pids.filter(p => p && p !== '0').reduce((a, pid) => { const [, pos, team] = info(pid);
      const tm = pos === 'DEF' ? pid : team, l = tm && tm in left ? left[tm] : 0;
      return a + (byPid[pid] ? Math.max(0, projected(byPid[pid], pos, S)) : 0) * l; }, 0));
  }

  // Sleeper's projected points for the week, in this league's scoring: pid -> points, for the pids asked about
  async function projections({season, week, pids, info, scoring:S, fetchJSON = getJSON}){
    const want = new Set(pids), out = {};
    const proj = await fetchJSON(`${SL}/projections/nfl/${season}/${week}?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF`).catch(() => []);
    for (const r of proj || []) if (want.has(r.player_id)) out[r.player_id] = Math.max(0, projected(r.stats, info(r.player_id)[1], S));
    return out;
  }

  root.WP = {build, finals, projections, keysFor, scorePlay};
})(typeof window !== 'undefined' ? window : globalThis);
