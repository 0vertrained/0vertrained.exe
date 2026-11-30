import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const base = resolve(dirname(fileURLToPath(import.meta.url)), "../../ios/App");
const project = readFileSync(resolve(base, "App.xcodeproj/project.pbxproj"), "utf8");
const targets = {
  App: ["504EC3061FED79650016851F", "504EC3021FED79650016851F"],
  WatchApp: ["FF2C3C4CC3F8B1BAB583026E", "B7A2249C7E67C266BE1875CA"],
  RestActivity: ["82136B49D5A936FFBD4A6F95", "BB3976B126A8E80FF3D37F5B"],
  WatchWidgets: ["D7DFE88014AE6D92CAC38C93", "4A23FBD5338016D48762707C"],
};

function decode(element) {
  if (element.tagName === "array") return [...element.children].map(decode);
  if (element.tagName === "dict") {
    const entries = [...element.children];
    return Object.fromEntries(entries.filter((_, i) => i % 2 === 0)
      .map((key, i) => [key.textContent, decode(entries[i * 2 + 1])]));
  }
  if (element.tagName === "true" || element.tagName === "false") return element.tagName === "true";
  return element.textContent;
}

function manifest(target) {
  const xml = readFileSync(resolve(base, target, "PrivacyInfo.xcprivacy"), "utf8");
  const parsed = new DOMParser().parseFromString(xml, "application/xml");
  expect(parsed.querySelector("parsererror")).toBeNull();
  return decode(parsed.documentElement.firstElementChild);
}

function projectObject(id) {
  const start = project.indexOf(id + " /*", project.indexOf("/* Begin PBXGroup section */"));
  // A group may appear first in its parent's child list. Only select definitions.
  const definition = project.slice(start).match(new RegExp(id + " /\\* [^*]+ \\*/ = \\{([^}]+)\\}"));
  expect(definition, id).toBeTruthy();
  return definition[1];
}

describe("native App Store privacy manifests", () => {
  it.each(Object.entries(targets))("packages the manifest from %s in its own target", (target, [group, phase]) => {
    const groupBody = projectObject(group);
    expect(groupBody).toContain("path = " + target + ";");
    const ref = groupBody.match(/([A-F0-9]{24}) \/\* PrivacyInfo\.xcprivacy \*\//)[1];
    const built = project.match(new RegExp("([A-F0-9]{24}) /\\* PrivacyInfo\\.xcprivacy in Resources \\*/ = \\{isa = PBXBuildFile; fileRef = " + ref))[1];
    const resources = projectObject(phase);
    expect(resources.match(/PrivacyInfo\.xcprivacy in Resources/g)).toHaveLength(1);
    expect(resources).toContain(built);
  });

  it("checks web storage before opening the iPhone logger, including on retry", () => {
    const scene = readFileSync(resolve(base, "App/SceneDelegate.swift"), "utf8");
    expect(scene).toMatch(/try PrivateWorkoutStorage\.excludeWebData\(in: library\)\s+window\.rootViewController = AppViewController\(\)/);
    expect(scene).toContain("screen.retry =");
    const plist = readFileSync(resolve(base, "App/Info.plist"), "utf8");
    expect(plist).not.toMatch(/<key>(UISceneStoryboardFile|UIMainStoryboardFile)<\/key>/);
  });

  it.each(Object.keys(targets))("declares only approved reasons and tracking settings for %s", target => {
    const value = manifest(target);
    expect(value.NSPrivacyTracking).toBe(false);
    expect(value.NSPrivacyTrackingDomains || []).toEqual([]);
    const uses = Object.fromEntries(value.NSPrivacyAccessedAPITypes.map(
      entry => [entry.NSPrivacyAccessedAPIType.replace("NSPrivacyAccessedAPICategory", ""), entry.NSPrivacyAccessedAPITypeReasons],
    ));
    const app = target === "App" || target === "WatchApp";
    expect(uses).toEqual({
      UserDefaults: app ? ["CA92.1", "1C8F.1"] : ["1C8F.1"],
      ...(target === "App" && { SystemBootTime: ["35F9.1"] }),
    });
    const disclosures = value.NSPrivacyCollectedDataTypes;
    for (const item of disclosures) {
      expect(item.NSPrivacyCollectedDataTypeTracking).toBe(false);
      expect(item.NSPrivacyCollectedDataTypeLinked).toBe(true);
      expect(item.NSPrivacyCollectedDataTypePurposes.length).toBeGreaterThan(0);
    }
    const names = disclosures.map(item => item.NSPrivacyCollectedDataType.replace("NSPrivacyCollectedDataType", ""));
    if (target === "App") {
      expect(names).toEqual(expect.arrayContaining(["UserID", "Health", "Fitness", "PreciseLocation", "PurchaseHistory", "ProductInteraction", "CrashData"]));
    } else if (target === "WatchApp") {
      expect(names).toEqual(expect.arrayContaining(["UserID", "Health", "Fitness"]));
    } else {
      expect(names).toEqual([]);
    }
  });
});
