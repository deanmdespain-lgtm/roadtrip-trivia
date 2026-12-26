/* Saves every game, every question pack and party-game deck included, so it plays with no signal. */
const CACHE = "rtt-a770a8b1c6";
const SHELL = ["./", "index.html", "style.css", "app.js", "manifest.webmanifest", "icons/app.svg", "icons/app-180.png", "icons/app-512.png", "data/index.json"];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL.map(u => new Request(u, { cache: "reload" })));
    const index = await (await cache.match("data/index.json")).json();
    const files = index.categories.map(c => "data/" + c.id + ".json").concat((index.games || []).map(g => "data/games/" + g + ".json"), index.expert ? ["data/expert.json"] : []);
    await cache.addAll(files.map(u => new Request(u, { cache: "reload" })));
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
// The page: network first. Other app files: answer from cache at once, refresh it in the background so updates land on the next launch.
self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, { ignoreSearch: true });
    const isData = new URL(req.url).pathname.includes("/data/");
    const refresh = () => fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; });
    // The page itself: fresh from the network when there's signal (give up after 3 seconds), saved copy otherwise.
    // That way a phone never adds the home-screen icon from an out-of-date page.
    if (req.mode === "navigate") {
      try {
        return await Promise.race([refresh(), new Promise((_, no) => setTimeout(() => no(new Error("slow")), 3000))]);
      } catch (e) {
        return cached || (await cache.match("index.html")) || (await cache.match("./"));
      }
    }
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
