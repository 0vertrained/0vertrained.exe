// The web app's service worker: registration, the "new version" notice, and
// links from tapped notifications, none of which run in the iPhone app; and
// recovery from a lazy chunk a deploy removed.

// After a deploy, a page still on the previous build can ask for a lazy chunk
// that no longer exists. Reload to pick up the new build, at most once a
// minute, so a chunk that is missing for another reason shows its error
// instead of reloading forever.
const CHUNK_RELOAD_KEY = "ovt-chunk-reload-at";
const CHUNK_RELOAD_GAP_MS = 60_000;
const CHUNK_RELOAD_FLAG = "__ovtChunkReload";

// The failed import still rejects (preventing the event would make Vite
// resolve it with undefined, which then breaks as a misleading TypeError).
// The page is marked just before it reloads, so that rejection isn't
// reported (errorReporting.js) and boundaries don't show a failure card
// (ErrorBoundary.jsx) in the moment before the new build loads.
export function reloadOnMissingChunk(win = window) {
  win.addEventListener("vite:preloadError", () => {
    const now = Date.now();
    try {
      const last = Number(win.sessionStorage.getItem(CHUNK_RELOAD_KEY));
      if (Number.isFinite(last) && now - last < CHUNK_RELOAD_GAP_MS) return;
      win.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
    } catch {
      return; // without the guard a reload could loop
    }
    win[CHUNK_RELOAD_FLAG] = true;
    win.location.reload();
  });
}

// True once the page is reloading onto a new build.
export function reloadingForNewBuild(win = typeof window === "undefined" ? undefined : window) {
  return Boolean(win?.[CHUNK_RELOAD_FLAG]);
}

export const APP_UPDATE_EVENT = "ovt:service-worker-update";
// A tapped notification asks an open window to show a screen (detail.url).
export const OPEN_LINK_EVENT = "ovt:open-link";

// The bundle this page runs: its HTML's entry script. Null in development.
export function runningEntry(doc = document) {
  const script = doc.querySelector('script[type="module"][src*="/assets/"]');
  if (!script) return null;
  try { return new URL(script.getAttribute("src"), window.location.href).pathname; } catch { return null; }
}

// Ask a worker which build it serves. It answers { build, assets }; an
// older worker, or one that can't answer, gives null.
export function askWorkerBuild(worker, timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (!worker || typeof MessageChannel === "undefined") { resolve(null); return; }
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); resolve(null); }, timeoutMs);
    channel.port1.onmessage = (event) => { clearTimeout(timer); channel.port1.close(); resolve(event.data || null); };
    try {
      worker.postMessage({ type: "ovt:build" }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

// Navigations are network first, so a page usually already runs the build a
// new worker brings. Offer a reload only when the worker's build is known and
// this page isn't part of it.
export async function servesNewerBuild(worker, entry = runningEntry()) {
  if (!entry) return false;
  const info = await askWorkerBuild(worker);
  return Array.isArray(info?.assets) && info.assets.length > 0 && !info.assets.includes(entry);
}

export function registerAppServiceWorker() {
  if (window.location.protocol === "capacitor:" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type === "ovt:open" && typeof event.data.url === "string") {
      window.dispatchEvent(new CustomEvent(OPEN_LINK_EVENT, { detail: { url: event.data.url } }));
    }
  });
  window.addEventListener("load", async () => {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let announced = false;
    const announce = async (worker) => {
      if (!hadController || announced || !worker) return;
      if (!(await servesNewerBuild(worker)) || announced) return;
      announced = true;
      window.dispatchEvent(new CustomEvent(APP_UPDATE_EVENT));
    };
    try {
      const registration = await navigator.serviceWorker.register("/sw.js");
      registration.addEventListener("updatefound", () => {
        const worker = registration.installing;
        worker?.addEventListener("statechange", () => {
          if (worker.state === "installed") void announce(worker);
        });
      });
      navigator.serviceWorker.addEventListener("controllerchange", () => { void announce(navigator.serviceWorker.controller); });
      void registration.update();
    } catch {
      // The app remains fully usable without service-worker support.
    }
  }, { once: true });
}
