import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import {
  readCache,
  writeCache,
  writeCacheSoon,
  flushCacheWrites,
  clearCache,
  invalidateCache,
  getCacheStatus,
  trimCachedHistory,
  cachedOwners,
  holdCachedDays,
  CACHE_WRITE_DELAY_MS,
} from "../appDataCache";

describe("appDataCache — read/write/clear", () => {
  beforeEach(() => {
    // Clear localStorage before each test
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("returns null when no cache exists for a userId", () => {
    const result = readCache("user-123");
    expect(result).toBe(null);
  });

  it("returns null when localStorage is unavailable", () => {
    // Mock localStorage.getItem to throw
    const originalGetItem = localStorage.getItem;
    localStorage.getItem = () => {
      throw new Error("localStorage disabled");
    };
    const result = readCache("user-123");
    expect(result).toBe(null);
    localStorage.getItem = originalGetItem;
  });

  it("writes and reads cache with entries, program, settings, myUsername", () => {
    const userId = "user-123";
    const cacheData = {
      entries: { "2024-01-01": { workout: { completed: true } } },
      program: { Monday: [{ name: "Squat", sets: 3 }] },
      settings: { goals: { calories: 3600 } },
      myUsername: "athlete",
    };

    writeCache(userId, cacheData);
    const result = readCache(userId);

    expect(result).not.toBe(null);
    expect(result.entries).toEqual(cacheData.entries);
    expect(result.program).toEqual(cacheData.program);
    expect(result.settings).toEqual(cacheData.settings);
    expect(result.myUsername).toEqual(cacheData.myUsername);
  });

  it("preserves timestamp and version in cached data", () => {
    const userId = "user-123";
    const cacheData = {
      entries: { "2024-01-01": {} },
      program: {},
      settings: {},
      myUsername: "athlete",
    };

    const beforeWrite = Date.now();
    writeCache(userId, cacheData);
    const result = readCache(userId);
    const afterWrite = Date.now();

    expect(result.timestamp).toBeDefined();
    expect(result.timestamp).toBeGreaterThanOrEqual(beforeWrite);
    expect(result.timestamp).toBeLessThanOrEqual(afterWrite);
    expect(result.version).toBeDefined();
  });

  it("returns null if cache version doesn't match current version", () => {
    const userId = "user-123";
    const cacheData = {
      entries: {},
      program: {},
      settings: {},
      myUsername: "athlete",
    };

    writeCache(userId, cacheData);

    // Corrupt the cache by changing version
    const stored = localStorage.getItem(`ovt-cache-${userId}`);
    const parsed = JSON.parse(stored);
    parsed.version = "999";
    localStorage.setItem(`ovt-cache-${userId}`, JSON.stringify(parsed));

    const result = readCache(userId);
    expect(result).toBe(null);
  });

  it("returns null if cached JSON is malformed", () => {
    const userId = "user-123";
    localStorage.setItem(`ovt-cache-${userId}`, "{invalid json");

    const result = readCache(userId);
    expect(result).toBe(null);
  });

  it("clears cache for a specific userId", () => {
    const userId = "user-123";
    const cacheData = {
      entries: {},
      program: {},
      settings: {},
      myUsername: "athlete",
    };

    writeCache(userId, cacheData);
    expect(readCache(userId)).not.toBe(null);

    clearCache(userId);
    expect(readCache(userId)).toBe(null);
  });

  it("does not clear cache for other userIds when clearing one", () => {
    const userId1 = "user-123";
    const userId2 = "user-456";
    const cacheData = {
      entries: {},
      program: {},
      settings: {},
      myUsername: "athlete",
    };

    writeCache(userId1, cacheData);
    writeCache(userId2, cacheData);

    clearCache(userId1);

    expect(readCache(userId1)).toBe(null);
    expect(readCache(userId2)).not.toBe(null);
  });

  it("tolerates localStorage write failure gracefully", () => {
    const userId = "user-123";
    const cacheData = {
      entries: {},
      program: {},
      settings: {},
      myUsername: "athlete",
    };

    // Mock localStorage.setItem to throw
    const originalSetItem = localStorage.setItem;
    localStorage.setItem = () => {
      throw new Error("QuotaExceededError");
    };

    // Should not throw, just silently fail
    expect(() => {
      writeCache(userId, cacheData);
    }).not.toThrow();

    localStorage.setItem = originalSetItem;
  });
});

describe("appDataCache — invalidateCache", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("invalidates the cache for a userId", () => {
    const userId = "user-123";
    const cacheData = {
      entries: { "2024-01-01": {} },
      program: {},
      settings: {},
      myUsername: "athlete",
    };

    writeCache(userId, cacheData);
    expect(readCache(userId)).not.toBe(null);

    invalidateCache(userId);
    expect(readCache(userId)).toBe(null);
  });

  it("invalidateCache works even if no cache exists", () => {
    expect(() => {
      invalidateCache("user-nonexistent");
    }).not.toThrow();
  });
});

describe("appDataCache — getCacheStatus", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("returns cached status when cache exists and is fresh", () => {
    const userId = "user-123";
    const cacheData = {
      entries: { "2024-01-01": {} },
      program: {},
      settings: {},
      myUsername: "athlete",
    };

    writeCache(userId, cacheData);
    const status = getCacheStatus(userId);

    expect(status.cached).toBe(true);
    expect(status.timestamp).toBeDefined();
    expect(status.stale).toBe(false);
  });

  it("returns not-cached status when no cache exists", () => {
    const status = getCacheStatus("user-nonexistent");

    expect(status.cached).toBe(false);
    expect(status.timestamp).toBeUndefined();
  });

  it("marks cache as stale after 5 minutes", () => {
    const userId = "user-123";
    const cacheData = {
      entries: {},
      program: {},
      settings: {},
      myUsername: "athlete",
    };

    writeCache(userId, cacheData);

    // Manually set timestamp to 6 minutes ago
    const stored = localStorage.getItem(`ovt-cache-${userId}`);
    const parsed = JSON.parse(stored);
    parsed.timestamp = Date.now() - 6 * 60 * 1000;
    localStorage.setItem(`ovt-cache-${userId}`, JSON.stringify(parsed));

    const status = getCacheStatus(userId);
    expect(status.cached).toBe(true);
    expect(status.stale).toBe(true);
  });

  it("marks cache as fresh within 5 minutes", () => {
    const userId = "user-123";
    const cacheData = {
      entries: {},
      program: {},
      settings: {},
      myUsername: "athlete",
    };

    writeCache(userId, cacheData);

    // Manually set timestamp to 2 minutes ago
    const stored = localStorage.getItem(`ovt-cache-${userId}`);
    const parsed = JSON.parse(stored);
    parsed.timestamp = Date.now() - 2 * 60 * 1000;
    localStorage.setItem(`ovt-cache-${userId}`, JSON.stringify(parsed));

    const status = getCacheStatus(userId);
    expect(status.cached).toBe(true);
    expect(status.stale).toBe(false);
  });
});

