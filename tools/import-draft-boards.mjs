// Reads the commish's draft board sheet and writes data/draft-boards.json.
// Each tab named like "2025 Final" or "2026 Draft" holds two grids:
//   1. Round rows x 10 pick columns, in pick order. A cell is a player's name, or a team name
//      (the pick's owner, when no player was filled in).
//   2. One column per team, listing the overall pick numbers that team used.
// Draft order: rounds 1-2 go lottery winners (1-3), the other lottery teams by odds (4-6), then the
// 3rd place game winner, its loser, the runner-up and the champion (7-10). From round 3 it snakes on
// lottery odds alone (round 3 runs backwards, so the best odds pick last in 3 and first in 4).
// Run: NODE_USE_ENV_PROXY=1 node tools/import-draft-boards.mjs [sheetId]
import fs from 'node:fs';

const SHEET = process.argv[2] || JSON.parse(fs.readFileSync(new URL('../league.json', import.meta.url))).draftBoardSheet;
if (!SHEET) throw new Error('No sheet id. Pass one, or set draftBoardSheet in league.json.');
const base = `https://docs.google.com/spreadsheets/d/${SHEET}/htmlview`;
const text = async u => { const r = await fetch(u); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.text(); };
const unesc = s => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').trim();

const index = await text(base);
const tabs = [...index.matchAll(/\{name: "([^"]*)"[^}]*?gid: "(\d+)"/g)].map(m => ({name:m[1], gid:m[2], season:+(m[1].match(/\b(20\d\d)\b/) || [])[1]})).filter(t => t.season);

const out = {sheet:SHEET, imported:new Date().toISOString().slice(0, 10), seasons:{}};
for (const t of tabs){
  const html = await text(`${base}/sheet?headers=false&gid=${t.gid}`);
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(r => [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => unesc(c[1])))
    .filter(r => r.some(Boolean));
  let i = rows.findIndex(r => /round/i.test(r[0])) + 1;
  const board = [];
  while (i < rows.length && /^\d+$/.test(rows[i][0])) board.push(rows[i++].slice(1, 11));
  const teams = rows[i++].slice(1, 11);
  const teamOf = {};
  for (; i < rows.length; i++) rows[i].slice(1, 11).forEach((c, k) => { if (/^\d+$/.test(c)) teamOf[+c] = teams[k]; });
  const label = new Set(teams.map(x => x.toLowerCase()));
  const isTeam = c => label.has(c.toLowerCase().replace(/\s*\(.*$/, '').replace(/\s+[ib]$/i, '').trim()) || /^mike\b/i.test(c);
  const slots = [];
  board.forEach((row, r) => row.forEach((c, s) => {
    const no = r * 10 + s + 1;
    const player = c && !isTeam(c) ? c : null;
    if (!teamOf[no] && !player) return;   // pick not used
    slots.push({no, round:r + 1, slot:s + 1, team:teamOf[no] || null, player});
  }));
  // every cell as written, for the pick's original owner: "Paul(via Nick)" was Nick's pick.
  // A team name with no player is a pick that was skipped (the team's roster was already full).
  const cells = board.flatMap((row, r) => row.map((c, s) => ({no:r * 10 + s + 1, text:c}))).filter(c => c.text);
  out.seasons[t.season] = {tab:t.name, teams, slots, cells};
  console.log(`${t.name}: ${slots.length} picks, ${slots.filter(s => s.player).length} with names`);
}
fs.writeFileSync(new URL('../data/draft-boards.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
