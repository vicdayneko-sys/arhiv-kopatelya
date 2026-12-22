const CACHE = "arhiv-kopatelya-club-v13";
const FILES = ["./", "./manifest.webmanifest", "./ai-config.js", "../icon.svg"];
self.addEventListener("install", event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES))));
self.addEventListener("activate", event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))));
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const allowed = ["/arhiv-kopatelya/club/", "/arhiv-kopatelya/club/manifest.webmanifest", "/arhiv-kopatelya/club/ai-config.js", "/arhiv-kopatelya/icon.svg"];
  if (!allowed.includes(url.pathname)) return;
  event.respondWith(caches.match(request).then(cached => cached || fetch(request).then(response => {
    if (response.ok) caches.open(CACHE).then(cache => cache.put(request, response.clone()));
    return response;
  })));
});