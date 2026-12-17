// Reads the pick 'em Google Sheet (shared "anyone with the link can view") through its HTML view,
// keeping each cell's text, bold and fill colour (bold = mortal lock; colours = hand scoring).
const unesc = s => s.replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'")
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export const text = async u => { const r = await fetch(u); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.text(); };

export async function tabs(sheet){
  const home = await text(`https://docs.google.com/spreadsheets/d/${sheet}/htmlview`);
  const out = [...home.matchAll(/\{name: "([^"]*)"[^}]*?gid: "(\d+)"/g)].map(m => ({name: unesc(m[1]), gid: m[2]}));
  if (!out.length) throw new Error('No tabs found. Is the sheet shared as "anyone with the link can view"?');
  return out;
}

export function grid(html){
  const cls = {};
  for (const m of html.matchAll(/\.ritz \.waffle \.(s\d+)\{([^}]*)\}/g))
    cls[m[1]] = {b: /font-weight:bold/.test(m[2]), bg: (m[2].match(/background-color:(#[0-9a-f]{6})/i) || [])[1]};
  const rows = [], body = html.slice(html.indexOf('<tbody'));
  for (const r of body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)){
    const row = [];
    for (const c of r[1].matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)){
      const st = cls[(c[1].match(/class="(s\d+)/) || [])[1]] || {};
      const span = +((c[1].match(/colspan="(\d+)"/) || [])[1] || 1);
      const bold = st.b || /font-weight:\s*(bold|700)/.test(c[2]);
      row.push({v: unesc(c[2]), b: !!bold, bg: st.bg && st.bg.toLowerCase() !== '#ffffff' ? st.bg.toLowerCase() : null});
      for (let i = 1; i < span; i++) row.push({v: '', b: false, bg: null});
    }
    rows.push(row);
  }
  return rows;
}

export const tab = async (sheet, gid) => grid(await text(`https://docs.google.com/spreadsheets/d/${sheet}/htmlview/sheet?headers=false&gid=${gid}`));

const COLOR = {'#ff0000': 'dog', '#0000ff': 'ats', '#ffff00': 'fav'};

// A "Week N" tab → {names, games, picks, sheet}
export function readWeek(g){
  const hi = g.findIndex(r => r.filter(c => /^[A-Z][a-z]+$|^[A-Z]{2}$/.test(c.v)).length >= 5);
  const head = g[hi], cols = [];
  head.forEach((c, i) => { if (c.v && i > 4) cols.push([i, c.v]); });
  const end = g.findIndex(r => r.some(c => /points w\/o ml/i.test(c.v)));
  const games = [], picks = Object.fromEntries(cols.map(([, n]) => [n, []]));
  let date = '';
  for (let r = hi + 1; r < end; r++){
    const row = g[r] || [];
    const cell = i => row[i] || {v: ''};
    if (cell(0).v) date = cell(0).v;
    if (!cell(1).v || !cell(2).v || /^away$/i.test(cell(1).v)) continue;
    games.push({row: r + 1, date: cell(0).v || date, away: cell(1).v, home: cell(2).v, lineText: cell(3).v, sheetResult: cell(5).v});
    for (const [i, n] of cols) picks[n].push({text: cell(i).v, lock: cell(i).b && !!cell(i).v, mark: COLOR[cell(i).bg] || null});
  }
  const sum = label => {
    const r = g.find(rr => (rr[5]?.v || '').toLowerCase() === label);
    return r ? Object.fromEntries(cols.map(([i, n]) => [n, r[i]?.v ?? ''])) : {};
  };
  return {names: cols.map(c => c[1]), games, picks,
    sheet: {base: sum('points w/o ml'), lock: sum('mortal lock'), total: sum('total points'), lockYN: sum('ml y or n')}};
}
