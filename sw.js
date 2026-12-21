// Triple A FM — service worker: keeps the app shell offline; the live stream always goes to the network.
const CACHE = "tripleafm-v7";
const SHELL = ["./", "index.html", "manifest.json", "icon-192.png", "icon-512.png",
  "rec_wide.jpg", "rec_sq.jpg", "clock.webp", "ic_waves.jpg", "ic_vocal.jpg", "ic_podcast.jpg", "ic_voice.jpg", "ic_insta.jpg", "ic_book.jpg", "intro_p_poster.jpg", "intro_l_poster.jpg"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== "GET") return; // stream & external: network only
  e.respondWith(
    fetch(e.request).then(r => { if (r.status === 200 && !/\.mp4$/.test(url.pathname)) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; })
      .catch(() => caches.match(e.request).then(r => r || caches.match("index.html")))
  );
});
