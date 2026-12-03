// @vitest-environment jsdom
// The save queue when the browser refuses what it relies on: its locks, or
// writes to storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Lets a case make the queue's own work throw, as no input should.
const broken = vi.hoisted(() => ({ serverDayRecords: false }));
vi.mock("../entrySync", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    serverDayRecords: (...args) => {
      if (broken.serverDayRecords) throw new Error("serverDayRecords failed");
      return actual.serverDayRecords(...args);
    },
  };
});

import { createEntrySaveQueue } from "../entrySaveQueue";
import { readPendingSaves } from "../pendingSavesStore";

const day = "2026-10-26";
const water = { nutrition: { water: "8" } };
const more = { nutrition: { water: "16" } };
const tick = ms => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  localStorage.clear();
  broken.serverDayRecords = false;
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the browser's locks", () => {
  function harness(manager, { blockStorage = false } = {}) {
    if (blockStorage) {
      // Site data blocked for the origin: every storage call throws too.
      const denied = () => { throw new DOMException("The operation is insecure.", "SecurityError"); };
      for (const method of ["getItem", "setItem", "removeItem"]) vi.spyOn(Storage.prototype, method).mockImplementation(denied);
    }
    const upload = vi.fn(async () => ({ ok: true }));
    const notify = vi.fn();
    const queue = createEntrySaveQueue({ upload, notify, online: () => true, locks: () => manager });
    queue.open("alice");
    queue.start("alice");
    return { queue, upload, notify, last: () => notify.mock.calls.at(-1)[0] };
  }
  const refused = () => new DOMException("Access to the Locks API is denied in this context.", "SecurityError");

  it("uploads without them once the browser refuses them (site data blocked)", async () => {
    // Chromium and Firefox answer with a rejected promise, not a throw.
    const manager = { request: vi.fn(() => Promise.reject(refused())) };
    const { queue, upload, notify, last } = harness(manager, { blockStorage: true });
    expect(queue.stage("alice", { [day]: water })).toBe(false);
    await tick(700);
    expect(upload).toHaveBeenCalledExactlyOnceWith(day, water, "alice");
    expect(queue.pending()).toEqual({});
    const notified = notify.mock.calls.length;
    await tick(60_000);
    expect(notify.mock.calls.length).toBe(notified);
    expect(last().failed).toBe(false);
    // The refusal holds for the page: later days don't ask again.
    queue.stage("alice", { [day]: more });
    await tick(700);
    expect(manager.request).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenLastCalledWith(day, more, "alice");
    expect(queue.pending()).toEqual({});
  });

  it("uploads without them when the request throws at once", async () => {
    const manager = { request: vi.fn(() => { throw refused(); }) };
    const { queue, upload } = harness(manager);
    expect(queue.stage("alice", { [day]: water })).toBe(true);
    await tick(700);
    expect(upload).toHaveBeenCalledExactlyOnceWith(day, water, "alice");
    expect(queue.pending()).toEqual({});
    expect(readPendingSaves("alice")).toEqual({});
  });

  it("backs off, without sending unlocked, when a refusal may pass (a document not fully active)", async () => {
    const manager = { request: vi.fn().mockRejectedValueOnce(new DOMException("Not fully active.", "InvalidStateError")).mockImplementation(async (_name, callback) => callback()) };
    const { queue, upload, last } = harness(manager);
    queue.stage("alice", { [day]: water });
    await tick(700);
    expect(upload).not.toHaveBeenCalled();
    expect(last().failed).toBe(true);
    await tick(999);
    expect(manager.request).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(manager.request).toHaveBeenCalledTimes(2);
    expect(upload).toHaveBeenCalledExactlyOnceWith(day, water, "alice");
    expect(queue.pending()).toEqual({});
    expect(last().failed).toBe(false);
  });

  it("backs off and says so when the upload fails inside the lock, and never sends it again unlocked", async () => {
    const manager = { request: vi.fn(async (_name, callback) => callback()) };
    const { queue, upload, notify, last } = harness(manager);
    queue.stage("alice", { [day]: water });
    broken.serverDayRecords = true;
    await tick(700);
    expect(upload).not.toHaveBeenCalled();
    expect(last().failed).toBe(true);
    expect(last().pending).toEqual({ [day]: water });
    // One second before the next try, then two: no spin.
    const notified = notify.mock.calls.length;
    await tick(999);
    expect(manager.request).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.length).toBe(notified);
    await tick(1);
    expect(manager.request).toHaveBeenCalledTimes(2);
    await tick(1999);
    expect(manager.request).toHaveBeenCalledTimes(2);
    broken.serverDayRecords = false;
    await tick(1);
    expect(manager.request).toHaveBeenCalledTimes(3);
    expect(upload).toHaveBeenCalledExactlyOnceWith(day, water, "alice");
    expect(queue.pending()).toEqual({});
    expect(last().failed).toBe(false);
  });

  it("backs off without them too when the upload fails", async () => {
    const { queue, upload, last } = harness(undefined);
    queue.stage("alice", { [day]: water });
    broken.serverDayRecords = true;
    await tick(700);
    await tick(100);
    expect(last().failed).toBe(true);
    broken.serverDayRecords = false;
    await tick(900);
    expect(upload).toHaveBeenCalledExactlyOnceWith(day, water, "alice");
    expect(queue.pending()).toEqual({});
  });

  it("never sends a day again at once over and over, whatever leaves it waiting", async () => {
    // A lock manager that answers without ever running the upload.
    const manager = { request: vi.fn(async () => {}) };
    const { queue, upload, last } = harness(manager);
    queue.stage("alice", { [day]: water });
    await tick(700);
    await tick(100);
    expect(manager.request.mock.calls.length).toBeLessThanOrEqual(3);
    expect(last().failed).toBe(true);
    await tick(60_000);
    expect(manager.request.mock.calls.length).toBeLessThan(20);
    expect(upload).not.toHaveBeenCalled();
    expect(queue.pending()).toEqual({ [day]: water });
  });
});
