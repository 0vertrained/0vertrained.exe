// @vitest-environment node
// public/sw.js, run in a sandbox: a removed hashed file never caches the
// SPA's HTML under its name, the page can ask which build the worker serves,
// and a tapped notification takes an open window to its link.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const origin = "https://example.test";

function loadWorker({ fetch, clients = {} } = {}) {
  const handlers = {};
  const entries = new Map();
  const cache = { put: vi.fn(async (key, value) => entries.set(typeof key === "string" ? key : new URL(key.url).pathname, value)), match: async key => entries.get(key)?.clone() };
  const code = readFileSync("public/sw.js", "utf8").replace("const OFFLINE_ASSETS = [];", 'const OFFLINE_ASSETS = ["/assets/index-new.js"];');
  runInNewContext(code, {
    URL, Response, setTimeout, clearTimeout,
    self: { location: { origin }, clients, registration: {}, addEventListener: (type, fn) => { handlers[type] = fn; } },
    caches: { open: async () => cache, match: async request => entries.get(new URL(request.url).pathname)?.clone() },
    fetch,
  });
  return { handlers, cache };
}

async function get(handlers, path) {
  let task;
  handlers.fetch({ request: { method: "GET", mode: "cors", url: origin + path }, respondWith: p => { task = p; } });
  return task;
}

