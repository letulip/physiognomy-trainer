'use strict';
/*
 * Service worker тренажёра «Физиогномика». Стратегия: cache-first + фоновое обновление.
 * Версия кеша зашита в имени CACHE – меняй при выкладке новой версии ассетов.
 */
const CACHE = 'physiognomy-v1.1.1';
const ASSETS = [
  './',
  './index.html',
  './css/app.css',
  './js/data.js',
  './js/srs.js',
  './js/store.js',
  './js/app.js',
  './manifest.json',
  './icons/favicon-32.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  // CacheStorage общий для всего origin letulip.github.io, где живут и другие приложения:
  // удаляем только свои старые кеши (по префиксу), чужие не трогаем.
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('physiognomy-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return; // не трогаем POST/PUT и т.п. – кешируем только чтение

  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached); // офлайн – отдаём то, что было в кеше (может быть undefined)

      return cached || network;
    })
  );
});
