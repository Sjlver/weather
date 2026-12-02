// Minimal service worker: makes the app installable on Android (Chrome's
// install criteria want a fetch handler) and keeps the last shell available
// offline. Strategy: network-first for same-origin requests, so an online
// load always gets the newest deployment; the cache is only a fallback.
// Forecast/geocoding requests go to open-meteo.com and are never intercepted.
const CACHE = "wn-shell-v2";
// Precached at install; anything else same-origin is cached as it is fetched.
// A module missing from this list only costs the offline fallback for pages
// not visited yet — but keep it in step with js/ anyway.
const SHELL = [
  "./",
  "historical.html",
  "seasonal.html",
  "css/style.css",
  "js/api.js",
  "js/charts.js",
  "js/forecast.js",
  "js/forecast-page.js",
  "js/historical.js",
  "js/historical-page.js",
  "js/page.js",
  "js/plus-codes.js",
  "js/seasonal.js",
  "js/seasonal-page.js",
  "js/stats.js",
  "js/time.js",
  "manifest.webmanifest",
  "fonts/inter-latin.woff2",
  "fonts/inter-latin-ext.woff2",
];

self.addEventListener("install", (ev) => {
  ev.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (ev) => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== "GET" || url.origin !== location.origin) return;
  ev.respondWith(
    fetch(ev.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(ev.request, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(ev.request, { ignoreSearch: ev.request.mode === "navigate" })
      )
  );
});
