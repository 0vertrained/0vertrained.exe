// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEntrySaveQueue } from "../entrySaveQueue";
import { readPendingSaves } from "../pendingSavesStore";
import { defaultDay } from "../constants";

const day = "2026-10-26";
const first = { workout: { sets: [8] } };
const both = { workout: { sets: [8, 7] } };
const tick = ms => vi.advanceTimersByTimeAsync(ms);
function harness(upload = vi.fn(async () => ({ ok: true }))) {
  const notify = vi.fn();
  const queue = createEntrySaveQueue({ upload, notify, online: () => true });
  queue.open("alice");
  queue.start("alice");
  return { queue, upload, notify };
}
beforeEach(() => { localStorage.clear(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("journals synchronously, then recovers an edit after the process closes before debounce", async () => {
  const old = harness();
  old.queue.stage("alice", { [day]: first });
  expect(readPendingSaves("alice")).toEqual({ [day]: first });
  expect(old.notify).toHaveBeenLastCalledWith(expect.objectContaining({ pending: { [day]: first }, uploading: false }));
  old.queue.suspend();
  const relaunched = harness();
  await tick(0);
  expect(old.upload).not.toHaveBeenCalled();
  expect(relaunched.upload).toHaveBeenCalledExactlyOnceWith(day, first, "alice");
  // A stale boot response may arrive after the upload already succeeded.
  expect(relaunched.queue.finishBootRead()).toEqual({ [day]: first });
  expect(readPendingSaves("alice")).toEqual({});
});

it("recovers from a temporary server failure while the device stays online", async () => {
  const { queue, upload } = harness(vi.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValue({ ok: true }));
  queue.stage("alice", { [day]: first });
  await tick(700);
  await tick(999);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(readPendingSaves("alice")).toEqual({ [day]: first });
  await tick(1);
  expect(upload).toHaveBeenCalledTimes(2);
  expect(queue.pending()).toEqual({});
});

it("keeps account changes isolated while an earlier owner's upload finishes", async () => {
  let finish;
  const upload = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({ ok: true });
  const { queue } = harness(upload);
  queue.stage("alice", { [day]: first });
  await tick(700);
  expect(queue.open("bob")).toEqual({});
  queue.start("bob");
  expect(queue.stage("alice", { [day]: both })).toBe(false);
  queue.stage("bob", { [day]: both });
  finish({ ok: true });
  await tick(700);
  expect(upload.mock.calls).toEqual([[day, first, "alice"], [day, both, "bob"]]);
  expect(readPendingSaves("alice")).toEqual({ [day]: first });
  expect(readPendingSaves("bob")).toEqual({});
});

it("serializes overlapping writes to the same day and preserves the newer journal until its own acknowledgement", async () => {
  const finish = [];
  const { queue, upload } = harness(vi.fn(() => new Promise(resolve => finish.push(resolve))));
  queue.stage("alice", { [day]: first });
  await tick(700);
  queue.stage("alice", { [day]: both });
  await tick(700);
  expect(upload).toHaveBeenCalledTimes(1);
  finish.shift()({ ok: true });
  await tick(1);
  expect(upload.mock.calls).toEqual([[day, first, "alice"], [day, both, "alice"]]);
  expect(readPendingSaves("alice")).toEqual({ [day]: both });
  finish.shift()({ ok: true });
  await queue.whenIdle();
  expect(readPendingSaves("alice")).toEqual({});
});

it("keeps earlier durable edits when storage fills, reports the risk, and withholds Watch acknowledgement", async () => {
  const { queue, notify } = harness();
  queue.stage("alice", { [day]: first });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  expect(queue.stage("alice", { tomorrow: both }, { requireDurable: true })).toBe(false);
  expect(queue.pending()).toEqual({ [day]: first });
  expect(queue.stage("alice", { tomorrow: both })).toBe(false);
  expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ storageRisk: true }));
  expect(readPendingSaves("alice")).toEqual({ [day]: first });
  expect(queue.pending()).toEqual({ [day]: first, tomorrow: both });
});

it("resumes staged edits when the last owner-scoped restore lock is released", async () => {
  const { queue, upload } = harness();
  const release = queue.pauseUploads();
  const releaseNested = queue.pauseUploads();
  queue.stage("alice", { [day]: first });
  release();
  await tick(9000);
  expect(upload).not.toHaveBeenCalled();
  expect(queue.isPaused()).toBe(true);
  releaseNested();
  await tick(1);
  expect(upload).toHaveBeenCalledTimes(1);
  const releaseOld = queue.pauseUploads();
  queue.open("bob");
  queue.start("bob");
  const releaseNew = queue.pauseUploads();
  releaseOld();
  expect(queue.isPaused()).toBe(true);
  releaseNew();
});

it("hands over another device's merged changes and carries them into an edit made during the upload", async () => {
  const breakfast = { id: "m1", name: "Oats" };
  const sent = { ...defaultDay(), workout: { ...defaultDay().workout, notes: "first set" } };
  const merged = { ...sent, nutrition: { ...sent.nutrition, meals: [breakfast] } };
  const finish = [];
  const { queue, upload } = harness(vi.fn(() => new Promise(resolve => finish.push(resolve))));
  const heard = vi.fn();
  const stop = queue.onMerged(heard);
  queue.stage("alice", { [day]: sent });
  await tick(700);
  const newer = { ...sent, workout: { ...sent.workout, notes: "second set" } };
  queue.stage("alice", { [day]: newer });
  finish.shift()({ ok: true, payload: merged });
  await tick(1);
  expect(heard).toHaveBeenCalledExactlyOnceWith(day, sent, merged);
  // The newer edit keeps its own change and gains breakfast, in memory and on disk.
  expect(queue.pending()[day]).toMatchObject({ workout: { notes: "second set" }, nutrition: { meals: [breakfast] } });
  expect(readPendingSaves("alice")[day]).toEqual(queue.pending()[day]);
  await tick(700);
  expect(upload).toHaveBeenCalledTimes(2);
  expect(upload.mock.calls[1][1]).toEqual(queue.pending()[day]);
  finish.shift()({ ok: true });
  await queue.whenIdle();
  expect(readPendingSaves("alice")).toEqual({});
  expect(heard).toHaveBeenCalledTimes(1);
  stop();
  queue.stage("alice", { [day]: sent });
  await tick(700);
  finish.shift()({ ok: true, payload: merged });
  await queue.whenIdle();
  expect(heard).toHaveBeenCalledTimes(1);
  expect(queue.pending()).toEqual({});
});

it("keeps another window's earlier edit of a day, and saves it first, when the copies can't be stored", async () => {
  const upload = vi.fn(async () => ({ ok: true }));
  const window = () => {
    const queue = createEntrySaveQueue({ upload, notify: () => {}, online: () => true, locks: () => undefined });
    queue.open("alice");
    return queue;
  };
  const other = window();
  const mine = window();
  // The other window's edit waits; this window adds its own on its own view.
  other.stage("alice", { [day]: first });
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (key, value) {
    if (key.startsWith("ovt-pending-bases")) throw new Error("quota");
    return setItem.call(this, key, value);
  });
  expect(mine.stage("alice", { [day]: both })).toBe(true);
  vi.restoreAllMocks();
  expect(readPendingSaves("alice")).toEqual({ [day]: both });
  mine.start("alice");
  await tick(700);
  await mine.whenIdle();
  expect(upload.mock.calls.map(call => call[1])).toEqual([first, both]);
  expect(readPendingSaves("alice")).toEqual({});
  expect(mine.pending()).toEqual({});
});
