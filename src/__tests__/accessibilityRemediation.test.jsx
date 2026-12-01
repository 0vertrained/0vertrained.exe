import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { MuscleVolumeSection } from "../MuscleVolumeSection";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

afterEach(cleanup);

const wrap = (ui) => render(<ThemeProvider>{ui}</ThemeProvider>);

const completedSets = (count) => Array.from({ length: count }, () => ({ weight: "100", reps: "8", done: true }));
const volumeData = {
  "2026-06-22": {
    workout: {
      exercises: {
        "Bench Press": { sets: completedSets(6) },
      },
    },
  },
};

describe("accessibility remediation", () => {
  it("explains sets this week on demand and exposes each mark to assistive tech", () => {
    wrap(<MuscleVolumeSection data={volumeData} />);
    const guide = screen.getByRole("button", { name: "How to read sets this week" });
    expect(guide.getAttribute("aria-expanded")).toBe("false");
    // A full-height control: the button class carries the 44 px target.
    expect(guide.classList.contains("btn")).toBe(true);
    fireEvent.click(guide);
    expect(guide.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Hard set", { selector: "strong" })).toBeTruthy();
    expect(screen.getByRole("img", { name: /chest: 6 hard sets this week, below range\. Your range is \d+ to \d+ sets/i })).toBeTruthy();
    // The same numbers are readable as a table.
    fireEvent.click(screen.getByRole("button", { name: "Show as table" }));
    expect(screen.getByRole("table", { name: "Sets this week by muscle" })).toBeTruthy();
  });

  it.each([
    ["rehearsal/raceRehearsal.css", ".race-rehearsal"],
    ["climb/raceTheClimb.css", ".cl-shell"],
  ])("lets the last controls in %s scroll clear of the tabs and home indicator", (file, selector) => {
    const src = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(readFileSync(resolve(src, file), "utf8"));
    const rule = Array.from(sheet.cssRules).find(rule => rule.selectorText === selector);
    const padding = rule?.style.getPropertyValue("padding") || "";
    expect(padding).toContain("var(--tabbar-h");
    expect(padding).toContain("env(safe-area-inset-bottom");
  });

  it("keeps a tall sheet below the status bar and its touch targets at 44 px", () => {
    const src = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const rule = (file, selector) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(readFileSync(resolve(src, file), "utf8"));
      return Array.from(sheet.cssRules).find(item => item.selectorText === selector)?.style;
    };
    // The iOS web view runs under the status bar, so the sheet keeps clear of
    // the top safe area as well as a 48 px margin.
    expect(readFileSync(resolve(src, "ledger.css"), "utf8")).toMatch(/\.sheet \{[^}]*max-height: calc\(100dvh - max\(48px, env\(safe-area-inset-top, 0px\) \+ 12px\)\)/);
    const zoom = rule("rehearsal/courseMap.css", ".course-map-view.leaflet-container .leaflet-control-zoom a");
    expect([zoom.getPropertyValue("width"), zoom.getPropertyValue("height")]).toEqual(["44px", "44px"]);
    expect(rule("sections/zoneReplay.css", ".zone-replay input").getPropertyValue("min-height")).toBe("44px");
  });

  it("reserves room for the tab bar only where the tab bar shows", () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const css = readFileSync(resolve(root, "src/ledger.css"), "utf8");
    // The reserve is one custom property: zero by default, the bar's height
    // on a shell that carries has-tabs. Screens and toasts read it.
    expect(css).toContain(".ot { --tabbar-h: 0px; }");
    expect(css).toMatch(/\.ot\.has-tabs \{ --tabbar-h: \d+px; \}/);
    expect(css).toMatch(/\.main \{[^}]*var\(--tabbar-h\)[^}]*safe-area-inset-bottom/);
    expect(css).toMatch(/\.legacy-screen \{[^}]*var\(--tabbar-h\)/);
    const app = readFileSync(resolve(root, "src/App.jsx"), "utf8");
    expect(app).toContain('isDesktop ? "" : " has-tabs"');
  });
});
