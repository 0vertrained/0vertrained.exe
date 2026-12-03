// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPendingSaves, writePendingSaves, clearPendingSaves } from "../pendingSavesStore";
import { readCache, writeCache } from "../appDataCache";

const USER = "user-abc";

describe("pendingSavesStore", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("round-trips a queue per user", () => {
    writePendingSaves(USER, { "2026-07-11": { weight: 187.2 } });
    expect(readPendingSaves(USER)).toEqual({ "2026-07-11": { weight: 187.2 } });
    expect(readPendingSaves("someone-else")).toEqual({});
  });

  it("returns an empty map with no userId or no stored value", () => {
    expect(readPendingSaves(null)).toEqual({});
    expect(readPendingSaves(USER)).toEqual({});
  });

  it("declines a Watch receipt without evicting another offline day", () => {
    const previous = { "2026-11-25": { notes: "unsynced" } };
    writePendingSaves(USER, previous);
    expect(writePendingSaves(USER, { ...previous, "2026-11-26": { notes: "x".repeat(400_001) } })).toBe(false);
    expect(readPendingSaves(USER)).toEqual(previous);
  });

  it("degrades malformed JSON to an empty map", () => {
    localStorage.setItem(`ovt-pending-saves-v1-${USER}`, "{not json");
    expect(readPendingSaves(USER)).toEqual({});
    localStorage.setItem(`ovt-pending-saves-v1-${USER}`, JSON.stringify(["array", "shape"]));
    expect(readPendingSaves(USER)).toEqual({});
  });

  it("removes the key when the queue empties", () => {
    writePendingSaves(USER, { "2026-07-11": { weight: 187.2 } });
    writePendingSaves(USER, {});
    expect(localStorage.getItem(`ovt-pending-saves-v1-${USER}`)).toBe(null);
  });

  it("drops null payloads instead of storing them", () => {
    writePendingSaves(USER, { "2026-07-10": null, "2026-07-11": { water: 3 } });
    expect(readPendingSaves(USER)).toEqual({ "2026-07-11": { water: 3 } });
  });

  it("leaves previous days intact when a replacement would exceed the ceiling", () => {
    const big = { notes: "x".repeat(150_000) };
    const earlier = { "2026-07-09": big, "2026-07-10": big };
    expect(writePendingSaves(USER, earlier)).toBe(true);
    expect(writePendingSaves(USER, { ...earlier, "2026-07-11": big })).toBe(false);
    expect(readPendingSaves(USER)).toEqual(earlier);
  });

  it("clearPendingSaves removes the stored queue", () => {
    writePendingSaves(USER, { "2026-07-11": { water: 3 } });
    clearPendingSaves(USER);
    expect(readPendingSaves(USER)).toEqual({});
  });
});

describe("pendingSavesStore when storage is full", () => {
  const day = (offset) => {
    const d = new Date();
    d.setDate(d.getDate() - offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  // A browser quota: a write that would take storage past `bytes` fails.
  const quota = (bytes) => {
    const setItem = Storage.prototype.setItem;
    return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (key, value) {
      const used = Object.keys(localStorage).filter((k) => k !== key)
        .reduce((sum, k) => sum + k.length + localStorage.getItem(k).length, 0);
      if (used + key.length + String(value).length > bytes) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      return setItem.call(this, key, value);
    });
  };
  const history = (days) => Object.fromEntries(days.map((offset) => [day(offset), { notes: "x".repeat(2_000) }]));
  const cache = (owner, entries) => writeCache(owner, { entries, program: { Monday: {} }, settings: { theme: "terminal" }, myUsername: "athlete" });
  const unsent = { [day(0)]: { notes: "y".repeat(3_000) } };

  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("makes room from this account's older cached days before refusing an unsent workout", () => {
    cache(USER, history([1, 2, 100, 101, 102]));
    quota(JSON.stringify(readCache(USER)).length + 1_500);
    expect(writePendingSaves(USER, unsent)).toBe(true);
    expect(readPendingSaves(USER)).toEqual(unsent);
    expect(Object.keys(readCache(USER).entries)).toEqual([day(1), day(2)]);
  });

  it("drops the whole cached history, keeping what an offline launch needs", () => {
    cache(USER, history([1, 2, 3]));
    quota(JSON.stringify(readCache(USER)).length + 1_500);
    expect(writePendingSaves(USER, unsent)).toBe(true);
    expect(readCache(USER)).toMatchObject({ entries: {}, settings: { theme: "terminal" }, program: { Monday: {} } });
  });

  it("then clears other accounts' cached histories, and refuses only when nothing is left to free", () => {
    cache("someone-else", history([1, 2, 3]));
    quota(JSON.stringify(readCache("someone-else")).length + 1_500);
    expect(writePendingSaves(USER, unsent)).toBe(true);
    expect(readCache("someone-else").entries).toEqual({});
    expect(writePendingSaves(USER, { ...unsent, [day(1)]: { notes: "z".repeat(20_000) } })).toBe(false);
    expect(readPendingSaves(USER)).toEqual(unsent);
  });
});
