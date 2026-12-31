// Cache only public application files; Google requests and user data remain untouched.
const CACHE_PREFIX = "matavun-obracun-shell-";
const CACHE = CACHE_PREFIX + "11";
const ROOT = new URL("./", self.location.href);
const SHELL = ROOT.href;
const STATIC = ["local-tools.js", "appearance.css", "manifest.webmanifest", "icon-48.png", "icon-192.png", "icon-512.png", "cloud-ui.js", "firebase-cloud.js"]
  .map(path => new URL(path, ROOT).href);

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll([SHELL, ...STATIC].map(url => new Request(url, {cache: "reload"})));
    await Promise.allSettled(["app", "auth", "firestore"].map(name => cache.add(new Request("https://www.gstatic.com/firebasejs/13.5.1/firebase-"+name+".js",{mode:"cors"}))));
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
  const isFirebaseSdk = url.origin === "https://www.gstatic.com" &&
    url.pathname.startsWith("/firebasejs/13.5.1/") && url.pathname.endsWith(".js");
  const isStatic = STATIC.includes(url.href) || isFirebaseSdk;
  if (!isShell && !isStatic) return;

  // Prefer the live version so deployments remain available without clearing browser data.
  event.respondWith((async () => {
    const key = isShell ? SHELL : url.href;
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      if (response.ok && (response.type === "basic" || (isFirebaseSdk && response.type === "cors"))) {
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
