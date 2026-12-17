// Offline support for the pick 'em app. Bump VERSION when you change app files so phones pick up the update.
const VERSION = 'pk-v4';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'scoring.js', 'config.json', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(s => new Request(s, {cache: 'reload'})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('pk-') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

// Network first, falling back to the last copy when offline. Picks themselves (the Apps Script) are never cached.
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.hostname.endsWith('script.google.com') || u.hostname.endsWith('googleusercontent.com')) return;
  const ok = u.origin === location.origin || u.hostname === 'site.api.espn.com' || u.hostname.includes('fonts.g');
  if (!ok) return;
  e.respondWith(
    (u.origin === location.origin ? fetch(u.href, {cache: 'no-cache'}) : fetch(e.request)).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, {ignoreSearch: u.origin === location.origin}))
  );
});
