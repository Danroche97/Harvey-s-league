// Offline support. Bump VERSION when you change app files so phones pick up the update.
const VERSION = 'v55';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'cap.js', 'winprob.js', 'lottery.js', 'contracts.json', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'data/history.json', 'data/trade-blog.json', 'data/news.json', 'data/nicknames.json', 'data/power-rankings.json'];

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

// Game-day alerts (tools/alerts.mjs) and new Fake News stories (tools/news-alert.mjs). Tapping one opens the app where it points.
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = {body: e.data && e.data.text()}; }
  e.waitUntil(self.registration.showNotification(d.title || "Harvey's League", {
    body: d.body || '', tag: d.tag, renotify: true, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', image: d.image, data: {url: d.url || '#matchups'}}));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL('./' + (e.notification.data?.url || ''), self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(list => {
    const c = list.find(w => w.url.startsWith(self.registration.scope));
    return c ? c.navigate(url).then(w => (w || c).focus()) : self.clients.openWindow(url);
  }));
});
