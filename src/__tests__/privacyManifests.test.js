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
  // (a condition Release sets somewhere, or a platform or import check).
  const compiled = (text, release) => {
    const tokens = text.match(/&&|\|\||[!()]|[A-Za-z_]\w*|[^\s&|!()]+/g) || [];
    let at = 0;
    const atom = () => {
      const token = tokens[at++];
      if (token === "!") { const value = atom(); return value === null ? null : !value; }
      if (token === "(") { const value = either(); at++; return value; }
      if (tokens[at] === "(") {
        // os(watchOS), canImport(Darwin), swift(>=6): skip the call.
        for (let depth = 0; at < tokens.length;) {
          if (tokens[at] === "(") depth++;
          if (tokens[at++] === ")" && --depth === 0) break;
        }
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
  const publicBuild = (source, release) => {
    const open = [];
    return source.split("\n").map(line => {
      const directive = line.match(/^\s*#(if|elseif|else|endif)\b(.*)$/);
      if (!directive) return open.every(block => block.live) ? line : "";
      const [, word, rest] = directive;
      if (word === "endif") open.pop();
      else if (word === "if") {
        const value = compiled(rest, release);
        open.push({ settled: value === true, live: value !== false });
      } else {
        const block = open.at(-1);
        const value = word === "else" ? true : compiled(rest, release);
        block.live = !block.settled && value !== false;
        block.settled ||= value === true;
      }
      return "";
    }).join("\n");
  };
  // Every file the Watch target compiles, ios/App/Shared included, without comments, as the public build compiles it.
  const watchCode = () => {
    const release = releaseConditions();
    return Object.fromEntries(nativeTargets().find(target => target.name === "WatchApp").sources
      .map(path => [path.slice(ios("").length + 1), publicBuild(stripComments(readFileSync(path, "utf8")), release)]));
  };

  // The Motion & Fitness prompt and the privacy policy describe the public app, so the two tests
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
