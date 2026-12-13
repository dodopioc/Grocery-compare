// Service worker : l'application fonctionne hors ligne une fois ouverte.
const VERSION = 'v4';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/db.js', 'js/parser.js', 'js/search.js', 'js/text.js', 'js/chart.js', 'js/ocr.js', 'js/ai.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];
// Module de lecture (≈ 30 Mo) : téléchargé une fois, puis disponible hors ligne
const OCR = [
  'js/paddle.js', 'js/verify.js', 'vendor/ort/ort.wasm.min.mjs', 'vendor/ort/ort-wasm-simd-threaded.mjs', 'vendor/ort/ort-wasm-simd-threaded.wasm',
  'vendor/paddleocr/det.onnx', 'vendor/paddleocr/rec.onnx', 'vendor/paddleocr/keys.txt',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open('shell-' + VERSION);
    await c.addAll(SHELL);
    // Module de lecture : préchargé en arrière-plan, sans bloquer l'installation
    caches.open('vendor-' + VERSION).then((v) => v.addAll(OCR)).catch(() => {});
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (!k.endsWith(VERSION)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const isVendor = url.pathname.includes('/vendor/');
  e.respondWith((async () => {
    const cacheName = (isVendor ? 'vendor-' : 'shell-') + VERSION;
    const cached = await caches.match(e.request, { ignoreSearch: true });
    if (cached && isVendor) return cached;
    try {
      // Réseau d'abord pour l'application (mises à jour), cache en secours hors ligne
      const res = await fetch(e.request);
      if (res.ok) (await caches.open(cacheName)).put(e.request, res.clone());
      return res;
    } catch (err) {
      if (cached) return cached;
      if (e.request.mode === 'navigate') return caches.match('index.html');
      throw err;
    }
  })());
});
