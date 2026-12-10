const CACHE = "absurd-workbench-v4";
const FILES = ["./", "index.html", "sync.js", "config.js", "supabase.js", "manifest.webmanifest", "favicon.png", "icon-maskable-512.png", "icon-192.png", "icon-512.png", "icon-180.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
// 先拿網路上的新版，離線時用快取
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || e.request.url.includes(".supabase.co")) return;
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok && (new URL(e.request.url).origin === location.origin || e.request.url.includes("fonts.g") || e.request.url.includes("cdn.jsdelivr.net"))) {
        const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match("index.html")))
  );
});
