// Приложение CRM: оболочка страницы работает быстро, данные всегда свежие с сервера
const C = 'potolki-v109';
const SHELL = ['./', './index.html', './app.html', './i18n.js', './manifest.webmanifest', './icon-192.png', './icon-512.png', './favicon.png', './xlsx.mini.min.js', './ogg-opus-decoder.min.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // API и чужие сайты не кэшируем
  // сначала сеть (чтобы обновления приходили сразу), без сети — из кэша
  e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request).then(r => r || caches.match('./index.html'))));
});
