// Cache only public application files; Google requests and user data remain untouched.
const CACHE_PREFIX = "matavun-obracun-shell-";
const CACHE = CACHE_PREFIX + "1";
const ROOT = new URL("./", self.location.href);
const SHELL = ROOT.href;
const STATIC = ["manifest.webmanifest", "icon-48.png", "icon-192.png", "icon-512.png"]
  .map(path => new URL(path, ROOT).href);

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll([SHELL, ...STATIC].map(url => new Request(url, {cache: "reload"})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(CACHE_PREFIX) && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const isShell = request.mode === "navigate" &&
    url.origin === ROOT.origin &&
    (url.pathname === ROOT.pathname || url.pathname === ROOT.pathname + "index.html");
  const isStatic = STATIC.includes(url.href);
  if (!isShell && !isStatic) return;

  // Prefer the live version so deployments remain available without clearing browser data.
  event.respondWith((async () => {
    const key = isShell ? SHELL : url.href;
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      if (response.ok && response.type === "basic") {
        await cache.put(key, response.clone()).catch(() => {});
      }
      return response;
    } catch (error) {
      const saved = await cache.match(key);
      if (saved) return saved;
      throw error;
    }
  })());
});
