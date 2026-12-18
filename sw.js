'use strict';

// Increment the shell version when shipping a new set of assets.
const cachePrefix = 'little-bear:app:' + self.registration.scope + ':';
const cacheName = cachePrefix + 'v1';
const assets = [
  './index.html',
  './cloud-config.js?v=c142c3b8e7f6',
  './family.js?v=92214d3a91e4',
  './install.js?v=b338e11cce91',
  './app.webmanifest',
  './bear-180.png',
  './bear-192.png',
  './bear-512.png'
];
const home = self.registration.scope;
const index = new URL('./index.html', home).href;
const files = new Set(assets.map(path => new URL(path, home).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll([...files].map(url => new Request(url, {cache: 'reload', credentials: 'omit'})))
  ));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('Authorization')) return;
  const url = new URL(request.url);
  const navigation = request.mode === 'navigate' && (url.origin + url.pathname === home ||
    url.origin + url.pathname === index);
  if (!navigation && !files.has(url.href)) return;
  // Only the public shell is cached. Invitation fragments never enter cache keys.
  const key = navigation ? index : url.href;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(key) || fetch(request);
  })());
});