describe("appDataCache — coalesced writes", () => {
  const stored = (userId = "user-123") => JSON.parse(localStorage.getItem(`ovt-cache-${userId}`));
  const snapshot = (n) => ({ entries: { "2026-11-30": { n } }, program: {}, settings: { theme: "terminal" }, myUsername: "athlete" });

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    flushCacheWrites();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("serializes the history once after a pause, with the latest edit", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    for (let n = 1; n <= 20; n += 1) writeCacheSoon("user-123", snapshot(n));
    expect(setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CACHE_WRITE_DELAY_MS);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(stored().entries["2026-11-30"].n).toBe(20);
  });

  it("lets a reader see the waiting write, and a direct write or a sign-out replace it", () => {
    writeCacheSoon("user-123", snapshot(1));
    expect(readCache("user-123").entries["2026-11-30"].n).toBe(1);
    writeCacheSoon("user-123", snapshot(2));
    writeCache("user-123", snapshot(3));
    vi.advanceTimersByTime(CACHE_WRITE_DELAY_MS);
    expect(stored().entries["2026-11-30"].n).toBe(3);
    writeCacheSoon("user-123", snapshot(4));
    clearCache("user-123");
    vi.advanceTimersByTime(CACHE_WRITE_DELAY_MS);
    expect(localStorage.getItem("ovt-cache-user-123")).toBeNull();
  });

  it("writes what's waiting when the page is hidden or closed", () => {
    writeCacheSoon("user-123", snapshot(1));
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(stored().entries["2026-11-30"].n).toBe(1);
    visibility.mockRestore();
    writeCacheSoon("user-456", snapshot(2));
    window.dispatchEvent(new Event("pagehide"));
    expect(stored("user-456").entries["2026-11-30"].n).toBe(2);
  });
});

