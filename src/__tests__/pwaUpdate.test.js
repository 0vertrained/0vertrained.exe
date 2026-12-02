// @vitest-environment jsdom
// The web app's service worker, from the page: the new-version notice only
// when the waiting worker serves a different build than the page runs, links
// from tapped notifications, and a reload when a deploy removed a lazy chunk.
import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_UPDATE_EVENT, OPEN_LINK_EVENT, registerAppServiceWorker, reloadOnMissingChunk, reloadingForNewBuild, runningEntry, servesNewerBuild } from "../pwa";

// A worker that answers the page's build question with this asset list.
const workerServing = (assets) => ({
  postMessage: vi.fn((message, [port]) => {
    if (message?.type === "ovt:build" && assets) port.postMessage({ build: "ovt-shell-test", assets });
  }),
});

const withEntry = (src) => {
  const script = document.createElement("script");
  script.type = "module";
  script.setAttribute("src", src);
  document.head.append(script);
  return script;
};

afterEach(() => {
  document.head.querySelectorAll("script").forEach((script) => script.remove());
  vi.unstubAllGlobals();
});

describe("which build a worker serves", () => {
  it("reads the page's own entry script", () => {
    expect(runningEntry()).toBeNull();
    withEntry("/assets/index-old.js");
    expect(runningEntry()).toBe("/assets/index-old.js");
  });

  it("is newer only when the worker answers with a build that doesn't include this page", async () => {
    const entry = "/assets/index-old.js";
    expect(await servesNewerBuild(workerServing(["/assets/index-new.js", "/assets/Today-1.js"]), entry)).toBe(true);
    expect(await servesNewerBuild(workerServing(["/assets/index-old.js", "/assets/Today-1.js"]), entry)).toBe(false);
    expect(await servesNewerBuild(workerServing([]), entry)).toBe(false); // development: no list to compare
    expect(await servesNewerBuild(workerServing(["/assets/index-new.js"]), null)).toBe(false);
    expect(await servesNewerBuild(null, entry)).toBe(false);
  });

  it("is not newer when the worker never answers", async () => {
    vi.useFakeTimers();
    try {
      const pending = servesNewerBuild(workerServing(null), "/assets/index-old.js");
      await vi.advanceTimersByTimeAsync(3000);
      expect(await pending).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

// navigator.serviceWorker, as far as the page uses it.
function fakeServiceWorkers({ controller }) {
  const container = new EventTarget();
  container.controller = controller;
  const registration = new EventTarget();
  registration.update = vi.fn(async () => {});
  container.register = vi.fn(async () => registration);
  vi.stubGlobal("navigator", { ...navigator, serviceWorker: container });
  return { container, registration };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the new-version notice", () => {
  it("announces once when the new worker brings a build this page isn't running", async () => {
    withEntry("/assets/index-old.js");
    const { container } = fakeServiceWorkers({ controller: workerServing(["/assets/index-old.js"]) });
    const announced = vi.fn();
    window.addEventListener(APP_UPDATE_EVENT, announced);
    try {
      registerAppServiceWorker();
      window.dispatchEvent(new Event("load"));
      await settle();
      container.controller = workerServing(["/assets/index-new.js"]);
      container.dispatchEvent(new Event("controllerchange"));
      container.dispatchEvent(new Event("controllerchange"));
      await vi.waitFor(() => expect(announced).toHaveBeenCalledTimes(1));
    } finally {
      window.removeEventListener(APP_UPDATE_EVENT, announced);
    }
  });

  it("stays quiet when the page already loaded the new worker's build", async () => {
    withEntry("/assets/index-new.js");
    const { container, registration } = fakeServiceWorkers({ controller: workerServing(["/assets/index-old.js"]) });
    const announced = vi.fn();
    window.addEventListener(APP_UPDATE_EVENT, announced);
    try {
      registerAppServiceWorker();
      window.dispatchEvent(new Event("load"));
      await settle();
      const installing = Object.assign(new EventTarget(), workerServing(["/assets/index-new.js"]), { state: "installing" });
      registration.installing = installing;
      registration.dispatchEvent(new Event("updatefound"));
      installing.state = "installed";
      installing.dispatchEvent(new Event("statechange"));
      container.controller = installing;
      container.dispatchEvent(new Event("controllerchange"));
      await settle();
      await settle();
      expect(installing.postMessage).toHaveBeenCalled();
      expect(announced).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(APP_UPDATE_EVENT, announced);
    }
  });

  it("passes a tapped notification's link to the app", async () => {
    const { container } = fakeServiceWorkers({ controller: null });
    const opened = vi.fn();
    window.addEventListener(OPEN_LINK_EVENT, opened);
    try {
      registerAppServiceWorker();
      container.dispatchEvent(new MessageEvent("message", { data: { type: "ovt:open", url: "/?tab=Recovery" } }));
      container.dispatchEvent(new MessageEvent("message", { data: { type: "other" } }));
      expect(opened).toHaveBeenCalledTimes(1);
      expect(opened.mock.calls[0][0].detail).toEqual({ url: "/?tab=Recovery" });
    } finally {
      window.removeEventListener(OPEN_LINK_EVENT, opened);
    }
  });
});

describe("a lazy chunk a deploy removed", () => {
  const fakeWindow = () => {
    const win = new EventTarget();
    const store = new Map();
    win.sessionStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
    win.location = { reload: vi.fn() };
    return win;
  };
  const preloadError = () => new Event("vite:preloadError", { cancelable: true });

  it("reloads onto the new build, then lets a repeat failure show within the minute", () => {
    vi.useFakeTimers();
    try {
      const win = fakeWindow();
      reloadOnMissingChunk(win);
      expect(reloadingForNewBuild(win)).toBe(false);
      const first = preloadError();
      win.dispatchEvent(first);
      expect(win.location.reload).toHaveBeenCalledTimes(1);
      // The import still rejects with Vite's error; undefined would surface
      // as a misleading TypeError in the lazy wrapper.
      expect(first.defaultPrevented).toBe(false);
      expect(reloadingForNewBuild(win)).toBe(true);

      const again = preloadError();
      win.dispatchEvent(again);
      expect(win.location.reload).toHaveBeenCalledTimes(1);
      expect(again.defaultPrevented).toBe(false);

      vi.advanceTimersByTime(61_000);
      win.dispatchEvent(preloadError());
      expect(win.location.reload).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never reloads without somewhere to note it", () => {
    const win = fakeWindow();
    win.sessionStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => {} };
    reloadOnMissingChunk(win);
    win.dispatchEvent(preloadError());
    expect(win.location.reload).not.toHaveBeenCalled();
    expect(reloadingForNewBuild(win)).toBe(false);
  });
});
