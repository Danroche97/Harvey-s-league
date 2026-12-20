// Share pages for Fake News stories: s/<story id>.html, one small page per story with the link-preview tags
// (headline, dek and picture) that text messages and chat apps read, which then sends the reader to #story-<id>
// in the app. Phones with the app installed (Android) open these links in it, since they're inside its scope.
// Run after adding a story: node tools/share-pages.mjs   (rewrites only pages that changed; 404.html covers any miss)
import fs from 'node:fs';
const ROOT = new URL('..', import.meta.url).pathname, CFG = JSON.parse(fs.readFileSync(ROOT + 'league.json', 'utf8'));
const SITE = (CFG.alerts?.subject || 'https://danroche97.github.io/Harvey-s-league/').replace(/\/?$/, '/');
const news = JSON.parse(fs.readFileSync(ROOT + 'data/news.json', 'utf8'));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
fs.mkdirSync(ROOT + 's', {recursive: true});
let wrote = 0;
for (const x of news.stories || []){
  if (!/^[\w-]+$/.test(x.id)) continue;
  const url = SITE + 's/' + x.id + '.html', img = x.art ? SITE + x.art : SITE + 'icons/icon-192.png';
  const title = x.title + ' · Harvey\'s League Fake News', desc = (x.dek || (x.body || [])[0] || '') + ' (Satire.)';
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Harvey's League">
<meta property="og:title" content="${esc(x.title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(img)}">
${x.art ? '<meta property="og:image:width" content="960"><meta property="og:image:height" content="540">\n' : ''}<meta name="twitter:card" content="${x.art ? 'summary_large_image' : 'summary'}">
<meta name="twitter:title" content="${esc(x.title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(img)}">
<link rel="manifest" href="../manifest.webmanifest">
<meta http-equiv="refresh" content="0; url=../#story-${x.id}">
<script>location.replace('../#story-${x.id}')</script>
</head><body style="font-family:system-ui,sans-serif;padding:24px">
<p><a href="../#story-${x.id}">${esc(x.title)}</a></p><p>Opening Harvey's League…</p>
</body></html>
`;
  const f = ROOT + 's/' + x.id + '.html';
  if (fs.existsSync(f) && fs.readFileSync(f, 'utf8') === html) continue;
  fs.writeFileSync(f, html); wrote++;
}
console.log(`share pages: ${wrote} written, ${(news.stories || []).length} stories`);
