/* Draft lottery: the ping-pong ball machine.
   Each lottery team owns as many numbered balls as it has chances (75 in all), numbered in odds order.
   A pick is one ball drawn from the teams still in it; the team that wins a pick is out of the next draws.
   The draw itself happens once, in the Apps Script (or here, for the commish's practice run). The animation
   replays it: the physics run on a fixed 300x300 board at 60 steps a second from a stored seed, using only
   + - * / and sqrt (exact in every browser), so every phone shows the same tumbling, and at each draw the
   stored ball rises up the chute. */
(function (root) {
  const COLORS = [['#f2b705', '#1c1c1c'], ['#e4572e', '#fff'], ['#2f6fd6', '#fff'], ['#1f9d62', '#fff'], ['#8e54d9', '#fff'], ['#d6407f', '#fff'], ['#5b6b75', '#fff'], ['#b07d2a', '#fff']];
  const rng = seed => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
  // teams: [{chances}] in odds order → balls [{no, team}]
  const balls = teams => { let n = 0; return teams.flatMap((t, i) => Array.from({length: t.chances}, () => ({no: ++n, team: i}))); };
  const ranges = teams => { let n = 0; return teams.map(t => [n + 1, n += t.chances]); };
  // the same draw the Apps Script does: one ball from the teams still in it, per pick
  function draw(teams, picks, rand = Math.random){
    const B = balls(teams), out = [], gone = new Set();
    for (let k = 0; k < Math.min(picks, teams.length); k++){
      const left = B.filter(b => !gone.has(b.team)), b = left[Math.floor(rand() * left.length)];
      out.push({pick: k + 1, ball: b.no, team: b.team}); gone.add(b.team);
    }
    return out;
  }

  const CX = 150, CY = 168, R = 118, BR = 8.4, TOP = CY - R;
  const MIX0 = 240, RISE = 96, HOLD = 40, FADE = 44, MIX = 150, TAIL = 60;   // steps (60 = 1 second)
  const ease = t => t < .5 ? 2 * t * t : 1 - (2 - 2 * t) * (2 - 2 * t) / 2;

  /* play(canvas, {teams, draws, seed}, {onPick(i), onDone()}) → {skip(), stop()} */
  function play(canvas, res, hooks = {}){
    const rand = rng(res.seed || 1), spots = [];
    for (let y = CY + R - BR - 2, row = 0; spots.length < 90; y -= BR * 1.8, row++)      // settled in rows at the bottom
      for (let x = CX - R + BR + (row % 2) * BR; x < CX + R; x += BR * 2.05)
        if (Math.sqrt((x - CX) * (x - CX) + (y - CY) * (y - CY)) < R - BR - 1) spots.push([x, y]);
    const B = balls(res.teams).map((b, i) => ({...b, x: spots[i][0], y: spots[i][1], vx: 0, vy: 0, a: 1, live: true, held: false}));
    const byNo = Object.fromEntries(B.map(b => [b.no, b]));
    const ev = []; let s = MIX0;                                  // the timeline, in steps
    for (const [i, d] of res.draws.entries()){
      ev.push({at: s, i, d, kind: 'pick'}, {at: s + RISE, i, d, kind: 'show'}, {at: s + RISE + HOLD, i, d, kind: 'fade'});
      s += RISE + HOLD + FADE + MIX;
    }
    const END = s - MIX + TAIL;
    let step = 0, start = null, raf = 0, done = false, flying = null, fading = null, top = null, shown = 0;
    const ctx = canvas.getContext('2d');

    function physics(){
      for (const b of B){ if (!b.live || b.held) continue;
        b.vy += 0.16;
        if (b.y > CY - 10 && rand() < 0.07){ b.vy -= 1.6 + rand() * 2.2; b.vx += (rand() - 0.5) * 2.6; }   // the air jets
        b.vx *= 0.996; b.vy *= 0.996;
        const sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy); if (sp > 7){ b.vx *= 7 / sp; b.vy *= 7 / sp; }
        b.x += b.vx; b.y += b.vy; }
      for (let i = 0; i < B.length; i++){ const p = B[i]; if (!p.live || p.held) continue;
        for (let j = i + 1; j < B.length; j++){ const q = B[j]; if (!q.live || q.held) continue;
          const dx = q.x - p.x, dy = q.y - p.y, d2 = dx * dx + dy * dy; if (d2 >= 4 * BR * BR || d2 === 0) continue;
          const d = Math.sqrt(d2), nx = dx / d, ny = dy / d, over = (2 * BR - d) / 2;
          p.x -= nx * over; p.y -= ny * over; q.x += nx * over; q.y += ny * over;
          const rel = (q.vx - p.vx) * nx + (q.vy - p.vy) * ny;
          if (rel < 0){ const k = rel * 0.92; p.vx += k * nx; p.vy += k * ny; q.vx -= k * nx; q.vy -= k * ny; } } }
      for (const b of B){ if (!b.live || b.held) continue;
        const dx = b.x - CX, dy = b.y - CY, d = Math.sqrt(dx * dx + dy * dy), lim = R - BR;
        if (d > lim){ const nx = dx / d, ny = dy / d; b.x = CX + nx * lim; b.y = CY + ny * lim;
          const vn = b.vx * nx + b.vy * ny; if (vn > 0){ b.vx -= 1.82 * vn * nx; b.vy -= 1.82 * vn * ny; } } }
    }
    function tick(){
      for (const e of ev) if (e.at === step){
        if (e.kind === 'pick'){ top = null; const b = byNo[e.d.ball]; b.held = true; flying = {b, x0: b.x, y0: b.y, t0: step}; }
        if (e.kind === 'show'){ top = {b: flying.b, t0: step}; flying = null; shown = e.i + 1; hooks.onPick && hooks.onPick(e.i); }
        if (e.kind === 'fade') fading = {team: e.d.team, t0: step};
      }
      if (fading){ const f = (step - fading.t0) / FADE;
        for (const b of B) if (b.team === fading.team && b.live && !b.held) b.a = Math.max(0, 1 - f);
        if (f >= 1){ for (const b of B) if (b.team === fading.team && !b.held) b.live = false; fading = null; } }
      physics(); step++;
    }
    function ballAt(b, x, y, r, glow){
      const [fill, ink] = COLORS[b.team % COLORS.length];
      ctx.globalAlpha = b.a;
      if (glow){ ctx.shadowColor = fill; ctx.shadowBlur = 14; }
      const g = ctx.createRadialGradient(x - r * .35, y - r * .4, r * .15, x, y, r);
      g.addColorStop(0, 'rgba(255,255,255,.85)'); g.addColorStop(.4, fill); g.addColorStop(1, fill);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
      ctx.fillStyle = ink; ctx.font = `700 ${Math.round(r * 0.95)}px system-ui,sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(b.no, x, y + .5); ctx.globalAlpha = 1;
    }
    function paint(){
      const W = canvas.clientWidth || 300, dpr = window.devicePixelRatio || 1, px = Math.round(W * dpr);
      if (canvas.width !== px){ canvas.width = px; canvas.height = px; }
      const k = px / 300, line = getComputedStyle(canvas).getPropertyValue('--line').trim() || '#999';
      ctx.setTransform(k, 0, 0, k, 0, 0); ctx.clearRect(0, 0, 300, 300);
      ctx.fillStyle = 'rgba(127,160,140,.10)'; ctx.strokeStyle = line; ctx.lineWidth = 2;          // the chute
      ctx.fillRect(CX - 14, 6, 28, TOP - 4); ctx.strokeRect(CX - 14, 6, 28, TOP - 4);
      const g = ctx.createRadialGradient(CX - 40, CY - 50, 10, CX, CY, R);                         // the drum
      g.addColorStop(0, 'rgba(255,255,255,.16)'); g.addColorStop(1, 'rgba(127,160,140,.08)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(CX, CY, R, 0, 7); ctx.fill(); ctx.stroke();
      for (const b of B) if (b.live && !b.held) ballAt(b, b.x, b.y, BR);
      ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(CX, CY, R - 9, 3.6, 4.4); ctx.stroke();
      if (flying){ const t = ease(Math.min(1, (step - flying.t0) / RISE)), b = flying.b, mid = .55;
        // across to the mouth of the chute, then up it
        const x = t < mid ? flying.x0 + (CX - flying.x0) * (t / mid) : CX;
        const y = t < mid ? flying.y0 + (TOP + BR - flying.y0) * (t / mid) : TOP + BR - (TOP + BR - 28) * ((t - mid) / (1 - mid));
        ballAt(b, x, y, BR * (1 + .45 * t), true); }
      if (top){ const t = Math.min(1, (step - top.t0) / 20); ballAt(top.b, CX, 28, BR * 1.45 * (1 + .1 * Math.sin(t * Math.PI)), true); }
    }
    function frame(now){
      if (done) return;
      if (start == null) start = now;
      const want = Math.min(END, Math.floor((now - start) * 60 / 1000));
      let n = 0; while (step < want && n++ < 900) tick();
      paint();
      if (step >= END){ done = true; hooks.onDone && hooks.onDone(); return; }
      raf = requestAnimationFrame(frame);
    }
    paint(); raf = requestAnimationFrame(frame);
    return {
      stop(){ done = true; cancelAnimationFrame(raf); },
      skip(){ if (done) return; done = true; cancelAnimationFrame(raf);
        for (let i = shown; i < res.draws.length; i++) hooks.onPick && hooks.onPick(i);
        hooks.onDone && hooks.onDone(); }
    };
  }
  root.Lottery = {COLORS, rng, balls, ranges, draw, play};
})(typeof window !== 'undefined' ? window : globalThis);
