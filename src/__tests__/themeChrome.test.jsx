import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import html from "../../index.html?raw";
import { THEMES, ThemeProvider } from "../theme";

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
