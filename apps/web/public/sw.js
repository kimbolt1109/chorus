// Offline shell service worker for Chorus PWA.
// API, WebSocket, and MCP routes bypass the cache; navigation falls back to cached "/".

const CACHE_PREFIX = "chorus-shell-";
const CACHE_NAME = `${CACHE_PREFIX}v3`;
const SHELL_ASSETS = [
  "/manifest.webmanifest",
  "/chorus.svg",
  "/chorus-maskable.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon-180.png",
];

async function cacheShell() {
  const shell = await fetch("/", { cache: "reload" });
  if (!shell.ok) throw new Error(`Could not load the Chorus shell (${shell.status})`);

  const html = await shell.clone().text();
  const entryAssets = new Set();
  for (const [, asset] of html.matchAll(/\b(?:src|href)=["'](\/assets\/[^"']+)["']/g)) {
    entryAssets.add(asset);
  }
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll([...SHELL_ASSETS, ...entryAssets]);
  await cache.put("/", shell);
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isDynamicPath(pathname) {
  return (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/ws") ||
    pathname.startsWith("/mcp/") ||
    pathname.startsWith("/.well-known/")
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isDynamicPath(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put("/", copy)));
          }
          return response;
        })
        .catch(() => caches.match("/").then((cached) => cached || Response.error())),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok && response.type === "basic") {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)));
          }
          return response;
        })
        .catch(() => cached || Response.error());
      return cached || network;
    }),
  );
});
