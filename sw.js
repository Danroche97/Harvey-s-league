// Offline support. Bump VERSION when you change app files so phones pick up the update.
const VERSION = 'v20';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'cap.js', 'winprob.js', 'contracts.json', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'data/history.json', 'data/trade-blog.json'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(s => new Request(s, {cache:'reload'})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

// Network first (fresh scores, fresh rules), fall back to the last copy when offline.
// The app's own files skip the browser's 10-minute cache, so a new version shows on the next refresh.
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.pathname.endsWith('/players/nfl')) return; // big file; the app caches a slim copy itself
  const ok = u.origin === location.origin || u.hostname === 'api.sleeper.app' || u.hostname.endsWith('sleepercdn.com') || u.hostname.includes('fonts.g') || u.hostname === 'docs.google.com';
  if (!ok) return;
  e.respondWith(
    (u.origin === location.origin ? fetch(u.href, {cache:'no-cache'}) : fetch(e.request)).then(r => {
      if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: u.origin === location.origin }))
  );
});
