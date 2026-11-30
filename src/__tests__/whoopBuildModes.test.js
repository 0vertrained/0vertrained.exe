import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const project = "ios/App/App.xcodeproj";
const settings = readFileSync(`${project}/project.pbxproj`, "utf8");

describe("WHOOP Xcode build modes", () => {
  it.each([
    ["App", "Debug"],
    ["App Personal", "PersonalDebug"],
  ])("%s selects the intended Run build and archives the public Release build", (name, runConfiguration) => {
    const xml = readFileSync(`${project}/xcshareddata/xcschemes/${name}.xcscheme`, "utf8");
    const scheme = new DOMParser().parseFromString(xml, "application/xml");
    expect(scheme.querySelector("LaunchAction")?.getAttribute("buildConfiguration")).toBe(runConfiguration);
    expect(scheme.querySelector("ArchiveAction")?.getAttribute("buildConfiguration")).toBe("Release");
    expect(scheme.querySelector("BuildActionEntry[buildForArchiving='YES'] BuildableReference")?.getAttribute("BlueprintName")).toBe("App");
  });

  it("limits the personal sync compiler condition to the iPhone personal debug build", () => {
    // Include project-level flags and the embedded Watch and widget targets in the check.
    const configs = [...settings.matchAll(/isa = XCBuildConfiguration;([\s\S]*?)\bname = (\w+);/g)];
    const personal = configs.filter(([, body]) => body.includes("PERSONAL_WHOOP_SYNC"));
    expect(personal).toHaveLength(1);
    const [, body, name] = personal[0];
    expect(name).toBe("PersonalDebug");
    expect(body).toContain("INFOPLIST_FILE = App/Info.plist;");
    expect(body).toMatch(/SWIFT_ACTIVE_COMPILATION_CONDITIONS = "[^"]*\bDEBUG\b[^"]*"/);
    expect(body).toMatch(/SWIFT_ACTIVE_COMPILATION_CONDITIONS = "[^"]*\bPERSONAL_WHOOP_SYNC\b[^"]*"/);
    expect(configs.some(([, config, label]) => label === "Release" && config.includes("INFOPLIST_FILE = App/Info.plist;"))).toBe(true);
  });
});
