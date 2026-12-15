// NEXA AI MOBILE - minimal service worker (app shell cache).
const CACHE = 'nexa-shell-v14';
const SHELL = [
  '/', '/index.html', '/app.js', '/styles.css', '/manifest.webmanifest',
  '/assets/branding/icons/nexa-app-icon-192.png',
  '/assets/branding/icons/nexa-app-icon-512.png',
  '/assets/branding/logo/nexa-logo-256.png',
  '/assets/branding/splash/splash-bg.webp',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return; // never cache API
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match('/index.html')))
  );
});
