// Shared by cap-snapshot.mjs (daily, from Sleeper) and import-cap-sheet.mjs (old sheet copies).
// data/cap-history/<season>.json = {season, snapshots:{<phase>:{asOf, source, limit, teams:[...]}}}
//   team: {uid, tab, used, over, players:[[pid, name, pos, yearsLeft, extended, onIR]], dead:[[pid, name, years]]}
// data/cap-history/index.json = {seasons:{<season>:[phases saved, in order]}}
import fs from 'node:fs';
import path from 'node:path';

export const PHASES = ['predraft', 'postdraft', ...Array.from({length:17}, (_, i) => 'w' + (i + 1))];

export function saveSnapshot(root, season, phase, snap, {force = false, onlyIfMissing = false} = {}){
  const dir = path.join(root, 'data', 'cap-history'), file = path.join(dir, `${season}.json`);
  fs.mkdirSync(dir, {recursive:true});
  const doc = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {season, snapshots:{}};
  const have = doc.snapshots[phase];
  const later = PHASES.slice(PHASES.indexOf(phase) + 1).find(p => doc.snapshots[p]);
  if (!force){
    if (have && onlyIfMissing) return `${season} ${phase}: already saved, left alone.`;
    if (have?.source === 'sheet' && snap.source !== 'sheet') return `${season} ${phase}: imported from a sheet copy, left alone.`;
    if (later) return `${season} ${phase}: ${later} is already saved, so ${phase} is final. Left alone.`;
  }
  doc.snapshots[phase] = snap;
  doc.snapshots = Object.fromEntries(PHASES.filter(p => doc.snapshots[p]).map(p => [p, doc.snapshots[p]]));
  fs.writeFileSync(file, JSON.stringify(doc) + '\n');
  // index for the app
  const idx = {seasons:{}};
  for (const f of fs.readdirSync(dir).filter(f => /^\d{4}\.json$/.test(f)).sort()){
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    idx.seasons[d.season] = Object.keys(d.snapshots);
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(idx, null, 1) + '\n');
  const used = snap.teams.map(t => `${t.tab} ${t.used}`).join(', ');
  return `${season} ${phase}: saved (${snap.source}). ${used}`;
}
