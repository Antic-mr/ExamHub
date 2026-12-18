// ExamHub Service Worker - offline shell caching
const CACHE_NAME = "examhub-cache-v36";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./css/app.css",
  "./js/jalali.js",
  "./js/datepick.js", "./js/list.js", "./js/scores.js",
  "./js/contacts.js", "./js/quickadd.js",
  "./js/app.js",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Network-first for same-origin navigations/assets, falling back to cache (offline).
// CDN requests (SheetJS) are left to the network; if offline, export-to-Excel will fail gracefully.
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // cache:"no-cache" bypasses the browser HTTP cache (GitHub Pages sends max-age=600),
  // so a new deploy shows up on the next open instead of up to 10 minutes later.
  const fresh = req.mode === "navigate"
    ? fetch(req.url, { cache: "no-cache", credentials: "same-origin" })
    : fetch(new Request(req, { cache: "no-cache" }));
  event.respondWith(
    fresh
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match("./index.html")))
  );
});

// tapping the reminder notification opens (or focuses) the app
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) if ("focus" in c) return c.focus();
      return self.clients.openWindow("./");
    })
  );
});
