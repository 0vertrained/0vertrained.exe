// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

it("serves the guide and the app shell independently after losing connectivity", async () => {
  const origin = "https://example.test";
  const handlers = {};
  const entries = new Map();
  let online = true;
  const cache = { put: (key, value) => entries.set(key, value), match: key => entries.get(key)?.clone() };
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    URL, Response, setTimeout, clearTimeout,
    self: { location: { origin }, addEventListener: (event, handle) => { handlers[event] = handle; } },
    caches: { open: async () => cache },
    fetch: async request => {
      if (!online) throw new Error("offline");
      return new Response(new URL(request.url).pathname === "/" ? "App shell" : "Training guide");
    },
  });
  async function navigate(path) {
    let response;
    handlers.fetch({ request: { mode: "navigate", method: "GET", url: origin + path }, respondWith: result => { response = result; } });
    return (await response).text();
  }
  expect(await navigate("/")).toBe("App shell");
  expect(await navigate("/training-guide")).toBe("Training guide");
  online = false;
  expect(await navigate("/training-guide.html")).toBe("Training guide");
  expect(await navigate("/")).toBe("App shell");
});

it("installs a complete offline workout even when the session was never opened, and rejects an interrupted install", async () => {
  const origin = "https://example.test";
  const handlers = {};
  const entries = new Map();
  const cache = { put: (key, value) => entries.set(key, value), match: key => entries.get(key)?.clone() };
  let online = true;
  let complete = false;
  let activated = false;
  let changedBuild = false;
  const shell = '<script src="/assets/boot.js"></script>';
  const later = '<script src="/assets/next.js"></script>';
  const code = readFileSync("public/sw.js", "utf8").replace("const OFFLINE_ASSETS = [];", 'const OFFLINE_ASSETS = ["/assets/boot.js", "/assets/SessionMode.js"];');
  runInNewContext(code, {
    URL, Response, setTimeout, clearTimeout,
    self: { location: { origin }, skipWaiting: () => { activated = true; }, addEventListener: (type, fn) => { handlers[type] = fn; } },
    caches: { open: async () => cache, match: async request => cache.match(new URL(request.url).pathname) },
    fetch: async request => {
      if (!online) throw new Error("offline");
      const url = typeof request === "string" ? request : new URL(request.url).pathname;
      if (url === "/") return new Response(changedBuild ? later : shell);
      if (url.endsWith("SessionMode.js") && !complete) return new Response("missing", { status: 404 });
      return new Response(url);
    },
  });
  const install = () => { let task; handlers.install({ waitUntil: p => { task = p; } }); return task; };
  const load = async (path, mode) => {
    let task;
    handlers.fetch({ request: { method: "GET", mode, url: origin + path }, respondWith: p => { task = p; } });
    return (await task).text();
  };
  await expect(install()).rejects.toThrow("asset unavailable");
  expect(activated).toBe(false);
  expect(entries.has("/")).toBe(false);
  complete = true;
  await install();
  expect(activated).toBe(true);
  changedBuild = true;
  expect(await load("/", "navigate")).toBe(later);
  online = false;
  expect(await load("/", "navigate")).toBe(shell);
  expect(await load("/assets/SessionMode.js", "cors")).toBe("/assets/SessionMode.js");
});
