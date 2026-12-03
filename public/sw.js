// 0VERTRAINED service worker — push + deliberately small last-good shell cache
// (V13.4). Hashed assets are immutable; navigations remain network-first with
// a short timeout so an installed app can cold-open in a gym basement without
// silently living on an old shell forever.

const CACHE_NAME = "ovt-shell-v20.0.0";
// Vite stamps the asset list and a build-specific cache in the deployed worker.
const OFFLINE_ASSETS = [];
const BUILD_REVISION = "";
const SHELL_CACHE = CACHE_NAME + BUILD_REVISION;
const NAV_TIMEOUT_MS = 3000;
const TRAINING_GUIDE = "/training-guide.html";
// Netlify also serves the guide at its extensionless pretty URL, with or
// without a trailing slash.
const GUIDE_PATH = /^\/training-guide(?:\.html|\/)?$/;
const CORE_URLS = [
  "/",
  TRAINING_GUIDE,
  "/manifest.json",
  "/favicon-64.png",
  "/favicon-180.png",
  "/icon.png",
  "/icon-maskable.png",
];

function shellAssets(html) {
  return [...html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/g)].map(match => match[1]);
}

function matchesBuild(linked) {
  return !OFFLINE_ASSETS.length || (linked.some(url => url.endsWith(".js")) &&
    linked.filter(url => /\.(js|css)$/.test(url)).every(url => OFFLINE_ASSETS.includes(url)));
}

async function cacheCurrentShell() {
  const cache = await caches.open(SHELL_CACHE);
  const response = await fetch("/", { cache: "no-store" });
  if (!response.ok) throw new Error("shell fetch failed");
  const linked = shellAssets(await response.clone().text());
  if (!matchesBuild(linked)) throw new Error("shell changed during installation");

  // Install atomically. A missing session chunk must leave the previous
  // worker and its complete offline workout available.
  const required = [...new Set([...linked, ...OFFLINE_ASSETS])];
  await Promise.all(required.map(async url => {
    const asset = await fetch(url, { cache: "no-store" });
    if (!asset.ok || asset.headers.get("content-type")?.includes("text/html")) throw new Error("asset unavailable");
    await cache.put(url, asset);
  }));
  await cache.put("/", response);
  await Promise.allSettled(CORE_URLS.slice(1).map(async url => {
    const asset = await fetch(url, { cache: "no-store" });
    if (asset.ok) await cache.put(url, asset);
  }));
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheCurrentShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const prior = (await caches.keys()).filter(key => key.startsWith("ovt-shell-") && key !== SHELL_CACHE);
    // A tab that was open through deployment can still request its lazy chunks.
    await Promise.all(prior.slice(0, -1).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function networkWithTimeout(request, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      fetch(request),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("network timeout")), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/.netlify/")) return;

  if (request.mode === "navigate") {
    const pageKey = GUIDE_PATH.test(url.pathname) ? TRAINING_GUIDE : "/";
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      try {
        const response = await networkWithTimeout(request, NAV_TIMEOUT_MS);
        if (response?.ok && (pageKey !== "/" || matchesBuild(shellAssets(await response.clone().text())))) {
          await cache.put(pageKey, response.clone());
        }
        return response;
      } catch {
        return (await cache.match(pageKey)) || new Response(
          "<!doctype html><title>0VERTRAINED offline</title><meta name=viewport content='width=device-width'><style>body{font:16px system-ui;padding:2rem;background:#faf9f6;color:#1a1a1a}</style><h1>0VERTRAINED</h1><p>The app has not completed its first online load yet. Reconnect once, then offline cold opens will use the last-good version.</p>",
          { headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }
    })());
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith((async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      // A hashed file a deploy removed comes back as the app's HTML (the
      // SPA fallback answers 200). Never keep that under a script's name;
      // answer 404 so the page's chunk-error handling reloads it.
      if (response.headers.get("content-type")?.includes("text/html")) {
        return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
      }
      if (response.ok) {
        const cache = await caches.open(SHELL_CACHE);
        await cache.put(request, response.clone());
      }
      return response;
    })());
  }
});

// The page asks which build this worker serves (src/pwa.js), so it offers a
// reload only when it runs an older one.
self.addEventListener("message", (event) => {
  if (event.data?.type !== "ovt:build") return;
  event.ports?.[0]?.postMessage({ build: SHELL_CACHE, assets: OFFLINE_ASSETS });
});

self.addEventListener("push", (event) => {
  let payload;
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "0VERTRAINED", body: event.data ? event.data.text() : "" };
  }
  const title = payload.title || "0VERTRAINED";
  const options = {
    body: payload.body || "",
    icon: "/favicon-180.png",
    badge: "/favicon-64.png",
    tag: payload.tag || "ovt",
    data: { url: payload.url || "/" },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // V13.6 · Only ever open a same-origin path. Push payloads are VAPID-signed
  // (server-controlled), so this is defense-in-depth: a malformed or unexpected
  // data.url can never send a tapped notification to a foreign origin.
  // openWindow() and navigate() resolve the path again, and one that starts
  // with "//" would name another host there. A same-origin link can parse to
  // one ("/.//host/", "/a/..//host/", "https://<this origin>//host/"), so the
  // parsed path keeps a single leading slash.
  let target = "/";
  try {
    const resolved = new URL(event.notification.data?.url || "/", self.location.origin);
    if (resolved.origin === self.location.origin) target = resolved.pathname.replace(/^[/\\]+/, "/") + resolved.search;
  } catch {
    target = "/";
  }
  // A window running the app is told where to go (src/pwa.js passes it to
  // the app, which reads ?tab=) and brought forward. A window on a static
  // page (the legal pages, the training guide) can't act on that message, so
  // it is taken to the link instead; otherwise a new window opens there.
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clientList) => {
      const app = clientList.find((client) => runsApp(client) && "focus" in client);
      if (app) {
        app.postMessage({ type: "ovt:open", url: target });
        return app.focus();
      }
      const other = clientList.find((client) => "navigate" in client);
      if (other) {
        try {
          const opened = await other.navigate(target);
          return opened ? opened.focus() : undefined;
        } catch {
          // Not this worker's window: open a new one below.
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});

// The static pages served beside the app (/legal/*.html, and the training
// guide at any of its addresses) don't load it, so they can't act on ovt:open.
function runsApp(client) {
  try {
    const { pathname } = new URL(client.url);
    return !pathname.startsWith("/legal/") && !pathname.endsWith(".html") && !GUIDE_PATH.test(pathname);
  } catch {
    return false;
  }
}
