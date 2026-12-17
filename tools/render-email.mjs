// Turns an email bundle (emails/<id>.json) into one HTML email per team.
// A bundle: {id, season, week, kind, test, subject, league:{title, intro, sections:[{heading, body}]},
//            teams:{<owner label>:{subject?, headline, sections:[{heading, body}]}}, written, by}
// Bodies are light markdown: paragraphs, - bullets, **bold**, *italic*, [text](url).

const APP = 'https://danroche97.github.io/Harvey-s-league/';
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inline = s => esc(s)
  .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" style="color:#7c3aed">$1</a>')
  .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\*([^*]+)\*/g, '<i>$1</i>');

export function md(text){
  const out = [];
  for (const block of String(text || '').trim().split(/\n\s*\n/)){
    const lines = block.split('\n');
    if (lines.every(l => /^\s*[-•]\s+/.test(l)))
      out.push('<ul style="margin:8px 0 12px;padding-left:20px">' + lines.map(l => `<li style="margin:4px 0">${inline(l.replace(/^\s*[-•]\s+/, ''))}</li>`).join('') + '</ul>');
    else out.push(`<p style="margin:0 0 12px">${inline(lines.join(' '))}</p>`);
  }
  return out.join('\n');
}

const section = (s, accent) => `
  <tr><td style="padding:4px 24px 8px">
    <h2 style="margin:16px 0 8px;font-size:18px;color:${accent}">${esc(s.heading)}</h2>
    <div style="font-size:15px;line-height:1.55;color:#1f2937">${md(s.body)}</div>
  </td></tr>`;

export function renderFor(bundle, owner){
  const mine = bundle.teams?.[owner];
  const subject = (mine?.subject || bundle.subject || `Harvey's League`).trim();
  const html = `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:16px 0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:#ffffff;border-radius:12px;overflow:hidden">
  <tr><td style="background:#111827;color:#fff;padding:20px 24px">
    <div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;opacity:.7">Harvey's League${bundle.week ? ` · Week ${bundle.week}` : ''}</div>
    <div style="font-size:22px;font-weight:700;margin-top:4px">${esc(bundle.league?.title || subject)}</div>
  </td></tr>
  ${mine ? `<tr><td style="padding:20px 24px 0">
    <div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#7c3aed;font-weight:700">Just for you, ${esc(owner)}</div>
    ${mine.headline ? `<div style="font-size:19px;font-weight:700;margin-top:4px;color:#111827">${esc(mine.headline)}</div>` : ''}
  </td></tr>
  ${(mine.sections || []).map(s => section(s, '#7c3aed')).join('')}
  <tr><td style="padding:8px 24px"><hr style="border:none;border-top:1px solid #e5e7eb"></td></tr>` : ''}
  ${bundle.league?.intro ? `<tr><td style="padding:12px 24px 0;font-size:15px;line-height:1.55;color:#1f2937">${md(bundle.league.intro)}</td></tr>` : ''}
  ${(bundle.league?.sections || []).map(s => section(s, '#111827')).join('')}
  <tr><td style="padding:16px 24px 24px;font-size:13px;color:#6b7280">
    Scores, standings, the cap and the trade blog live in <a href="${APP}" style="color:#7c3aed">the league app</a>.
    Written by Claude from Sleeper stats and NFL game recaps. Complaints go to the commish, who will ignore them.
  </td></tr>
</table></td></tr></table></body></html>`;
  const text = [bundle.league?.title, mine && `JUST FOR YOU, ${owner}`, mine?.headline, ...(mine?.sections || []).flatMap(s => [s.heading.toUpperCase(), s.body]),
    bundle.league?.intro, ...(bundle.league?.sections || []).flatMap(s => [s.heading.toUpperCase(), s.body]), APP].filter(Boolean).join('\n\n');
  return {subject, html, text};
}
