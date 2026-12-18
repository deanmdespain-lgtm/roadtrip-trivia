/* Saves the whole game, every question pack included, so it plays with no signal. */
const CACHE = "rtt-781fbbffb2";
const SHELL = ["./", "index.html", "style.css", "app.js", "manifest.webmanifest", "icons/icon.svg", "icons/icon-180.png", "icons/icon-512.png", "data/index.json"];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL.map(u => new Request(u, { cache: "reload" })));
    const index = await (await cache.match("data/index.json")).json();
    await cache.addAll(index.categories.map(c => new Request("data/" + c.id + ".json", { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// Question packs: cache first. tools/build_data.py stamps CACHE with a hash of the data, so new questions arrive as one update.
// App files: answer from cache at once, refresh it in the background so updates land on the next launch.
self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, { ignoreSearch: true });
    const isData = new URL(req.url).pathname.includes("/data/");
    const refresh = () => fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; });
    if (cached) {
      if (!isData) event.waitUntil(refresh().catch(() => {}));
      return cached;
    }
    try { return await refresh(); }
    catch (e) {
      if (req.mode === "navigate") return cache.match("index.html");
      throw e;
    }
  })());
});
