// @vitest-environment node
// Each native target ships its own privacy manifest. App Store Connect
// rejects a bundle that calls a required-reason API its manifest does not
// declare, so scripts/check-privacy-manifests.mjs follows the Xcode build
// phases to the sources each target compiles (the quality gate runs it).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { apiUses, findProblems, loadTargets, nativeTargets, parsePlist, stripComments } from "../../scripts/check-privacy-manifests.mjs";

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

    // Run through a symlinked path (macOS /tmp and /var are symlinks), the
    // check still runs instead of exiting 0 without a word.
    writeFileSync(join(scratch, "Widget/PrivacyInfo.xcprivacy"), manifest());
    symlinkSync(join(root, "scripts"), join(scratch, "scripts"), "dir");
    const linked = spawnSync(process.execPath, [join(scratch, "scripts/check-privacy-manifests.mjs"), project], { encoding: "utf8" });
    expect(linked.status).toBe(1);
    expect(linked.stderr).toMatch(/Widget: .*uses systemUptime/);
  });

  it("checks nothing when another script imports it", () => {
    scratch = mkdtempSync(join(tmpdir(), "privacy-manifest-"));
    const importer = join(scratch, "importer.mjs");
    writeFileSync(importer, `import { findProblems } from ${JSON.stringify(pathToFileURL(script).href)};\nconsole.log(typeof findProblems);\n`);
    const imported = spawnSync(process.execPath, [importer], { encoding: "utf8" });
    expect(imported.status).toBe(0);
    expect(imported.stdout).toBe("function\n");
    expect(imported.stderr).toBe("");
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

  // A counted set reads wrist motion from Start until that count ends. Free
  // lifting listens for the whole workout and asks for the activity type, so
  // the Motion & Fitness prompt has to cover both. The privacy policy says
  // the same in more detail (netlify/tests/legal-pages.test.js).
  it("says in the Motion & Fitness prompt when the Watch reads wrist motion", () => {
    const prompt = info("WatchApp").NSMotionUsageDescription;
    for (const words of ["sets you choose to count", "throughout a free lifting workout",
      "walking, running, cycling and driving", "No set is logged until you confirm it"]) expect(prompt).toContain(words);
    // One Action button press can log an estimate the athlete hasn't looked at, so the prompt can't promise a check.
    expect(prompt).not.toMatch(/You check every count/);
  });

  it("shows no beta labels on the Watch", () => {
    for (const name of readdirSync(ios("WatchApp")).filter(file => file.endsWith(".swift"))) {
      expect(readFileSync(ios("WatchApp/" + name), "utf8"), name).not.toMatch(/"[^"\n]*\bbeta\b[^"\n]*"/i);
    }
  });
});

