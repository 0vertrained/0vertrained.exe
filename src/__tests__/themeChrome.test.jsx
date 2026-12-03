import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import html from "../../index.html?raw";
import { SYSTEM_THEME, THEMES, ThemeProvider, deviceTheme, forgetDeviceTheme, rememberDeviceTheme, resolveTheme } from "../theme";

const selector = 'meta[name="theme-color"]';
const launchColors = () => [...new DOMParser().parseFromString(html, "text/html").head.querySelectorAll(selector)];
const firstMatch = (tags, mode) => tags.find(tag => !tag.hasAttribute("media") ||
  tag.getAttribute("media") === "(prefers-color-scheme: " + mode + ")")?.content;

afterEach(() => {
  cleanup();
  document.head.querySelectorAll(selector).forEach(tag => tag.remove());
});

describe("the color around the workout screen", () => {
  it("follows the device's appearance before the app loads", () => {
    const tags = launchColors();
    expect(firstMatch(tags, "dark")).toBe(THEMES.whitepaperDark.bg);
    expect(firstMatch(tags, "light")).toBe(THEMES.whitepaperLight.bg);
  });

  it("follows the athlete's theme in both directions on light and dark devices", () => {
    const tags = launchColors();
    document.head.append(...tags);
    const screen = render(<ThemeProvider themeId="whitepaperDark" />);
    for (const id of ["whitepaperDark", "whitepaperLight", "whitepaperDark"]) {
      screen.rerender(<ThemeProvider themeId={id} />);
      expect(document.documentElement.dataset.theme).toBe(THEMES[id].mode);
      expect(firstMatch(tags, "light")).toBe(THEMES[id].bg);
      expect(firstMatch(tags, "dark")).toBe(THEMES[id].bg);
    }
  });
});

// A matchMedia the test can flip, as the phone does at sunset.
function fakeAppearance(dark) {
  const listeners = new Set();
  const query = {
    get matches() { return dark; },
    media: "(prefers-color-scheme: dark)",
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn),
  };
  const original = window.matchMedia;
  window.matchMedia = () => query;
  return {
    set(next) { dark = next; listeners.forEach(fn => fn({ matches: dark })); },
    listeners,
    restore() { window.matchMedia = original; },
  };
}

describe("System", () => {
  it("follows the phone's appearance live, colour tags included", () => {
    const tags = launchColors();
    document.head.append(...tags);
    const phone = fakeAppearance(false);
    try {
      render(<ThemeProvider themeId={SYSTEM_THEME} />);
      expect(document.documentElement.dataset.theme).toBe("light");
      act(() => phone.set(true));
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(firstMatch(tags, "light")).toBe(THEMES.whitepaperDark.bg);
      act(() => phone.set(false));
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(firstMatch(tags, "dark")).toBe(THEMES.whitepaperLight.bg);
      cleanup();
      expect(phone.listeners.size).toBe(0);
    } finally {
      phone.restore();
    }
  });

  it("a fixed theme ignores the phone", () => {
    const phone = fakeAppearance(true);
    try {
      render(<ThemeProvider themeId="whitepaperLight" />);
      act(() => phone.set(false));
      act(() => phone.set(true));
      expect(document.documentElement.dataset.theme).toBe("light");
    } finally {
      phone.restore();
    }
  });

  it("resolves System and unknown choices from the phone, and old ids to their theme", () => {
    expect(resolveTheme(SYSTEM_THEME, true)).toBe(THEMES.whitepaperDark);
    expect(resolveTheme(SYSTEM_THEME, false)).toBe(THEMES.whitepaperLight);
    expect(resolveTheme("sepia", true)).toBe(THEMES.whitepaperDark);
    expect(resolveTheme("instrument", false)).toBe(THEMES.whitepaperDark);
    expect(resolveTheme("whitepaperLight", true)).toBe(THEMES.whitepaperLight);
  });
});

describe("the theme kept on this device", () => {
  afterEach(() => localStorage.clear());

  it("keeps one choice for the device, with the account it came from, until sign-out", () => {
    expect(deviceTheme()).toBeNull();
    rememberDeviceTheme("athlete-1", "whitepaperDark");
    expect(deviceTheme()).toBe("whitepaperDark");
    expect(JSON.parse(localStorage.getItem("ovt-theme-v1"))).toEqual({ owner: "athlete-1", theme: "whitepaperDark" });
    rememberDeviceTheme("athlete-1", SYSTEM_THEME);
    expect(deviceTheme()).toBe(SYSTEM_THEME);
    forgetDeviceTheme();
    expect(deviceTheme()).toBeNull();
  });

  it("ignores what it can't read", () => {
    localStorage.setItem("ovt-theme-v1", "{");
    expect(deviceTheme()).toBeNull();
    localStorage.setItem("ovt-theme-v1", JSON.stringify({ owner: "a", theme: "sepia" }));
    expect(deviceTheme()).toBeNull();
    rememberDeviceTheme(null, "whitepaperDark");
    expect(deviceTheme()).toBeNull();
  });
});
