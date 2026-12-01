// Uygulama dosyalarını telefona kaydeder; tarlada internet olmasa da açılır.
const CACHE = "tarla-rehberi-v18";
const TILES = "tarla-karolar-v1";   // uydu ve yükseklik karoları (bir kez inince internetsiz de görünür)
const FILES = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./view3d.js", "./three.module.min.js", "./cizim-pulluk.webp", "./cizim-diskaro.webp", "./cizim-mibzer.webp", "./cizim-kultivator.webp", "./cizim-ilac.webp", "./cizim-doner.webp", "./cizim-diskpulluk.webp", "./cizim-cizel.webp", "./cizim-rotovator.webp", "./cizim-yayli.webp", "./cizim-merdane.webp", "./cizim-hassas.webp", "./cizim-gubre.webp", "./cizim-cayir.webp", "./cizim-tirmik.webp", "./cizim-aracapa.webp"];
const TILE_HOSTS = ["server.arcgisonline.com", "s3.amazonaws.com"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== TILES).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (TILE_HOSTS.includes(url.hostname)) {
    // karolar değişmez: önce telefondaki kopya
    e.respondWith(caches.open(TILES).then(c => c.match(e.request).then(hit => hit || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }))));
    return;
  }
  if (url.origin !== location.origin) return; // TKGM, hava, borsa doğrudan internetten
  e.respondWith(
    fetch(e.request, { cache: "no-cache" }).then(r => { // tarayıcı önbelleğini atla: yeni sürüm hemen gelsin
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match("./index.html")))
  );
});