// No Swift toolchain runs these HealthKit and WatchConnectivity classes in
// CI, so pin the order of the calls that keep their state and records safe.
describe("native Health and Watch session handling", () => {
  const swift = path => stripComments(readFileSync(ios(path), "utf8"));
  // The text between the first "{" at or after `from` and its matching "}".
  const block = (source, from) => {
    const open = source.indexOf("{", from);
    let depth = 0;
    for (let at = open; at < source.length; at++) {
      if (source[at] === "{") depth++;
      else if (source[at] === "}" && --depth === 0) return source.slice(open + 1, at);
    }
    throw new Error("unbalanced braces after offset " + from);
  };
  const body = (source, signature) => {
    const at = source.search(signature);
    expect(at, String(signature)).toBeGreaterThan(-1);
    return block(source, at);
  };
  // The compilation conditions a Release configuration sets. The App Store and TestFlight builds are
  // Release builds, so a block that needs any other condition (DEBUG, or one that only the owner's
  // personal build sets) is not in the public app.
  const releaseConditions = () => new Set([...readFileSync(ios("App.xcodeproj/project.pbxproj"), "utf8")
    .matchAll(/isa = XCBuildConfiguration;([\s\S]*?)\bname = (\w+);/g)].filter(([, , name]) => name === "Release")
    .flatMap(([, settings]) => (settings.match(/SWIFT_ACTIVE_COMPILATION_CONDITIONS = "?([^";]*)"?;/)?.[1] || "").split(/\s+/).filter(Boolean)));
  // Whether a Release build compiles an #if condition: false when it needs a condition no Release
  // configuration sets, true when it needs only the absence of one, null when that can't be told
  // (a condition Release sets somewhere, or a platform or import check). With `platform`, the system
  // the file's target is built for, a platform check is settled too: the public app runs on that
  // system, on a device and never in the simulator.
  const compiled = (text, release, platform) => {
    const tokens = text.match(/&&|\|\||[!()]|[A-Za-z_]\w*|[^\s&|!()]+/g) || [];
    let at = 0;
    const atom = () => {
      const token = tokens[at++];
      if (token === "!") { const value = atom(); return value === null ? null : !value; }
      if (token === "(") { const value = either(); at++; return value; }
      if (tokens[at] === "(") {
        // os(watchOS), canImport(Darwin), swift(>=6): skip the call.
        const from = at;
        for (let depth = 0; at < tokens.length;) {
          if (tokens[at] === "(") depth++;
          if (tokens[at++] === ")" && --depth === 0) break;
        }
        if (platform && token === "os" && at - from === 3) return tokens[from + 1] === platform;
        if (platform && token === "targetEnvironment") return false;
        return null;
      }
      if (token === "true" || token === "false") return token === "true";
      return /^[A-Za-z_]\w*$/.test(token) && !release.has(token) ? false : null;
    };
    const both = () => {
      let value = atom();
      while (tokens[at] === "&&") { at++; const next = atom(); value = value === false || next === false ? false : value === null || next === null ? null : true; }
      return value;
    };
    const either = () => {
      let value = both();
      while (tokens[at] === "||") { at++; const next = both(); value = value === true || next === true ? true : value === null || next === null ? null : false; }
      return value;
    };
    return either();
  };
  // A Swift source as the public build compiles it: lines in a branch no Release build compiles
  // become empty, and so do the #if lines themselves. When it can't be told, every branch stays.
  const publicBuild = (source, release, platform) => {
    const open = [];
    return source.split("\n").map(line => {
      const directive = line.match(/^\s*#(if|elseif|else|endif)\b(.*)$/);
      if (!directive) return open.every(block => block.live) ? line : "";
      const [, word, rest] = directive;
      if (word === "endif") open.pop();
      else if (word === "if") {
        const value = compiled(rest, release, platform);
        open.push({ settled: value === true, live: value !== false });
      } else {
        const block = open.at(-1);
        const value = word === "else" ? true : compiled(rest, release, platform);
        block.live = !block.settled && value !== false;
        block.settled ||= value === true;
      }
      return "";
    }).join("\n");
  };
  // Every file the Watch target compiles, ios/App/Shared included, without comments, as the public build
  // compiles it for a Watch: a branch for another system, or for the simulator, is not in view.
  const watchCode = () => {
    const release = releaseConditions();
    return Object.fromEntries(nativeTargets().find(target => target.name === "WatchApp").sources
      .map(path => [path.slice(ios("").length + 1), publicBuild(stripComments(readFileSync(path, "utf8")), release, "watchOS")]));
  };

  // The Motion & Fitness prompt and the privacy policy describe the public app, so the three tests
  // after this one read the Watch app as the App Store build compiles it. Code that only a debug
  // build or the owner's personal build compiles is left out, and nothing else is.
  it("leaves out of the public build only what no Release build compiles", () => {
    const release = new Set(["SHIPPED"]);
    const lines = text => publicBuild(text, release).split("\n").filter(line => line.trim());
    expect(lines("a\n#if PERSONAL && DEBUG\nb\n#else\nc\n#endif\nd")).toEqual(["a", "c", "d"]);
    expect(lines("#if DEBUG\na\n#elseif PERSONAL\nb\n#endif\nc")).toEqual(["c"]);
    expect(lines("#if PERSONAL && DEBUG\na\n#elseif PERSONAL\nb\n#else\nc\n#endif")).toEqual(["c"]);
    expect(lines("#if !DEBUG\na\n#else\nb\n#endif")).toEqual(["a"]);
    expect(lines("#if !(PERSONAL && DEBUG)\na\n#else\nb\n#endif\n#if false\nc\n#endif\n#if true\nd\n#else\ne\n#endif")).toEqual(["a", "d"]);
    // A condition a Release build can meet, or one about the platform, keeps every branch in view.
    expect(lines("#if SHIPPED\na\n#else\nb\n#endif")).toEqual(["a", "b"]);
    expect(lines("#if os(watchOS) || os(iOS)\na\n#endif\n#if canImport(Darwin)\nb\n#else\nc\n#endif")).toEqual(["a", "b", "c"]);
    expect(lines("#if DEBUG || os(watchOS)\na\n#endif\n#if DEBUG && os(watchOS)\nb\n#endif\n#if SHIPPED && !DEBUG\nc\n#endif")).toEqual(["a", "c"]);
    // An inner block is out when its outer block is.
    expect(lines("#if DEBUG\n#if os(watchOS)\na\n#else\nb\n#endif\n#else\n#if PERSONAL\nc\n#else\nd\n#endif\n#endif")).toEqual(["d"]);
    // Read for the Watch, a branch for another system or for the simulator is out as well. An import check still can't be told.
    const watch = text => publicBuild(text, release, "watchOS").split("\n").filter(line => line.trim());
    expect(watch("#if os(iOS)\na\n#else\nb\n#endif\n#if os(watchOS) || os(iOS)\nc\n#endif\n#if !os(watchOS)\nd\n#endif")).toEqual(["b", "c"]);
    expect(watch("#if os(watchOS) && DEBUG\na\n#elseif os(watchOS)\nb\n#endif\n#if targetEnvironment(simulator)\nc\n#else\nd\n#endif")).toEqual(["b", "d"]);
    expect(watch("#if canImport(Darwin)\na\n#else\nb\n#endif\n#if os(watchOS) && canImport(Darwin)\nc\n#endif")).toEqual(["a", "b", "c"]);
    // The line count is kept, so a later failure still points at the right line.
    expect(publicBuild("a\n#if DEBUG\nb\n#endif\nc", release).split("\n")).toEqual(["a", "", "", "", "c"]);
    // No Release configuration in this project sets a condition, so DEBUG and the personal build's
    // conditions are all out. One added here would bring that code into the public app.
    expect([...releaseConditions()]).toEqual([]);
  });

  // The Motion & Fitness prompt and the privacy policy say the Watch reads
  // wrist motion in a set the athlete chooses to count and for the length of
  // a free lifting workout, and nowhere else. If another part of the Watch
  // app starts reading motion, another Core Motion service is added, or free
  // lifting stops being the only workout that listens on its own, both texts
  // need new wording in the same change.
  it("reads wrist motion only in the rep counter and in free lifting", () => {
    const code = watchCode();
    const coreMotion = {};
    for (const [name, text] of Object.entries(code)) {
      const types = [...new Set(text.match(/\bCM[A-Z][A-Za-z]+\b/g) || [])].sort();
      if (types.length || /\bimport\s+CoreMotion\b/.test(text)) coreMotion[name] = types;
    }
    expect(coreMotion).toEqual({
      "WatchApp/FreeLiftMotionSession.swift": ["CMMotionActivityManager", "CMMotionManager"],
      // Asks the system for the athlete's Motion & Fitness answer and reads no motion; the next test pins that.
      "WatchApp/MotionAccess.swift": ["CMAuthorizationStatus", "CMMotionActivityManager", "CMMotionManager"],
      "WatchApp/RepCounterView.swift": ["CMMotionManager"],
    });
    // The activities both texts name.
    expect(code["WatchApp/FreeLiftMotionSession.swift"]).toContain(
      "state.confidence == .high && (state.walking || state.running || state.cycling || state.automotive)");
    // One listener, started in one place, only in free lifting, stopped at Finish.
    const all = Object.values(code).join("\n");
    const store = code["WatchApp/SessionStore.swift"];
    expect(all.match(/\bFreeLiftMotionSession\(/g)).toHaveLength(1);
    expect(all.match(/\.start\(owner:/g)).toHaveLength(1);
    expect(body(store, /func listenForFreeSet\(\)/)).toMatch(
      /^\s*guard [^{]*\blet free = session\.free\b[^{]*else \{ return \}\s+freeMotion\.start\(owner: owner\)\s*$/);
    expect(body(store, /func finish\(_ summary: WorkoutSummary\)/)).toMatch(/if session\.free != nil \{\s+freeMotion\.stop\(\)/);
    // One Start per count, and closing the counter stops the reading.
    const counter = code["WatchApp/RepCounterView.swift"];
    expect(counter.match(/\bcapture\.start\(/g)).toHaveLength(1);
    expect(counter).toMatch(/\.onDisappear \{\s+WatchLiftMirror\.shared\.liveReps = nil\s+capture\.stopUpdates\(\)/);
    // Which Core Motion calls each reader makes, and which activities free lifting looks at.
    const members = text => [...new Set(text.match(/\b(?:motion|activity|state)\.\w+/g) || [])].sort();
    const session = code["WatchApp/FreeLiftMotionSession.swift"];
    expect(members(session)).toEqual(["activity.startActivityUpdates", "activity.stopActivityUpdates",
      "motion.deviceMotionUpdateInterval", "motion.isDeviceMotionAvailable", "motion.startDeviceMotionUpdates",
      "motion.stopDeviceMotionUpdates", "state.automotive", "state.confidence", "state.cycling", "state.running", "state.walking"]);
    expect(members(counter)).toEqual(["motion.deviceMotionUpdateInterval", "motion.isDeviceMotionAvailable",
      "motion.startDeviceMotionUpdates", "motion.stopDeviceMotionUpdates"]);
    // No other sensor stream and no activity history anywhere in the Watch app, whatever the variable
    // is called. stopUpdates is the rep counter's own function.
    expect([...new Set(all.match(/\b(?:start|stop|query)\w*(?:Updates|Starting)\b/g) || [])].sort()).toEqual([
      "startActivityUpdates", "startDeviceMotionUpdates", "stopActivityUpdates", "stopDeviceMotionUpdates", "stopUpdates"]);
    expect(all).not.toMatch(/\.(?:accelerometerData|gyroData|magnetometerData|deviceMotion)\b/);
    // Stopping really stops the sensors, and Finish reaches the function that stops the listener.
    expect(body(session, /func stop\(\)/)).toMatch(/motion\.stopDeviceMotionUpdates\(\)\s+activity\.stopActivityUpdates\(\)/);
    expect(body(counter, /func stopUpdates\(\)/)).toContain("motion.stopDeviceMotionUpdates()");
    expect(body(code["WatchApp/WorkoutManager.swift"], /func finishFreeLift\(id: String\)/)).toMatch(/store\.finish\(summary\)/);
    // Neither reader restarts itself: each start is declared once and called once.
    expect(all.match(/\bstart\(owner:/g)).toHaveLength(2);
    expect(counter.match(/\bstart\(calibration:/g)).toHaveLength(2);
    expect(counter.match(/\bbeginSampling\(\)/g)).toHaveLength(3);
  });

  // With Motion & Fitness off for the app the Watch reads no wrist motion, in the rep counter or in
  // free lifting, says why, and leaves manual logging alone. The privacy policy says so too
  // (netlify/tests/legal-pages.test.js). No Watch runs these files in CI, so the lines that keep the
  // promise are pinned here. The rule itself, which answers mean off, is run by
  // ios/Tests/MotionAccessTests.swift where there is a Swift compiler, and pinned here for where there is none.
  it("reads no wrist motion while Motion & Fitness is off for the app", () => {
    const code = watchCode();
    const all = Object.values(code).join("\n");
    const access = code["WatchApp/MotionAccess.swift"];
    const session = code["WatchApp/FreeLiftMotionSession.swift"];
    const counter = code["WatchApp/RepCounterView.swift"];
    const offText = "Motion & Fitness is off for this app, so wrist motion isn’t read. Turn it on in privacy settings to count reps and find sets.";
    const waitingText = "Allow Motion & Fitness to find sets, or log sets manually.";

    // The check and its two readers are in view exactly as the App Store build for the Watch compiles them. None
    // has a condition this test can't settle, so a check can't sit in a branch the Watch never compiles and count.
    const release = releaseConditions();
    for (const name of ["MotionAccess", "FreeLiftMotionSession", "RepCounterView"]) {
      const conditions = stripComments(readFileSync(ios(`WatchApp/${name}.swift`), "utf8")).match(/^\s*#(?:if|elseif)\b.*$/gm) || [];
      for (const condition of conditions) expect(compiled(condition.replace(/^\s*#\w+/, ""), release, "watchOS"), `${name}: ${condition.trim()}`).not.toBeNull();
    }

    // Only the Watch app compiles the check, and it does compile it. Its fixture stays in the Swift run, straight
    // after the free-motion fixture and outside the part of the script that only a Mac runs.
    const file = ios("WatchApp/MotionAccess.swift");
    expect(nativeTargets().filter(target => target.sources.includes(file)).map(target => target.name)).toEqual(["WatchApp"]);
    expect(readFileSync(ios("App.xcodeproj/project.pbxproj"), "utf8").match(/MotionAccess\.swift in Sources \*\/ = \{isa = PBXBuildFile;/g)).toHaveLength(1);
    const script = readFileSync(join(root, "scripts/test-watch-workouts.sh"), "utf8");
    expect(script).toContain(
      '\n"$out/free-motion"\nswiftc ios/App/WatchApp/MotionAccess.swift ios/Tests/MotionAccessTests.swift -o "$out/motion-access"\n"$out/motion-access"\n');
    // The script stops at the first fixture that fails, so a failing one can't be passed over.
    expect(script.startsWith("#!/bin/sh\nset -eu\n")).toBe(true);

    // Checking asks the system for its two answers and touches nothing else in Core Motion. It makes
    // no manager, so a check can't start a sensor or put the system's question by itself.
    expect([...new Set(access.match(/\bCM\w+(?:\.\w+|\s*\()?/g))].sort()).toEqual([
      "CMAuthorizationStatus", "CMMotionActivityManager.authorizationStatus", "CMMotionManager.authorizationStatus"]);
    expect(access.match(/\bimport\b.*/g)).toEqual(["import CoreMotion"]);
    // Core Motion is imported for the Watch alone: the fixture compiles this file for machines that aren't a Watch,
    // and a Linux one has no Core Motion to import.
    expect(readFileSync(file, "utf8").startsWith("#if os(watchOS)\nimport CoreMotion\n#endif\n")).toBe(true);
    // Both answers reach the rule: the sensors answer where the system has one, the activity answer always.
    expect(body(access, /static var current: MotionAccess/)).toMatch(new RegExp(String.raw`^\s*var sensors: Answer\?\s+`
      + String.raw`if #available\(watchOS 27\.2, \*\) \{ sensors = answer\(CMMotionManager\.authorizationStatus\) \}\s+`
      + String.raw`return decide\(activity: answer\(CMMotionActivityManager\.authorizationStatus\(\)\), sensors: sensors\)\s*$`));
    // Each system status means what it says: "restricted" and "denied" are never read as "not asked".
    expect(body(access, /private static func answer\(_ status: CMAuthorizationStatus\) -> Answer/)).toMatch(new RegExp(
      String.raw`^\s*switch status \{\s+case \.notDetermined: return \.notAsked\s+case \.restricted: return \.restricted\s+`
      + String.raw`case \.denied: return \.refused\s+case \.authorized: return \.allowed\s+@unknown default: return \.notAsked\s+\}\s*$`));
    expect(access.match(/\bstatic var current\b/g)).toHaveLength(1);
    // The rule: one no or system-wide restriction from either answer is off, otherwise one yes is allowed. And
    // the step: off never reads, and a reader that can put the system's question waits for the answer.
    expect(body(access, /static func decide\(activity: Answer, sensors: Answer\?\) -> MotionAccess/)).toMatch(new RegExp(
      String.raw`^\s*let answers = \[activity, sensors\]\s+if answers\.contains\(\.refused\) \|\| answers\.contains\(\.restricted\) \{ return \.off \}\s+`
      + String.raw`return answers\.contains\(\.allowed\) \? \.allowed : \.notAsked\s*$`));
    expect(body(access, /func step\(canAsk: Bool\) -> Step/)).toMatch(
      /^\s*switch self \{\s+case \.off: return \.stop\s+case \.allowed: return \.read\s+case \.notAsked: return canAsk \? \.wait : \.read\s+\}\s*$/);
    // Both readers compare the step with ==. The step is a plain list of three, and no function in the file
    // writes a comparison of its own, so == is the one Swift makes for it.
    expect(access).toContain("enum Step: Equatable { case stop, read, wait }\n");
    expect(access).not.toMatch(/\bfunc\s*(?:==|!=|~=)/);
    // The fixture that runs the rule still tries every pair of answers and every step, with no branch or early way out.
    const fixture = stripComments(readFileSync(join(root, "ios/Tests/MotionAccessTests.swift"), "utf8"));
    expect(fixture).toMatch(/for activity in Answer\.allCases \{\s+for sensors in sensorAnswers \{[^}]*\bprecondition\(decided == expected, /);
    expect(fixture).toContain("precondition(seen == [.off: 14, .allowed: 4, .notAsked: 2])");
    expect(fixture.match(/\bprecondition\(/g)).toHaveLength(18);
    expect(fixture).not.toMatch(/\b(?:return|exit|break|continue|guard|if|try)\b/);
    // Both readers ask that one check. Nothing else on the Watch is named MotionAccess, so no type of a
    // reader's own can stand in front of it, and nothing outside the file adds to it.
    const elsewhere = Object.entries(code).filter(([name]) => name !== "WatchApp/MotionAccess.swift").map(([, text]) => text).join("\n");
    expect([...new Set(elsewhere.match(/\bMotionAccess\b(?:\.\w+)*/g))].sort()).toEqual([
      "MotionAccess.current.step", "MotionAccess.offText", "MotionAccess.waitingText"]);
    expect(access.match(/\b(?:enum|struct|class|actor|protocol|typealias|extension)\s+MotionAccess\b/g)).toEqual(["enum MotionAccess", "extension MotionAccess"]);

    // Free lifting looks at the answer before it makes a capture or starts either sensor, and off ends the start there.
    // A start for the owner already being listened to changes nothing; any other start stops what ran before it.
    const start = body(session, /func start\(owner: String\)/);
    expect(start).toMatch(new RegExp(String.raw`^\s*if isListening && self\.owner == owner \{ return \}\s+stop\(\)\s+`
      + String.raw`guard !owner\.isEmpty else \{[^}]*\}\s+guard motion\.isDeviceMotionAvailable else \{[^}]*\}\s+`
      + String.raw`let step = MotionAccess\.current\.step\(canAsk: CMMotionActivityManager\.isActivityAvailable\(\)\)\s+`
      + String.raw`if step == \.stop \{ status = MotionAccess\.offText; return \}\s+`
      + String.raw`self\.owner = owner\s+let capture = FreeLiftCapture\(\)\s+self\.capture = capture\s+isListening = true\s+`
      + String.raw`if CMMotionActivityManager\.isActivityAvailable\(\) \{\s+activity\.startActivityUpdates\(`));
    // Until the athlete has answered the system's question, device motion stays off and no "no samples" timeout runs.
    expect(start).toMatch(/if step == \.read \{ read\(for: capture\) \} else \{ status = MotionAccess\.waitingText \}\s+checkAccess\(for: capture\)\s*$/);
    expect(start).not.toMatch(/startDeviceMotionUpdates|deviceMotionUpdateInterval|startupTimeout|asyncAfter/);
    // Device motion starts in one function, reached from the start and from the re-check and nowhere else.
    const read = body(session, /private func read\(for capture: FreeLiftCapture\)/);
    expect(session.match(/startDeviceMotionUpdates/g)).toHaveLength(1);
    expect(session.match(/startActivityUpdates/g)).toHaveLength(1);
    // Its three ways out besides Finish, each for the capture that is current and no other: no sample in 10
    // seconds stops both sensors, an error from the sensor stops both, and the first sample calls the 10 seconds
    // off so that listening lasts.
    const current = String.raw`guard let self, self\.capture === capture else \{ return \}\s+`;
    expect(read).toMatch(new RegExp(String.raw`^\s*reading = true\s+status = "Listening for 3 or more rhythmic reps\."\s+`
      + String.raw`let timeout = DispatchWorkItem \{ \[weak self, weak capture\] in\s+`
      + String.raw`guard let self, let capture, self\.capture === capture else \{ return \}\s+`
      + String.raw`self\.stop\(\)\s+self\.status = "No motion samples\. Retry or log manually\."\s+\}\s+`
      + String.raw`startupTimeout = timeout\s+DispatchQueue\.main\.asyncAfter\(deadline: \.now\(\) \+ 10, execute: timeout\)\s+`
      + String.raw`motion\.deviceMotionUpdateInterval = 1\.0 \/ 25\s+motion\.startDeviceMotionUpdates\(to: input\) \{ \[weak self\] sample, error in\s+`
      + String.raw`guard let sample, error == nil else \{\s+DispatchQueue\.main\.async \{ \[weak self\] in\s+${current}`
      + String.raw`self\.stop\(\)\s+self\.status = "Motion interrupted\. Retry or log manually\."\s+\}\s+return\s+\}\s+`
      + String.raw`if !capture\.received \{\s+capture\.received = true\s+DispatchQueue\.main\.async \{ \[weak self\] in\s+${current}`
      + String.raw`self\.startupTimeout\?\.cancel\(\)\s+self\.startupTimeout = nil\s+\}\s+\}\s+guard !capture\.offered else \{ return \}\s`));
    expect(session.match(/\bread\(for\b/g)).toHaveLength(3);
    // Every 2 seconds while a capture is current: off stops both sensors and says why, a yes that
    // arrives late starts the reading once, and a capture that is no longer current is left alone.
    expect(body(session, /private func checkAccess\(for capture: FreeLiftCapture\)/)).toMatch(new RegExp(
      String.raw`^\s*let check = DispatchWorkItem \{ \[weak self, weak capture\] in\s+`
      + String.raw`guard let self, let capture, self\.capture === capture else \{ return \}\s+`
      + String.raw`switch MotionAccess\.current\.step\(canAsk: CMMotionActivityManager\.isActivityAvailable\(\)\) \{\s+`
      + String.raw`case \.stop:\s+self\.stop\(\)\s+self\.status = MotionAccess\.offText\s+return\s+`
      + String.raw`case \.read:\s+if !self\.reading \{ self\.read\(for: capture\) \}\s+case \.wait:\s+break\s+\}\s+`
      + String.raw`self\.checkAccess\(for: capture\)\s+\}\s+accessCheck = check\s+`
      + String.raw`DispatchQueue\.main\.asyncAfter\(deadline: \.now\(\) \+ 2, execute: check\)\s*$`));
    expect(session.match(/\bcheckAccess\(for\b/g)).toHaveLength(3);
    // Stopping ends the re-check too, so it can't start a sensor after Finish.
    expect(body(session, /func stop\(\)/)).toMatch(/accessCheck\?\.cancel\(\)\s+accessCheck = nil\s+reading = false\s/);
    expect(body(session, /\bdeinit\b/)).toMatch(
      /^\s*startupTimeout\?\.cancel\(\)\s+accessCheck\?\.cancel\(\)\s+motion\.stopDeviceMotionUpdates\(\)\s+activity\.stopActivityUpdates\(\)\s*$/);
    // The re-check is declared, armed, and called off in stop() and deinit, and nowhere else. The flag that says
    // device motion is running is declared, set where it starts, read by the re-check and cleared in stop().
    expect(session.match(/\baccessCheck\b/g)).toHaveLength(5);
    expect(session.match(/\breading\b/g)).toHaveLength(4);
    // stop() is these lines and no others, so it has no early way out that leaves a sensor running. A found
    // set ends the listening through it, and Retry detection goes back to the start, where the answer is read.
    expect(body(session, /func stop\(\)/)).toMatch(new RegExp(
      String.raw`^\s*startupTimeout\?\.cancel\(\)\s+startupTimeout = nil\s+accessCheck\?\.cancel\(\)\s+accessCheck = nil\s+`
      + String.raw`reading = false\s+capture = nil\s+owner = nil\s+motion\.stopDeviceMotionUpdates\(\)\s+activity\.stopActivityUpdates\(\)\s+`
      + String.raw`isListening = false\s+candidate = nil\s+status = "Ready"\s*$`));
    expect(body(session, /private func offer\(/)).toMatch(/owned\.sourceOwner = owner\s+stop\(\)\s+status = "Set ready to review"\s+candidate = owned\s*$/);
    expect(code["WatchApp/FreeLiftWatchView.swift"]).toContain('Button("Retry detection") { store.listenForFreeSet() }');

    // The rep counter can't put the system's question, so only off stops it: at Start, again where the
    // sensor starts (up to 5 seconds later), and on every 50th sample (2 seconds at 25 Hz) after that.
    const off = String.raw`MotionAccess\.current\.step\(canAsk: false\) == \.stop`;
    const begin = body(counter, /func start\(calibration: RepCalibrationProfile\)/);
    expect(begin).toMatch(new RegExp(
      String.raw`^\s*stopUpdates\(\)\s+evidence = nil\s+if ${off} \{\s+fail\(MotionAccess\.offText\)\s+return\s+\}\s+guard motion\.isDeviceMotionAvailable\b`));
    // The 5 second wait before the sensor starts belongs to one count: closing the counter calls it off.
    expect(begin).toMatch(new RegExp(String.raw`let token = generation\s+scheduleTimeout\(after: 5\) \{ \[weak self\] in\s+`
      + String.raw`guard let self, self\.generation == token else \{ return \}\s+self\.beginSampling\(\)\s+\}\s+\} else \{\s+beginSampling\(\)\s+\}\s*$`));
    // From where the sensor starts to where a sample reaches the detector, nothing comes before the look at
    // the athlete's choice: a sample for a count that has ended is dropped, an error ends the count, and every
    // other sample is counted towards the next look.
    const sampling = body(counter, /private func beginSampling\(\)/);
    expect(counter.match(/startDeviceMotionUpdates/g)).toHaveLength(1);
    expect(sampling).toMatch(new RegExp(String.raw`^\s*if ${off} \{\s+fail\(MotionAccess\.offText\)\s+return\s+\}\s+samples = 0\s+phase = \.calibrating\s+`
      + String.raw`let token = generation\s+scheduleTimeout\(after: 20\) \{ \[weak self\] in\s+self\?\.fail\([^\n]*\)\s+\}\s+`
      + String.raw`motion\.deviceMotionUpdateInterval = 1 \/ 25\s+motion\.startDeviceMotionUpdates\(to: \.main\) \{ \[weak self\] sample, error in\s+`
      + String.raw`guard let self, self\.generation == token else \{ return \}\s+`
      + String.raw`if error != nil \{\s+if self\.phase == \.counting \{\s+self\.review\(interruption: true\)\s+`
      + String.raw`\} else \{\s+self\.fail\([^\n]*\)\s+\}\s+return\s+\}\s+`
      + String.raw`guard let sample else \{ return \}\s+self\.samples \+= 1\s+`
      + String.raw`if self\.samples % 50 == 0, ${off} \{\s+if self\.phase == \.counting \{\s+self\.review\(interruption: true\)\s+`
      + String.raw`\} else \{\s+self\.fail\(MotionAccess\.offText\)\s+\}\s+return\s+\}\s+let g = sample\.gravity\b`));
    // The count of samples is declared, set to zero for each count, added to and looked at, and nothing else
    // can hold it back from the 50th.
    expect(counter.match(/\bsamples\b/g)).toHaveLength(4);
    // Every way a count ends stops the sensor first. A failure then sets its text and the phase that shows
    // it, the review reads the detector only after the stop, and stopUpdates has no way out before the stop.
    expect(body(counter, /private func fail\(_ explanation: String\)/)).toMatch(/^\s*stopUpdates\(\)\s+message = explanation\s+phase = \.unavailable\s*$/);
    expect(body(counter, /func review\(interruption: Bool = false\)/)).toMatch(/^\s*guard phase == \.counting else \{ return \}\s+stopUpdates\(\)\s/);
    expect(body(counter, /func stopUpdates\(\)/)).toMatch(/^\s*generation \+= 1\s+timeout\?\.cancel\(\)\s+timeout = nil\s+motion\.stopDeviceMotionUpdates\(\)\s*$/);

    // What each reader can say. The off text is the shared one wherever off is the cause, and no
    // other hint blames Motion access: with access off, the off text is what shows.
    const check = "MotionAccess.current.step(canAsk: false) == .stop";
    expect([...counter.matchAll(/\bfail\((.*)\)$/gm)].map(match => match[1])).toEqual([
      "MotionAccess.offText",
      '"Motion sensing is unavailable on this watch. Enter reps in the set logger."',
      "MotionAccess.offText",
      `${check} ? MotionAccess.offText : "Couldn’t find a still starting position. Hold the starting pose and retry."`,
      `${check} ? MotionAccess.offText : "Motion data is unavailable. Enter reps in the set logger."`,
      "MotionAccess.offText",
    ]);
    expect([...session.matchAll(/\bstatus = ("[^"\n]*"|[\w.]+)/g)].map(match => match[1])).toEqual([
      '"Ready"',
      '"Open the iPhone app to load your account."',
      '"Motion unavailable. Log sets manually."',
      "MotionAccess.offText",
      "MotionAccess.waitingText",
      '"Listening for 3 or more rhythmic reps."',
      '"No motion samples. Retry or log manually."',
      '"Motion interrupted. Retry or log manually."',
      "MotionAccess.offText",
      '"Set ready to review"',
      '"Ready"',
      '"No clear rep pattern. Log manually or keep lifting."',
    ]);
    // Each reader sets its text whole, in the places listed above and in review(interruption:), and adds
    // nothing to it afterwards. Each screen shows that text as it is, so a screen has no hint of its own either.
    expect(session.match(/\bstatus\b/g)).toHaveLength(12);
    expect(counter.match(/\bmessage\b/g)).toHaveLength(5);
    const shown = (text, name) => text.match(new RegExp(String.raw`.*\b${name}\b.*`, "g")).map(line => line.trim());
    expect(shown(code["WatchApp/FreeLiftWatchView.swift"], String.raw`motion\.status`)).toEqual(["} footer: { Text(motion.status) }"]);
    expect(shown(counter, String.raw`capture\.message`)).toEqual([
      "Text(capture.phase == .ready ? exercise.startCue : capture.message)", "Text(capture.message).font(.footnote)"]);
    // One copy of each text about the setting, in the shared file, and the old hints are gone.
    expect(all.match(/"[^"\n]*(?:Motion & Fitness|Motion access|privacy settings|wrist motion)[^"\n]*"/gi)).toEqual([`"${offText}"`, `"${waitingText}"`]);
    expect(access).toContain(`static let offText = "${offText}"`);
    expect(access).toContain(`static let waitingText = "${waitingText}"`);
    // Nothing else on the Watch speaks of Motion access, permission or settings in words of its own.
    expect(all).not.toMatch(/Check Motion|Motion (?:access|permission|settings)/i);
  });

  // The policy says raw motion readings are never saved or sent. The Watch
  // app has no logging and no network code, and the types that hold raw
  // samples can't be encoded, so a reading has no way out by accident.
  it("gives raw wrist motion no way to be logged, encoded or sent", () => {
    const all = Object.values(watchCode()).join("\n");
    expect(all).not.toMatch(/\b(print|debugPrint|dump|NSLog|os_log)\(|\bLogger\(|\bURLSession\b/);
    for (const type of ["FreeLiftSample", "FreeLiftSetDetector", "FreeLiftCapture", "RepMotionDetector", "ArcRepTracker",
      "ArcTempoTracker", "VerticalRepTracker", "RepCapture"]) {
      const declared = all.match(new RegExp(`\\b(?:struct|class) ${type}\\b[^{]*\\{`));
      expect(declared, type).toBeTruthy();
      expect(declared[0], type).not.toMatch(/\b(Codable|Encodable)\b/);
      expect(all, type).not.toMatch(new RegExp(`\\bextension\\s+${type}\\b[^{]*\\b(?:Codable|Encodable)\\b`));
    }
    // Every way the Watch app sends to the iPhone or writes a file. A new one needs a look at the
    // Motion & Fitness prompt and the privacy policy: what it carries must not include raw motion readings.
    const count = pattern => (all.match(pattern) || []).length;
    expect(Object.fromEntries(["transferUserInfo", "transferFile", "sendMessage", "sendMessageData", "updateApplicationContext",
      "transferCurrentComplicationUserInfo", "sendToRemoteWorkoutSession", "replyHandler"]
      .map(name => [name, count(new RegExp(`\\b${name}\\(`, "g"))]))).toEqual({ transferUserInfo: 4, transferFile: 1, sendMessage: 0,
      sendMessageData: 0, updateApplicationContext: 0, transferCurrentComplicationUserInfo: 0, sendToRemoteWorkoutSession: 1, replyHandler: 3 });
    expect(count(/\.write\(to/g)).toBe(2);
    expect(all).not.toMatch(/https?:\/\/|\b(?:FileHandle|OutputStream|NWConnection)\b/);
  });

  it("asks Health about read types added since runs were turned on, before reading them", () => {
    const runs = swift("App/RunsPlugin.swift");
    expect(body(runs, /private func requestNewReadTypes\(\) async/)).toMatch(
      /getRequestStatusForAuthorization\(toShare: \[\], read: types\)[\s\S]*guard status == \.shouldRequest else \{ return \}\s+try\? await health\.requestAuthorization\(toShare: \[\], read: types\)/);
    for (const [method, read] of [["recentRuns", "self.health.execute(query)"], ["runDetail", "await self.workout(id)"],
      ["cardioFitness", "await self.quantitySamples("]]) {
      const code = body(runs, new RegExp(`@objc func ${method}\\(`));
      const ask = code.indexOf("await self.requestNewReadTypes()");
      expect(ask, method).toBeGreaterThan(-1);
      expect(ask, method).toBeLessThan(code.indexOf(read));
    }
  });

  it.each(["WatchApp/CardioWorkoutView.swift", "WatchApp/WorkoutManager.swift", "App/PhoneLiftMirror.swift"])(
    "touches %s state only on the main queue in HealthKit callbacks", path => {
      const source = swift(path);
      const callbacks = [...source.matchAll(/func workout(Session|Builder\w*)\(/g)];
      expect(callbacks.length).toBeGreaterThan(0);
      for (const callback of callbacks) {
        let outside = block(source, callback.index);
        for (let hop = outside.indexOf("DispatchQueue.main.async"); hop > -1; hop = outside.indexOf("DispatchQueue.main.async")) {
          const inner = block(outside, hop);
          outside = outside.slice(0, hop) + outside.slice(outside.indexOf(inner, hop) + inner.length + 1);
        }
        expect(outside, callback[0]).not.toMatch(/\bself\b|\b(session|builder|record)\b/);
      }
    });

  it("cancels older week transfers once a newer week is on its way to the Watch", () => {
    const flush = body(swift("App/WatchLink.swift"), /private func flushPlan\(\)/);
    const stale = flush.indexOf("let stale = session.outstandingFileTransfers.filter { $0.file.metadata?[\"week\"] as? Bool == true }");
    expect(stale).toBeGreaterThan(-1);
    expect(stale).toBeLessThan(flush.indexOf("session.transferFile(url, metadata: [\"week\": true])"));
    expect(flush).toMatch(/try session\.updateApplicationContext\(context\)\s+unsentPlan = nil\s+for transfer in stale \{\s+transfer\.cancel\(\)\s+try\? FileManager\.default\.removeItem\(at: transfer\.file\.fileURL\)/);
  });

  it("queues a planned lift's finish before Health closes its workout", () => {
    const finish = body(swift("WatchApp/WorkoutManager.swift"), /func finishPlannedLift\(\) -> Bool/);
    expect(finish).toMatch(/guard phase == \.running else \{ return false \}/);
    expect(finish).toMatch(/end \{ _ in \}\s+if let summary \{ store\.finish\(summary\) \}\s+return true/);
    const end = body(swift("WatchApp/TodayView.swift"), /private func endWorkout\(\)/);
    expect(end).toContain("if workout.finishPlannedLift() { store.endRest() }");
    expect(end).not.toMatch(/workout\.end\s*\{/);
  });
});
