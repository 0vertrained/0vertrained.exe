// src/__tests__/duoPosition.test.js
// How the iPhone Duo is being held, read from the page's width and its
// safe-area insets, and when the app believes it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdDuo, isOpen, readPosition, startDuo } from "../duo/position";

// What iOS reports, in points, for each way of holding the phone.
const HELD = {
  folded: { width: 466, right: 84 }, side: { width: 678, right: 84 }, opened: { width: 951, right: 84 }, upright: { width: 669, top: 82 },
};
// The app enlarges the page for larger text, which shortens every length.
const at = (scale, { width, top = 0, right = 0, left = 0 }) => ({ width: width / scale, top: top / scale, right: right / scale, left: left / scale });

describe("readPosition", () => {
  it.each(Object.keys(HELD))("knows the phone %s, at every text size", (name) => {
    for (const scale of name === "folded" ? [1, 1.1, 1.19] : [1, 1.12, 1.23, 1.35]) expect(readPosition(at(scale, HELD[name])).position, `at ${scale}`).toBe(name);
  });

  it("puts the strip on the camera's side, and along the bottom when iOS has its bar on top", () => {
    expect(readPosition(HELD.folded).strip).toBe("right");
    expect(readPosition({ width: 466, left: 84 })).toEqual({ position: "folded", strip: "left" });
    expect(readPosition({ width: 951, left: 84 })).toEqual({ position: "opened", strip: "left" });
    expect(readPosition(HELD.upright).strip).toBe("bottom");
  });

  it("is never another phone, an iPad or a browser", () => {
    for (const page of [
      { width: 402, top: 62 }, { width: 440, top: 62 }, { width: 320, top: 47 }, // iPhones, upright
      { width: 874, right: 62, left: 62 }, { width: 956, right: 62, left: 62 }, // and on their side
      { width: 744, top: 24 }, { width: 1032, top: 24 }, { width: 507, top: 24 }, // iPads, one in Split View
      { width: 951 }, { width: 669 }, { width: 466 }, {},
    ]) expect(readPosition(page), JSON.stringify(page)).toBeNull();
  });

  it("has two pages to fill only when the phone is open", () => {
    expect(["folded", "side", "opened", "upright", null].filter(isOpen)).toEqual(["opened", "upright"]);
  });
});

describe("holdDuo", () => {
  const root = document.createElement("html");
  afterEach(() => holdDuo({ position: null, strip: null, half: false }, root));

  it("tells the stylesheet, and forgets it all when the phone isn't a Duo", () => {
    holdDuo({ position: "upright", strip: "bottom", half: true }, root);
    expect(root.dataset).toMatchObject({ duo: "upright", strip: "bottom" });
    expect(root.hasAttribute("data-half")).toBe(true);
    holdDuo({ position: null, strip: null }, root);
    expect(root.dataset.duo).toBeUndefined();
    expect(root.dataset.strip).toBeUndefined();
    expect(root.hasAttribute("data-half")).toBe(false);
  });
});

describe("startDuo", () => {
  const root = document.documentElement;
  let page;
  let handlers;
  const run = (ms) => vi.advanceTimersByTime(ms);
  const turn = (next) => { page = next; handlers.resize(); };

  beforeEach(() => {
    vi.useFakeTimers();
    page = HELD.folded;
    handlers = {};
    Object.defineProperty(root, "clientWidth", { configurable: true, get: () => page.width });
    // The two hidden boxes are as large as the insets (duo.css); jsdom lays
    // nothing out, so they are given their size here.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function rect() {
      if (this.parentElement?.className !== "duo-probe") return { width: 0, height: 0 };
      return this === this.parentElement.firstChild ? { width: page.left || 0, height: page.right || 0 } : { width: page.top || 0, height: 1 };
    });
    window.Capacitor = { isNativePlatform: () => true, Plugins: {} };
  });
  afterEach(() => {
    holdDuo({ position: null, strip: null, half: false });
    delete root.clientWidth;
    delete window.Capacitor;
    document.querySelectorAll(".duo-probe").forEach((probe) => probe.remove());
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  const start = () => startDuo({ win: { addEventListener: (name, handler) => { handlers[name] = handler; }, setTimeout, clearTimeout } });

  it("measures nothing outside the iPhone app", () => {
    delete window.Capacitor;
    start();
    expect(handlers).toEqual({});
    expect(document.querySelector(".duo-probe")).toBeNull();
  });

  it("moves to a new position once the turn has settled", () => {
    start();
    expect(root.dataset).toMatchObject({ duo: "folded", strip: "right" });
    turn(HELD.opened);
    expect(root.dataset.duo).toBe("folded");
    run(40);
    turn(HELD.opened);
    run(60);
    expect(root.dataset.duo).toBe("folded");
    run(30);
    expect(root.dataset.duo).toBe("opened");
  });

  it("doesn't leave the design for a page whose insets are a frame late", () => {
    start();
    turn({ width: 951 });
    run(200);
    turn(HELD.opened);
    run(100);
    expect(root.dataset.duo).toBe("opened");
    // Losing them for good, as on another display, is believed in the end.
    turn({ width: 951 });
    run(450);
    expect(root.dataset.duo).toBeUndefined();
  });

  it("hears from the app when the phone is half folded, and does without it in an older build", async () => {
    let send;
    window.Capacitor.Plugins.OTDevice = { fold: vi.fn(async () => ({ half: true })), addListener: vi.fn((name, listener) => { send = listener; }) };
    page = HELD.upright;
    start();
    await vi.runAllTimersAsync();
    expect(root.hasAttribute("data-half")).toBe(true);
    send({ half: false });
    expect(root.hasAttribute("data-half")).toBe(false);
    document.querySelector(".duo-probe").remove();
    window.Capacitor.Plugins.OTDevice = { haptic: vi.fn() };
    expect(start).not.toThrow();
    expect(root.dataset.duo).toBe("upright");
  });
});
