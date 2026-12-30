// Freewriting Studio: lets the app open without a connection.
// It always tries the internet first, so a new version shows up as soon as it is published.
var PREFIX = 'freewriting-studio-', CACHE = PREFIX + 'v10';
var FILES = ['./', 'index.html', 'style.css', 'ink.js', 'folder-save.js', 'app.js', 'exercises.js', 'manifest.json', 'icon-180.png', 'icon-512.png',
  'fonts/shippori-400-latin.woff2', 'fonts/shippori-500-latin.woff2', 'fonts/zen-400-latin.woff2', 'fonts/zen-500-latin.woff2'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(FILES.map(function (f) { return new Request(f, { cache: 'reload' }); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  // Other apps can share this address, so clear only this app's own old copies.
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf(PREFIX) === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
function saved(request) {
  return caches.open(CACHE).then(function (c) { return c.match(request, { ignoreSearch: true }); });
}
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(function (res) {
    // Keep only good answers: an error or sign-in page must never replace the saved app.
    if (!res.ok) return saved(e.request).then(function (hit) { return hit || res; });
    var copy = res.clone();
    e.waitUntil(caches.open(CACHE).then(function (c) { return c.put(e.request, copy); }));
    return res;
  }, function () { return saved(e.request).then(function (hit) { return hit || Response.error(); }); }));
});
