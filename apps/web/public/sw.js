/*
  Chorus service worker: the app shell works offline, everything live stays live.
  It only caches same-origin GETs for the shell and static assets; API, WebSocket,
  MCP and attachment requests always go to the network.
*/

const VERSION = "v1";
const SHELL_CACHE = `chorus-shell-${VERSION}`;
const SHELL_FILES = ["/", "/manifest.webmanifest", "/chorus.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== SHELL_CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

/** Never cache the live channels: they are not reproducible from a cache. */
function isLive(pathname) {
  return (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/ws") ||
    pathname.startsWith("/mcp/") ||
    pathname.startsWith("/.well-known/")
  );
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isLive(url.pathname)) return;

  // Network first, so a new build is picked up immediately; fall back to the cache offline.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === "basic") {
          const copy = response.clone();
          void caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached !== undefined) return cached;
        if (request.mode === "navigate") {
          const shell = await caches.match("/");
          if (shell !== undefined) return shell;
        }
        return Response.error();
      }),
  );
});
