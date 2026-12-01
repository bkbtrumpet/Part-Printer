/* Part Finder service worker: keeps the whole app on the device so it runs offline.
   When you change any app file, bump the version here (and in app.js) so devices update. */
const CACHE = 'part-finder-v2';
const FILES = [
  './', 'index.html', 'app.js', 'parts.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
  'vendor/pdf.min.js', 'vendor/pdf.worker.min.js', 'vendor/pdf-lib.min.js',
  'vendor/tesseract.min.js', 'vendor/worker.min.js',
  'vendor/tesseract-core-simd-lstm.wasm.js', 'vendor/tesseract-core-lstm.wasm.js',
  'vendor/eng.traineddata.gz',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE + '-tmp').then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(async () => {
      // Only publish the cache once every file is in, so "ready offline" is never half true.
      const tmp = await caches.open(CACHE + '-tmp');
      const real = await caches.open(CACHE);
      for (const req of await tmp.keys()) await real.put(req, await tmp.match(req));
      await caches.delete(CACHE + '-tmp');
    })
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  // Only remove Part Finder's own old copies. Other apps on the same github.io address keep theirs.
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((k) => k.startsWith('part-finder') && k !== CACHE)
    .map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  e.respondWith(
    caches.open(CACHE).then((cache) =>
      cache.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).catch(() =>
        e.request.mode === 'navigate' ? cache.match('index.html') : Response.error())))
  );
});
