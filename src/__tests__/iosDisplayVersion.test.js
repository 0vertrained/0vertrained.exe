// @vitest-environment node
// The iPhone app shows the version the App Store shows (Xcode's marketing
// version and build number), not package.json's web version.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { iosDisplayVersion } from "../../scripts/ios-display-version.mjs";

describe("the iPhone app's version", () => {
  it("is Xcode's marketing version and build number when the Xcode build exports them", () => {
    expect(iosDisplayVersion({ MARKETING_VERSION: "1.0", CURRENT_PROJECT_VERSION: "2" }, "20.0.0")).toBe("1.0 (2)");
    expect(iosDisplayVersion({ MARKETING_VERSION: "1.2.3", CURRENT_PROJECT_VERSION: "14.1" }, "20.0.0")).toBe("1.2.3 (14.1)");
    expect(iosDisplayVersion({ MARKETING_VERSION: "1.0" }, "20.0.0")).toBe("1.0");
  });

  it("falls back to package.json outside Xcode or with a value it can't show", () => {
    expect(iosDisplayVersion({}, "20.0.0")).toBe("20.0.0");
    expect(iosDisplayVersion({ MARKETING_VERSION: "$(MARKETING_VERSION)", CURRENT_PROJECT_VERSION: "1" }, "20.0.0")).toBe("20.0.0");
    expect(iosDisplayVersion({ MARKETING_VERSION: "1.0", CURRENT_PROJECT_VERSION: "<b>" }, "20.0.0")).toBe("1.0");
  });

  it("is what the iPhone web build defines, while the web keeps package.json's", () => {
    const script = readFileSync("scripts/build-ios-web.mjs", "utf8");
    expect(script).toContain("__APP_VERSION__: JSON.stringify(iosDisplayVersion(process.env, pkg.version))");
    expect(readFileSync("vite.config.js", "utf8")).toContain("__APP_VERSION__: JSON.stringify(pkg.version)");
  });
});
