// @vitest-environment node
// Each native target ships its own privacy manifest. App Store Connect
// rejects a bundle that calls a required-reason API its manifest does not
// declare, so scripts/check-privacy-manifests.mjs follows the Xcode build
// phases to the sources each target compiles (the quality gate runs it).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { apiUses, findProblems, loadTargets, nativeTargets, parsePlist } from "../../scripts/check-privacy-manifests.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const script = join(root, "scripts/check-privacy-manifests.mjs");
const ios = path => join(root, "ios/App", path);

const manifest = (...entries) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>NSPrivacyTracking</key>
	<false/>
	<key>NSPrivacyAccessedAPITypes</key>
	<array>${entries.map(([category, ...reasons]) => `
		<dict>
			<key>NSPrivacyAccessedAPIType</key>
			<string>NSPrivacyAccessedAPICategory${category}</string>
			<key>NSPrivacyAccessedAPITypeReasons</key>
			<array>${reasons.map(reason => `<string>${reason}</string>`).join("")}</array>
		</dict>`).join("")}
	</array>
</dict>
</plist>
`;

const timer = "import Foundation\n// systemUptime is read below.\nlet now = ProcessInfo.processInfo.systemUptime\n";

describe("native privacy manifest check", () => {
  let scratch;
  afterEach(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); scratch = undefined; });

  it("follows each target's build phases to its sources and manifest", () => {
    const targets = Object.fromEntries(nativeTargets().map(target => [target.name, target]));
    expect(Object.keys(targets)).toEqual(["App", "WatchApp", "RestActivity", "WatchWidgets"]);
    for (const [name, target] of Object.entries(targets)) expect(target.manifest).toBe(ios(name + "/PrivacyInfo.xcprivacy"));
    expect(targets.App.sources).toEqual(expect.arrayContaining([ios("App/ClimbTreadmill.swift"), ios("Shared/DayCards.swift")]));
    expect(targets.WatchApp.sources).toEqual(expect.arrayContaining([ios("WatchApp/StartLiftIntent.swift"), ios("Shared/PrivateWorkoutStorage.swift")]));
    expect(targets.WatchApp.sources).not.toContain(ios("App/ClimbTreadmill.swift"));
    expect(targets.RestActivity.sources).toEqual(expect.arrayContaining([ios("RestActivity/TodayWidget.swift"), ios("Shared/TodayTimeline.swift")]));
    expect(targets.WatchWidgets.sources).toEqual(expect.arrayContaining([ios("WatchWidgets/WatchWidgets.swift"), ios("Shared/DayCards.swift")]));
  });

  it("finds every required-reason API the repository's targets use declared", () => {
    expect(findProblems(loadTargets())).toEqual([]);
  });

  it("names the target, file, line and category of an undeclared use", () => {
    const target = {
      name: "Fixture",
      manifest: { path: join(root, "Fixture/PrivacyInfo.xcprivacy"), xml: manifest(["UserDefaults", "CA92.1"]) },
      sources: [{ path: join(root, "Fixture/Timer.swift"), text: timer }],
    };
    expect(findProblems([target])).toEqual([
      "Fixture: Fixture/Timer.swift:3 uses systemUptime (NSPrivacyAccessedAPICategorySystemBootTime), but Fixture/PrivacyInfo.xcprivacy does not declare it.",
    ]);
    target.manifest.xml = manifest(["UserDefaults", "CA92.1"], ["SystemBootTime", "35F9.1"]);
    expect(findProblems([target])).toEqual([]);
  });

  it("rejects a missing manifest and reasons Apple accepts only for another category", () => {
    const sources = [{ path: join(root, "Fixture/Store.swift"), text: "let defaults = UserDefaults(suiteName: group)\n" }];
    expect(findProblems([{ name: "Bare", manifest: null, sources }])).toEqual([
      "Bare: Fixture/Store.swift:1 uses UserDefaults (NSPrivacyAccessedAPICategoryUserDefaults), but the target copies no PrivacyInfo.xcprivacy into its bundle.",
    ]);
    const wrong = { path: join(root, "Fixture/PrivacyInfo.xcprivacy"), xml: manifest(["UserDefaults", "35F9.1"], ["DiskSpace"]) };
    const problems = findProblems([{ name: "Wrong", manifest: wrong, sources }]);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/NSPrivacyAccessedAPICategoryUserDefaults the reason 35F9\.1/);
    expect(problems[1]).toMatch(/NSPrivacyAccessedAPICategoryDiskSpace without a reason/);
  });

  it("recognizes each category's APIs outside comments", () => {
    const source = [
      "/* UserDefaults /* nested */ systemUptime */",
      "let attributes = try FileManager.default.attributesOfItem(atPath: path)",
      "let free = try url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])",
      "let modes = UITextInputMode.activeInputModes",
      "@AppStorage(\"units\") var units = \"lb\"",
      "let ticks = mach_absolute_time() // not UserDefaults",
      "let link = \"https://example.com\" // systemUptime",
    ].join("\n");
    expect(apiUses(source).map(({ category, line }) => [category.replace("NSPrivacyAccessedAPICategory", ""), line])).toEqual([
      ["FileTimestamp", 2], ["DiskSpace", 3], ["ActiveKeyboards", 4], ["UserDefaults", 5], ["SystemBootTime", 6],
    ]);
  });

  it("exits with an error from the command line until the manifest declares the use", () => {
    scratch = mkdtempSync(join(tmpdir(), "privacy-manifest-"));
    mkdirSync(join(scratch, "Fixture.xcodeproj"));
    mkdirSync(join(scratch, "Widget"));
    const project = join(scratch, "Fixture.xcodeproj/project.pbxproj");
    writeFileSync(project, `// !$*UTF8*$!
{
	archiveVersion = 1;
	objectVersion = 60;
	objects = {
		F1 /* Timer.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = Timer.swift; sourceTree = "<group>"; };
		F2 /* PrivacyInfo.xcprivacy */ = {isa = PBXFileReference; lastKnownFileType = text.xml; path = PrivacyInfo.xcprivacy; sourceTree = "<group>"; };
		B1 /* Timer.swift in Sources */ = {isa = PBXBuildFile; fileRef = F1 /* Timer.swift */; };
		B2 /* PrivacyInfo.xcprivacy in Resources */ = {isa = PBXBuildFile; fileRef = F2 /* PrivacyInfo.xcprivacy */; };
		G0 = {isa = PBXGroup; children = (G1 /* Widget */, ); sourceTree = "<group>"; };
		G1 /* Widget */ = {isa = PBXGroup; children = (F1, F2, ); path = Widget; sourceTree = "<group>"; };
		S1 /* Sources */ = {isa = PBXSourcesBuildPhase; files = (B1 /* Timer.swift in Sources */, ); };
		R1 /* Resources */ = {isa = PBXResourcesBuildPhase; files = (B2, ); };
		T1 /* Widget */ = {isa = PBXNativeTarget; buildPhases = (S1, R1, ); name = Widget; };
		P0 /* Project object */ = {isa = PBXProject; mainGroup = G0; projectDirPath = ""; targets = (T1 /* Widget */, ); };
	};
	rootObject = P0 /* Project object */;
}
`);
    writeFileSync(join(scratch, "Widget/Timer.swift"), timer);
    writeFileSync(join(scratch, "Widget/PrivacyInfo.xcprivacy"), manifest());
    const failed = spawnSync(process.execPath, [script, project], { encoding: "utf8" });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toMatch(/Widget: .*Widget\/Timer\.swift:3 uses systemUptime \(NSPrivacyAccessedAPICategorySystemBootTime\)/);
    writeFileSync(join(scratch, "Widget/PrivacyInfo.xcprivacy"), manifest(["SystemBootTime", "35F9.1"]));
    const passed = spawnSync(process.execPath, [script, project], { encoding: "utf8" });
    expect(passed.status).toBe(0);
    expect(passed.stdout).toContain("Widget");
  });
});

describe("native permission and review declarations", () => {
  const info = target => parsePlist(readFileSync(ios(target + "/Info.plist"), "utf8"));

  it("declares that the iPhone app uses only exempt encryption", () => {
    expect(info("App").ITSAppUsesNonExemptEncryption).toBe(false);
  });

  it("names the workouts and daily data the iPhone app reads and saves in Health", () => {
    const { NSHealthShareUsageDescription: read, NSHealthUpdateUsageDescription: write } = info("App");
    for (const word of ["strength workouts", "runs", "walks", "hikes", "rides", "rows", "swims", "distance", "heart rate", "effort",
      "cardio fitness", "steps", "weight", "sleep", "resting heart rate", "HRV", "route"]) expect(read).toContain(word);
    for (const word of ["weight", "food totals", "lifts", "effort rating"]) expect(write).toContain(word);
  });

  it("names the measurements the Watch reads during lifts and cardio", () => {
    const { NSHealthShareUsageDescription: read, NSHealthUpdateUsageDescription: write } = info("WatchApp");
    for (const word of ["heart rate", "active energy", "distance", "workouts", "lifts", "cardio"]) expect(read).toContain(word);
    expect(write).toMatch(/lifts and cardio .* to Health/);
  });

  it("shows no beta labels on the Watch", () => {
    for (const name of readdirSync(ios("WatchApp")).filter(file => file.endsWith(".swift"))) {
      expect(readFileSync(ios("WatchApp/" + name), "utf8"), name).not.toMatch(/"[^"\n]*\bbeta\b[^"\n]*"/i);
    }
  });
});
