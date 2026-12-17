// node pickem/tests/scoring.test.js — the scoring rules, plus a check that the 2026 archive still
// scores the same as the sheet everywhere except the differences already reported to the commish.
const assert = require('node:assert');
const path = require('node:path');
const S = require('../scoring.js');
let n = 0; const t = (name, f) => { f(); n++; };

const g = {away: 'NE', home: 'SEA', fav: 'SEA', line: 3.5, awayScore: 10, homeScore: 13};
t('favorite wins but doesn\'t cover', () => {
  assert.equal(S.scorePick('SEA -3.5', false, g).pts, 0);
  assert.equal(S.scorePick('NE +3.5', false, g).pts, 2);
  assert.equal(S.scorePick('SEA ML', false, g).pts, 1);
  assert.equal(S.scorePick('SEA', false, g).pts, 1);
  assert.equal(S.scorePick('NE ML', false, g).pts, 0);
});
t('mortal lock', () => {
  assert.equal(S.scorePick('NE +3.5', true, g).pts, 4);
  assert.equal(S.scorePick('SEA ML', true, g).pts, 2);
  assert.equal(S.scorePick('SEA -3.5', true, g).pts, -3);
  const upset = {...g, awayScore: 20};
  assert.equal(S.scorePick('NE', true, upset).pts, 6);
  assert.equal(S.scorePick('NE ML', false, upset).pts, 3);
  assert.equal(S.scorePick('NE +3.5', false, upset).pts, 2);   // a spread pick on a dog that wins outright is still a cover
});
t('no pick is an L, never a lock penalty', () => {
  assert.equal(S.scorePick('', false, g).pts, 0);
  assert.equal(S.scorePick('L', false, g).outcome, 'none');
  assert.equal(S.scorePick('L (Retire)', false, g).pts, 0);
});
t('typos and nicknames', () => {
  assert.equal(S.parsePick('ARZ +10.5', {away: 'ARI', home: 'LAC'}).team, 'ARI');
  assert.equal(S.parsePick('BLA -11.5', {away: 'TEN', home: 'BAL'}).team, 'BAL');
  assert.equal(S.parsePick('NYG+7.5', {away: 'NYG', home: 'SEA'}).kind, 'ats');
  assert.equal(S.parsePick('NE cover', g).kind, 'ats');
  assert.equal(S.parsePick('Was', {away: 'WAS', home: 'NYG'}).team, 'WAS');
  assert.equal(S.team('WSH'), 'WAS');
});
t('whole-number line can push', () => {
  assert.equal(S.scorePick('SEA -3', false, {...g, line: 3}).outcome, 'push');
});
t('pending until final', () => {
  assert.equal(S.scorePick('SEA -3.5', false, {...g, awayScore: null, homeScore: null}).outcome, 'pending');
});
t('2026 archive matches the sheet apart from the known differences', () => {
  const D = require(path.join(__dirname, '../data/2026.json'));
  const known = {'7:Jerry': 2, '8:Jonathan': -2, '8:Jerry': 4};   // app minus sheet
  for (const w of D.weeks){
    if (!w.games.length || w.games.some(x => x.awayScore == null)) continue;
    const sc = S.scoreWeek(w, D.names);
    for (const name of D.names){
      const diff = sc[name].total - (+w.sheet.total[name] || 0);
      assert.equal(diff, known[w.week + ':' + name] || 0, `week ${w.week} ${name}`);
    }
  }
});
console.log(`${n} scoring tests passed`);