describe("appDataCache — making room for unsent edits", () => {
  const day = (offset) => {
    const d = new Date();
    d.setDate(d.getDate() - offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("drops older cached days, then all of them, keeping the settings and program for offline launches", () => {
    writeCache("user-123", { entries: { [day(0)]: { a: 1 }, [day(10)]: { b: 2 }, [day(200)]: { c: 3 } }, program: { Monday: {} }, settings: { theme: "terminal" }, myUsername: "athlete" });
    expect(trimCachedHistory("user-123", 30)).toBe(true);
    expect(Object.keys(readCache("user-123").entries)).toEqual([day(0), day(10)]);
    expect(trimCachedHistory("user-123", 30)).toBe(false);
    expect(trimCachedHistory("user-123", 0)).toBe(true);
    expect(readCache("user-123")).toMatchObject({ entries: {}, program: { Monday: {} }, settings: { theme: "terminal" }, myUsername: "athlete" });
    expect(trimCachedHistory("user-123", 0)).toBe(false);
    expect(trimCachedHistory("nobody", 0)).toBe(false);
  });

  it("removes an unreadable cache and lists the accounts cached on this device", () => {
    localStorage.setItem("ovt-cache-user-123", "{broken");
    writeCache("user-456", { entries: {}, settings: {} });
    expect(cachedOwners().sort()).toEqual(["user-123", "user-456"]);
    expect(trimCachedHistory("user-123")).toBe(true);
    expect(localStorage.getItem("ovt-cache-user-123")).toBeNull();
  });
});

describe("appDataCache — days whose edit only one window holds", () => {
  // An edit storage had no room to journal: another window opening would
  // take a cached copy of it for the server's day.
  const D = "2026-11-30";
  const E = "2026-11-29";
  const glass = { nutrition: { water: "8" } };
  const glasses = { nutrition: { water: "16" } };
  const snapshot = (entries) => ({ entries, program: {}, settings: { theme: "terminal" }, myUsername: "athlete" });
  const cachedEntries = (userId = "user-123") => JSON.parse(localStorage.getItem(`ovt-cache-${userId}`)).entries;

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    holdCachedDays("user-123", []);
    holdCachedDays("user-456", []);
    flushCacheWrites();
    vi.useRealTimers();
  });

  it("keeps what the cache held for a held day, and writes the other days", () => {
    writeCache("user-123", snapshot({ [D]: glass, [E]: glass }));
    holdCachedDays("user-123", [D]);
    writeCache("user-123", snapshot({ [D]: glasses, [E]: glasses }));
    expect(cachedEntries()).toEqual({ [D]: glass, [E]: glasses });
  });

  it("leaves a held day out when the cache held none", () => {
    holdCachedDays("user-123", [D]);
    writeCache("user-123", snapshot({ [D]: glass, [E]: glass }));
    expect(cachedEntries()).toEqual({ [E]: glass });
    // A cache another version can't read holds nothing to keep.
    localStorage.setItem("ovt-cache-user-123", JSON.stringify({ version: "0", entries: { [D]: glass } }));
    writeCache("user-123", snapshot({ [D]: glasses }));
    expect(cachedEntries()).toEqual({});
  });

  it("holds a day as the waiting write is stored, not as it was queued", () => {
    writeCacheSoon("user-123", snapshot({ [D]: glasses }));
    holdCachedDays("user-123", [D]);
    vi.advanceTimersByTime(CACHE_WRITE_DELAY_MS);
    expect(cachedEntries()).toEqual({});
    // Another window wrote the day meanwhile: that copy stays.
    localStorage.setItem("ovt-cache-user-123", JSON.stringify({ version: "1", timestamp: 1, entries: { [D]: glass } }));
    expect(readCache("user-123").entries).toEqual({ [D]: glass });
    writeCacheSoon("user-123", snapshot({ [D]: glasses }));
    window.dispatchEvent(new Event("pagehide"));
    expect(cachedEntries()).toEqual({ [D]: glass });
  });

  it("caches the day again once it is let go, and holds days for one account only", () => {
    holdCachedDays("user-123", [D]);
    writeCache("user-456", snapshot({ [D]: glass }));
    expect(cachedEntries("user-456")).toEqual({ [D]: glass });
    // Another account shown since leaves this account's days held.
    holdCachedDays("user-456", []);
    writeCache("user-123", snapshot({ [D]: glass }));
    expect(cachedEntries()).toEqual({});
    holdCachedDays("user-123", []);
    writeCache("user-123", snapshot({ [D]: glasses }));
    expect(cachedEntries()).toEqual({ [D]: glasses });
  });
});
