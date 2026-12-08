const scope = new URL(self.registration.scope);
const cachePrefix = 'crosssport-offline:' + scope.pathname + ':';
const cacheName = cachePrefix + 'v1';
const offlineUrl = new URL('offline.html', scope).href;

self.addEventListener('install', event => {
    event.waitUntil(caches.open(cacheName).then(cache => cache.add(new Request(offlineUrl, { cache: 'reload' }))));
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
    const { request } = event;
    if (request.mode !== 'navigate' || request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== scope.origin || ![scope.pathname, scope.pathname + 'index.html'].includes(url.pathname)) return;

    event.respondWith((async () => {
        try {
            return await fetch(request, { cache: 'no-store' });
        } catch {
            const cache = await caches.open(cacheName);
            return (await cache.match(offlineUrl)) || Response.error();
        }
    })());
});

