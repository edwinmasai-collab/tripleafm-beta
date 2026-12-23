// Triple A FM — service worker v7: app shell offline; live stream always from the network;
// intro/waves videos are kept after the first full download so the app opens fast next time.
const CACHE = "tripleafm-v7";
const MEDIA = "tripleafm-media-v7";
const SHELL = ["./", "index.html", "manifest.json", "icon-192.png", "icon-512.png", "icon-maskable-192.png", "icon-maskable-512.png", "lame.min.js",
  "rec_wide.jpg", "rec_sq.jpg", "clock.webp", "rk_mic.jpg", "ic_waves.jpg", "ic_vocal.jpg", "ic_podcast.jpg",
  "ic_voice.jpg", "ic_insta.jpg", "ic_book.jpg", "intro_p_poster.jpg", "intro_l_poster.jpg"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== MEDIA).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

async function videoResponse(req) {
  const url = new URL(req.url); url.search = "";
  const cache = await caches.open(MEDIA);
  const hit = await cache.match(url.href);
  if (!hit) {
    // first time: play from the network, and keep a full copy in the background
    fetch(url.href).then(r => { if (r.status === 200) cache.put(url.href, r); }).catch(() => {});
    return fetch(req);
  }
  const range = req.headers.get("range");
  if (!range) return hit;
  const blob = await hit.blob();
  const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
  const start = m[1] ? +m[1] : 0, end = m[2] ? Math.min(+m[2], blob.size - 1) : blob.size - 1;
  return new Response(blob.slice(start, end + 1), { status: 206, headers: {
    "Content-Type": "video/mp4", "Content-Length": String(end - start + 1),
    "Content-Range": `bytes ${start}-${end}/${blob.size}`, "Accept-Ranges": "bytes" } });
}

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== "GET") return; // stream & external: network only
  if (/\.mp4$/.test(url.pathname)) { e.respondWith(videoResponse(e.request).catch(() => fetch(e.request))); return; }
  e.respondWith(
    fetch(e.request).then(r => { if (r.status === 200) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; })
      .catch(() => caches.match(e.request).then(r => r || caches.match("index.html")))
  );
});