it("answers 404 for a removed hashed file instead of caching the app's HTML under its name", async () => {
  const { handlers, cache } = loadWorker({
    fetch: async () => new Response("<!doctype html><div id=root></div>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }),
  });
  const response = await get(handlers, "/assets/Coach-old.js");
  expect(response.status).toBe(404);
  expect(cache.put).not.toHaveBeenCalled();
});

it("still caches a real hashed file", async () => {
  const { handlers, cache } = loadWorker({
    fetch: async () => new Response("export default 1", { status: 200, headers: { "content-type": "text/javascript" } }),
  });
  const response = await get(handlers, "/assets/Coach-new.js");
  expect(await response.text()).toBe("export default 1");
  expect(cache.put).toHaveBeenCalledTimes(1);
});

it("tells the page which build it serves", () => {
  const { handlers } = loadWorker({ fetch: async () => new Response("") });
  const port = { postMessage: vi.fn() };
  handlers.message({ data: { type: "ovt:build" }, ports: [port] });
  handlers.message({ data: { type: "other" }, ports: [port] });
  expect(port.postMessage).toHaveBeenCalledTimes(1);
  expect(port.postMessage.mock.calls[0][0].assets).toEqual(["/assets/index-new.js"]);
  expect(port.postMessage.mock.calls[0][0].build).toMatch(/^ovt-shell-v/);
});

function tap(handlers, url) {
  let task;
  handlers.notificationclick({ notification: { close() {}, data: { url } }, waitUntil: p => { task = p; } });
  return task;
}

it("takes an open window to the tapped notification's link and brings it forward", async () => {
  const client = { url: origin + "/?tab=Today", postMessage: vi.fn(), focus: vi.fn(async () => client), navigate: vi.fn() };
  const clients = { matchAll: vi.fn(async () => [client]), openWindow: vi.fn() };
  const { handlers } = loadWorker({ fetch: async () => new Response(""), clients });
  await tap(handlers, "/?tab=Recovery");
  expect(client.postMessage).toHaveBeenCalledWith({ type: "ovt:open", url: "/?tab=Recovery" });
  expect(client.focus).toHaveBeenCalled();
  expect(client.navigate).not.toHaveBeenCalled();
  expect(clients.openWindow).not.toHaveBeenCalled();
});

const staticPage = (path, navigate) => {
  const client = { url: origin + path, postMessage: vi.fn(), focus: vi.fn(async () => client), navigate };
  return client;
};

it("prefers a window running the app over one on a legal page or the training guide", async () => {
  const legal = staticPage("/legal/privacy.html", vi.fn());
  const guide = staticPage("/training-guide.html", vi.fn());
  const app = staticPage("/", vi.fn());
  const clients = { matchAll: vi.fn(async () => [legal, guide, app]), openWindow: vi.fn() };
  const { handlers } = loadWorker({ fetch: async () => new Response(""), clients });
  await tap(handlers, "/?tab=Recovery");
  expect(app.postMessage).toHaveBeenCalledWith({ type: "ovt:open", url: "/?tab=Recovery" });
  expect(app.focus).toHaveBeenCalled();
  for (const page of [legal, guide]) {
    expect(page.postMessage).not.toHaveBeenCalled();
    expect(page.navigate).not.toHaveBeenCalled();
  }
  expect(clients.openWindow).not.toHaveBeenCalled();
});

it("takes a window on a legal page to the link instead of messaging it", async () => {
  const navigated = { focus: vi.fn(async () => navigated) };
  const legal = staticPage("/legal/terms.html", vi.fn(async () => navigated));
  const clients = { matchAll: vi.fn(async () => [legal]), openWindow: vi.fn() };
  const { handlers } = loadWorker({ fetch: async () => new Response(""), clients });
  await tap(handlers, "/?tab=Recovery");
  expect(legal.postMessage).not.toHaveBeenCalled();
  expect(legal.navigate).toHaveBeenCalledWith("/?tab=Recovery");
  expect(navigated.focus).toHaveBeenCalled();
  expect(clients.openWindow).not.toHaveBeenCalled();
});

it("opens a new window when a static page's window can't be navigated", async () => {
  const guide = staticPage("/training-guide.html", vi.fn(async () => { throw new TypeError("not controlled"); }));
  const clients = { matchAll: vi.fn(async () => [guide]), openWindow: vi.fn(async () => null) };
  const { handlers } = loadWorker({ fetch: async () => new Response(""), clients });
  await tap(handlers, "/?tab=Recovery");
  expect(guide.postMessage).not.toHaveBeenCalled();
  expect(clients.openWindow).toHaveBeenCalledWith("/?tab=Recovery");
});

it("opens a window at the link when none is open, and never leaves the origin", async () => {
  const clients = { matchAll: vi.fn(async () => []), openWindow: vi.fn(async () => null) };
  const { handlers } = loadWorker({ fetch: async () => new Response(""), clients });
  await tap(handlers, "/?tab=Recovery");
  await tap(handlers, "https://elsewhere.test/?tab=Recovery");
  expect(clients.openWindow.mock.calls.map(([url]) => url)).toEqual(["/?tab=Recovery", "/"]);
});

// Netlify serves the guide at /training-guide and /training-guide/ too, as
// the navigate handler knows. A window there shows the guide, not the app.
it.each(["/training-guide", "/training-guide/"])("prefers the app's window over the guide at %s", async (path) => {
  const guide = staticPage(path, vi.fn());
  const app = staticPage("/", vi.fn());
  const clients = { matchAll: vi.fn(async () => [guide, app]), openWindow: vi.fn() };
  const { handlers } = loadWorker({ fetch: async () => new Response(""), clients });
  await tap(handlers, "/?tab=Recovery");
  expect(guide.postMessage).not.toHaveBeenCalled();
  expect(guide.navigate).not.toHaveBeenCalled();
  expect(app.postMessage).toHaveBeenCalledWith({ type: "ovt:open", url: "/?tab=Recovery" });
  expect(app.focus).toHaveBeenCalled();
});

it.each(["/training-guide", "/training-guide/"])("takes a window only on the guide at %s to the link", async (path) => {
  const navigated = { focus: vi.fn(async () => navigated) };
  const guide = staticPage(path, vi.fn(async () => navigated));
  const clients = { matchAll: vi.fn(async () => [guide]), openWindow: vi.fn() };
  const { handlers } = loadWorker({ fetch: async () => new Response(""), clients });
  await tap(handlers, "/?tab=Recovery");
  expect(guide.postMessage).not.toHaveBeenCalled();
  expect(guide.navigate).toHaveBeenCalledWith("/?tab=Recovery");
  expect(navigated.focus).toHaveBeenCalled();
  expect(clients.openWindow).not.toHaveBeenCalled();
});

it("keeps every address of the guide under the guide's own cache key", async () => {
  const { handlers, cache } = loadWorker({
    fetch: async () => new Response("<!doctype html><h1>Guide</h1>", { status: 200, headers: { "content-type": "text/html" } }),
  });
  for (const path of ["/training-guide", "/training-guide/", "/training-guide.html"]) {
    let task;
    handlers.fetch({ request: { method: "GET", mode: "navigate", url: origin + path }, respondWith: p => { task = p; } });
    await task;
  }
  expect(cache.put.mock.calls.map(([key]) => key)).toEqual(["/training-guide.html", "/training-guide.html", "/training-guide.html"]);
});
