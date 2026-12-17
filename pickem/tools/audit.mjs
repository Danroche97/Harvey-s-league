#!/usr/bin/env node
// Checks the sheet's hand scoring against the app's scoring from ESPN final scores.
//   node pickem/tools/audit.mjs [--season 2026] [--colors]
// Lists: results typed differently from ESPN, lines that end in a whole number (pushes possible),
// picks the scorer can't read, weeks with more than one mortal lock, and every weekly total that differs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import S from '../scoring.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const D = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', `${opt('--season') || CFG.season}.json`), 'utf8'));
const num = v => v === '' || v == null ? 0 : +v;
const issues = [], tot = Object.fromEntries(D.names.map(n => [n, {app: 0, sheet: 0}]));
const say = (w, s) => issues.push(`Wk ${w}: ${s}`);

for (const wk of D.weeks){
  if (!wk.games.length) continue;
  const final = wk.games.every(g => g.awayScore != null);
  wk.games.forEach(g => {
    if (g.awayScore == null) return;
    const [a, b] = [g.awayScore, g.homeScore].sort((x, y) => y - x);
    const win = g.awayScore > g.homeScore ? g.away : g.home;
    const m = g.sheetResult.match(/(\d+)\s*-\s*(\d+)\s*([A-Za-z]+)?/);
    if (!m || +m[1] !== a || +m[2] !== b || (m[3] && S.team(m[3]) !== win && a !== b))
      say(wk.week, `${g.away} @ ${g.home} result typed "${g.sheetResult}", ESPN has ${g.away} ${g.awayScore}-${g.homeScore} ${g.home}`);
    if (g.line % 1 === 0) say(wk.week, `${g.away} @ ${g.home} line "${g.lineText}" is a whole number`);
  });
  const sc = S.scoreWeek(wk, D.names);
  for (const n of D.names){
    const r = sc[n], cells = wk.picks[n];
    if (r.locks > 1) say(wk.week, `${n} has ${r.locks} bold (mortal lock) picks: ${cells.filter(c => c.lock).map(c => c.text).join(', ')}`);
    cells.forEach((c, i) => {
      const g = wk.games[i], res = r.results[i];
      if (res.pick && (!res.pick.team || ![g.away, g.home].includes(res.pick.team))) say(wk.week, `${n}'s pick "${c.text}" in ${g.away} @ ${g.home} doesn't name either team`);
      if (res.pick?.kind === 'ats' && g.fav){
        const sgn = c.text.match(/([+-])\s*\d/);
        const want = res.pick.team === g.fav ? '-' : '+';
        if (sgn && sgn[1] !== want) say(wk.week, `${n}'s pick "${c.text}" has the wrong sign (line is ${g.lineText})`);
      }
      if (args.includes('--colors') && final && !c.lock){
        const want = ['dog', 'ats', 'fav'].includes(res.outcome) ? res.outcome : null;
        if ((c.mark || null) !== want) say(wk.week, `${n} ${g.away}@${g.home} "${c.text}": coloured ${c.mark || 'none'}, should be ${want || 'none'}`);
      }
    });
    const sb = num(wk.sheet.base[n]), sl = num(wk.sheet.lock[n]), st = num(wk.sheet.total[n]);
    if (sb + sl !== st) say(wk.week, `${n}: sheet's Points W/o ML ${sb} + Mortal Lock ${sl} ≠ Total ${st}`);
    if (!final) continue;
    tot[n].app += r.total; tot[n].sheet += st;
    if (r.base !== sb || r.lockPts !== sl){
      const why = [];
      r.results.forEach((res, i) => {
        const c = cells[i]; if (c.lock) return;
        const sheetPts = {dog: 3, ats: 2, fav: 1}[c.mark] || 0;
        if (sheetPts !== res.pts) why.push(`"${c.text}" ${wk.games[i].away}@${wk.games[i].home} = ${res.pts} (coloured ${c.mark || 'none'} = ${sheetPts})`);
      });
      say(wk.week, `${n}: sheet ${sb}+${sl}=${st}, app ${r.base}+${r.lockPts}=${r.total}` +
        (r.lockPts !== sl ? ` · lock ${r.lock ? `"${cells[r.lock.game].text}" ${r.lock.outcome}` : 'none'}` : '') + (why.length ? ` · ${why.join('; ')}` : ''));
    }
  }
  // weekly total on Standings tab
  const sw = D.standings?.weekly?.[wk.week];
  if (sw && final) for (const n of D.names) if (num(sw[n]) !== num(wk.sheet.total[n])) say(wk.week, `${n}: Standings tab says ${sw[n]}, week tab says ${wk.sheet.total[n]}`);
}
console.log(issues.join('\n') || 'No differences.');
console.log('\nSeason (final weeks):', D.names.map(n => `${n} app ${tot[n].app} / sheet ${tot[n].sheet}`).join(' · '));
if (D.standings?.total) console.log('Standings tab total:', D.names.map(n => `${n} ${D.standings.total[n]}`).join(' · '));
