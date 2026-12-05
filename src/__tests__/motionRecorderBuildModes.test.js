// The wrist motion recorder (docs/personal-motion-recorder.md) stores raw
// motion, which the public app says it never does. It exists only in the
// developer's own PersonalDebug build. These checks fail if its compile
// condition reaches any other build, or if any recorder code sits outside it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nativeTargets } from "../../scripts/check-privacy-manifests.mjs";

const FLAG = "MOTION_RECORDER";
const CONDITION = `#if ${FLAG} && DEBUG`;
const project = "ios/App/App.xcodeproj";
const settings = readFileSync(`${project}/project.pbxproj`, "utf8");
const count = (text, part) => text.split(part).length - 1;

const SKIP = new Set(["node_modules", ".git", "Pods", "build", ".build", "DerivedData", "SourcePackages", "xcuserdata", "public", "dist"]);
function walk(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name) || entry.name.endsWith(".xcassets")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, found);
    else if (entry.isFile()) found.push(path.split("\\").join("/"));
  }
  return found.sort();
}

// Every file in the working copy that could take part in a build or be
// committed, wherever it sits: a Makefile at the top, a settings file in a
// new folder, or one in a folder git ignores, such as Pods. Left out are
// only what git ignores as installed or built output, test reports,
// recordings and local secrets, the .claude folder with its other working
// copies, what Xcode keeps for one user, and pictures, sound, film, fonts,
// PDFs, archives and logs.
const IGNORED = new Set(["node_modules", ".git", ".claude", "dist", ".netlify", "coverage", "artifacts", "playwright-report", "test-results",
  "motion-recordings", "DerivedData", "xcuserdata", "ios/App/build", "ios/App/output"]);
const OPAQUE = /\.(png|jpe?g|gif|webp|ico|icns|mp4|mov|mp3|wav|pdf|zip|gz|woff2?|ttf|otf|otmr|log)$/i;
function everyFile(dir = ".", found = [], own = false) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = entry.name;
    const path = dir === "." ? name : `${dir}/${name}`;
    if (!(own && name === "xcuserdata") && (IGNORED.has(name) || IGNORED.has(path) || /\.(xcassets|xcappdata)$/.test(name))) continue;
    if (entry.isDirectory()) everyFile(path, found, own);
    else if (entry.isFile() && !OPAQUE.test(name) && !name.startsWith(".env") && name !== ".DS_Store") found.push(path);
  }
  return found.sort();
}

/**
 * For each line of a Swift file, whether it starts as code. A line that
 * starts inside a block comment or a multi-line string is text to the
 * compiler, whatever it looks like.
 */
function startsAsCode(source) {
  const starts = [];
  let comments = 0;
  let text = false;
  for (const line of source.split("\n")) {
    starts.push(comments === 0 && !text);
    let quoted = false;
    for (let at = 0; at < line.length; at++) {
      const two = line.slice(at, at + 2);
      if (comments > 0) {
        // Swift's block comments nest.
        if (two === "/*") { comments++; at++; } else if (two === "*/") { comments--; at++; }
      } else if (text) {
        if (line.startsWith('"""', at)) { text = false; at += 2; } else if (line[at] === "\\") at++;
      } else if (quoted) {
        if (line[at] === "\\") at++; else if (line[at] === '"') quoted = false;
      } else if (two === "//") break;
      else if (two === "/*") { comments = 1; at++; }
      else if (line.startsWith('"""', at)) { text = true; at += 2; }
      else if (line[at] === '"') quoted = true;
    }
  }
  return starts;
}

/**
 * Every line of a Swift file that names the recorder or its condition where
 * it must not. Only the first branch of `#if MOTION_RECORDER && DEBUG` may
 * name the recorder's types, which all start with MotionRecord.
 */
function recorderLeaks(source) {
  const leaks = [];
  const open = [];
  const code = startsAsCode(source);
  source.split("\n").forEach((text, index) => {
    const line = text.trim();
    // A condition written inside a comment or a string guards nothing.
    const directive = code[index] ? line : "";
    if (directive.startsWith("#if ")) open.push({ recorder: directive === CONDITION, first: true });
    else if (directive.startsWith("#elseif ") || directive === "#else") { if (open.length) open[open.length - 1].first = false; }
    else if (directive === "#endif") open.pop();
    const inside = open.some(block => block.recorder && block.first);
    const closing = open.length > 0 && open[open.length - 1].recorder && !open[open.length - 1].first;
    if (line.includes(FLAG)) {
      // The condition is only ever written in full. `#elseif MOTION_RECORDER`
      // and its #error are what make a build with the condition and no DEBUG fail.
      const allowed = code[index] && (line === CONDITION || (closing && (line === `#elseif ${FLAG}` || line.startsWith(`#error("${FLAG} is for the personal debug build only.`))));
      if (!allowed) leaks.push(`${index + 1}: ${line}`);
    } else if (/MotionRecord/.test(line) && !inside) leaks.push(`${index + 1}: ${line}`);
  });
  return leaks;
}

describe("motion recorder build modes", () => {
  it("keeps the compile condition to the two personal debug configurations", () => {
    const configs = [...settings.matchAll(/isa = XCBuildConfiguration;([\s\S]*?)\bname = (\w+);/g)];
    expect(configs.map(([, , name]) => name)).toEqual(expect.arrayContaining(["Debug", "Release", "PersonalDebug"]));
    const flagged = configs.filter(([, body]) => body.includes(FLAG));
    expect(flagged.map(([, , name]) => name)).toEqual(["PersonalDebug", "PersonalDebug"]);
    expect(flagged.map(([, body]) => body.match(/\sINFOPLIST_FILE = (\S+);/)?.[1]).sort()).toEqual(["App/Info.plist", "WatchApp/Info.plist"]);
    for (const [, body] of flagged) {
      // Set once, as a compilation condition, next to DEBUG.
      expect(count(body, FLAG)).toBe(1);
      expect(body).toMatch(/SWIFT_ACTIVE_COMPILATION_CONDITIONS = "(?=[^"]*\bDEBUG\b)[^"]*\bMOTION_RECORDER\b[^"]*";/);
    }
    for (const [, body, name] of configs) if (name !== "PersonalDebug") expect(body, name).not.toContain(FLAG);
    // Nowhere else in the project: no project-level setting, build phase script or other flag.
    expect(count(settings, FLAG)).toBe(2);
  });

  it("sets no Swift condition in a Release build, and none anywhere that is not written out in full", () => {
    // A condition put together from a variable, such as MOTION_$(SUFFIX),
    // names the recorder without spelling it. So every value is listed here.
    const personal = { "App/Info.plist": '"DEBUG PERSONAL_WHOOP_SYNC MOTION_RECORDER"', "WatchApp/Info.plist": '"DEBUG MOTION_RECORDER"' };
    const configs = [...settings.matchAll(/isa = XCBuildConfiguration;([\s\S]*?)\bname = (\w+);/g)];
    expect(configs).toHaveLength(15);
    let set = 0;
    for (const [, body, name] of configs) {
      const plist = body.match(/\sINFOPLIST_FILE = (\S+);/)?.[1];
      const where = `${name} of ${plist || "the project"}`;
      const conditions = [...body.matchAll(/\sSWIFT_ACTIVE_COMPILATION_CONDITIONS = ([^;]*);/g)].map(([, value]) => value);
      const flags = [...body.matchAll(/\sOTHER_SWIFT_FLAGS = ([^;]*);/g)].map(([, value]) => value);
      set += conditions.length + flags.length;
      if (name === "Release") {
        expect(conditions.filter(value => value !== '""'), where).toEqual([]);
        expect(flags, where).toEqual([]);
        expect(body, where).not.toContain("baseConfigurationReference");
      } else {
        expect(conditions, where).toEqual([(name === "PersonalDebug" && personal[plist]) || "DEBUG"]);
        expect(flags.filter(value => value !== '"$(inherited) \\"-D\\" \\"COCOAPODS\\" \\"-DDEBUG\\""'), where).toEqual([]);
      }
    }
    // None set any other way: for one SDK only, at the project's top, or in a build phase.
    expect(count(settings, "SWIFT_ACTIVE_COMPILATION_CONDITIONS") + count(settings, "OTHER_SWIFT_FLAGS")).toBe(set);
    // The one settings file the project reads sets neither.
    expect([...new Set(settings.match(/[\w.-]+\.xcconfig\b/g))]).toEqual(["debug.xcconfig", "text.xcconfig"]);
    expect(count(settings, "text.xcconfig")).toBe(1);
    expect(readFileSync("ios/debug.xcconfig", "utf8")).not.toMatch(/SWIFT|OTHER_/);
  });

  it("runs the personal Watch build from its own scheme and archives the public Release build", () => {
    const xml = readFileSync(`${project}/xcshareddata/xcschemes/WatchApp Personal.xcscheme`, "utf8");
    const scheme = new DOMParser().parseFromString(xml, "application/xml");
    expect(scheme.querySelector("LaunchAction")?.getAttribute("buildConfiguration")).toBe("PersonalDebug");
    expect(scheme.querySelector("ArchiveAction")?.getAttribute("buildConfiguration")).toBe("Release");
    expect(scheme.querySelector("ProfileAction")?.getAttribute("buildConfiguration")).toBe("Release");
    expect([...scheme.querySelectorAll("BuildableReference")].map(reference => reference.getAttribute("BlueprintName"))).toEqual(["WatchApp", "WatchApp", "WatchApp"]);
  });

  it("archives and profiles the public Release build from every scheme, shared or not", () => {
    // Archiving PersonalDebug is the one way the recorder could reach a build
    // that is handed out. A scheme that is not shared is never committed, but
    // on the Mac that holds it, it archives just the same.
    const schemes = everyFile("ios", [], true).filter(path => path.endsWith(".xcscheme"));
    expect(schemes).toEqual(expect.arrayContaining(["App", "App Personal", "WatchApp Personal"].map(name => `${project}/xcshareddata/xcschemes/${name}.xcscheme`)));
    for (const path of schemes) {
      const scheme = new DOMParser().parseFromString(readFileSync(path, "utf8"), "application/xml");
      for (const action of ["ArchiveAction", "ProfileAction"]) {
        expect(scheme.querySelector(action)?.getAttribute("buildConfiguration"), `${path} ${action}`).toBe("Release");
      }
    }
  });

  it("keeps the condition and the personal configuration's name out of every other file in the repository", () => {
    // These two compile the replay bench and the fixtures with swiftc. Neither builds an app.
    const tools = ["scripts/motion-bench.sh", "scripts/test-watch-workouts.sh"];
    // Swift in the app is read line by line further down, the project file
    // above, and the two tests that read it name what they look for.
    const read = path => !(path.startsWith("ios/App/") && path.endsWith(".swift")) && !path.endsWith("/project.pbxproj") &&
      !["src/__tests__/motionRecorderBuildModes.test.js", "src/__tests__/whoopBuildModes.test.js"].includes(path);
    const files = everyFile().filter(read);
    // A test that reads the project's build settings as text may name the setting it reads. It builds
    // nothing, and it is still read here for the condition and the personal configuration's name.
    const settingReaders = ["src/__tests__/privacyManifests.test.js"];
    expect(files).toEqual(expect.arrayContaining(["scripts/bundle-ios-web.sh", "scripts/ios-archive-config.mjs", "scripts/build-ios-web.mjs",
      "scripts/quality-gate.mjs", ".github/workflows/ci.yml", "ios/debug.xcconfig", "ios/App/WatchApp/Info.plist", "ios/Bench/MotionBench.swift",
      `${project}/xcshareddata/xcschemes/App.xcscheme`, `${project}/xcshareddata/xcschemes/WatchApp Personal.xcscheme`,
      "package.json", "capacitor.config.json", "netlify.toml", "vite.config.js", "docs/personal-motion-recorder.md", ...tools]));
    // A build can be pointed at the recorder by naming the personal
    // configuration as well as by setting its condition. Outside the project
    // and its schemes, these are the only lines that name it.
    const named = {
      "scripts/bundle-ios-web.sh": ['if [ "$CONFIGURATION" = PersonalDebug ]; then'],
      "scripts/test-watch-workouts.sh": ["# No app is built here: the two conditions are the ones PersonalDebug sets."],
    };
    for (const path of files) {
      const text = readFileSync(path, "utf8");
      const lines = text.split("\n").map(line => line.trim());
      // A page of documentation builds nothing.
      if (path.endsWith(".md")) continue;
      // No command line or settings file sets a Swift condition of any name,
      // so none can spell the recorder's in parts.
      if (!settingReaders.includes(path)) expect(/SWIFT_ACTIVE_COMPILATION_CONDITIONS|OTHER_SWIFT_FLAGS/.test(text), path).toBe(false);
      // A scheme names a configuration for each action; the tests above read those.
      if (!path.endsWith(".xcscheme")) expect(lines.filter(line => line.includes("PersonalDebug")), path).toEqual(named[path] || []);
      if (!tools.includes(path)) expect(text.includes(FLAG), path).toBe(false);
      else {
        const flagged = lines.filter(line => line.includes(FLAG));
        expect(flagged.length, path).toBeGreaterThan(0);
        for (const line of flagged) expect(line, path).toMatch(/^(if )?swiftc (-O |-typecheck )?(-D DEBUG )?-D MOTION_RECORDER "|^echo "/);
      }
    }
    // The one line that sets the condition without DEBUG is the check that such a build fails.
    const bare = tools.flatMap(path => readFileSync(path, "utf8").split("\n")).filter(line => line.includes(`-D ${FLAG}`) && !line.includes("-D DEBUG"));
    expect(bare.map(line => line.trim())).toEqual([`if swiftc -typecheck -D ${FLAG} "$recording" 2>/dev/null; then`]);
  });

  it("finds recorder code outside the condition", () => {
    const guarded = `${CONDITION}\nlet recorder = MotionRecorder.shared\n#if os(watchOS)\nMotionRecorder.shared.stamp("x")\n#endif\n#else\nlet motion = CMMotionManager()\n#endif\n`;
    expect(recorderLeaks(guarded)).toEqual([]);
    expect(recorderLeaks("let recorder = MotionRecorder.shared\n")).toEqual(["1: let recorder = MotionRecorder.shared"]);
    expect(recorderLeaks("// see MotionRecordingStore\n")).toHaveLength(1);
    expect(recorderLeaks(`${CONDITION}\n#else\nMotionRecorder.shared.stamp("x")\n#endif\n`)).toHaveLength(1);
    expect(recorderLeaks(`${CONDITION}\n#endif\nMotionRecorderLink()\n`)).toHaveLength(1);
    expect(recorderLeaks("#if DEBUG\nMotionRecorderLink()\n#endif\n")).toHaveLength(1);
    // The condition written any other way would let the recorder into a build without DEBUG.
    for (const line of [`#if ${FLAG}`, `#if DEBUG || ${FLAG}`, `#if !${FLAG}`, `#if ${FLAG} && DEBUG // personal`, `#elseif ${FLAG}`]) {
      expect(recorderLeaks(`${line}\n#endif\n`), line).toHaveLength(1);
    }
    expect(recorderLeaks(`${CONDITION}\n#elseif ${FLAG}\n#error("${FLAG} is for the personal debug build only. Take it out of this build configuration.")\n#endif\n`)).toEqual([]);
  });

  it("does not take a condition inside a comment or a string for a real one", () => {
    const call = "let recorder = MotionRecorder.shared";
    // The compiler sees the call with no condition round it. Both the
    // condition that is only text and the call are reported.
    for (const [opening, closing] of [["/*", "*/"], ["/* a /* b */", "*/"], ['let note = """', '"""'], ["/* a", "b */"]]) {
      const source = `${opening}\n${CONDITION}\n${closing}\n${call}\n${opening}\n#endif\n${closing}\n`;
      expect(recorderLeaks(source), opening).toEqual([`2: ${CONDITION}`, `4: ${call}`]);
    }
    // A real block's end hidden the same way does not close it.
    expect(recorderLeaks(`${CONDITION}\n/*\n#endif\n*/\n${call}\n#endif\n`)).toEqual([]);
    expect(recorderLeaks(`${CONDITION}\n/*\n#else\n*/\n${call}\n#endif\n${call}\n`)).toEqual([`7: ${call}`]);
    // What only looks like the start of a comment or of a long string is neither.
    for (const line of ['let path = "/*"', 'let path = "a // b /* c"', "let half = 1 // then /* nothing", 'let quote = "\\"/*"', '/* one line */ let empty = """ """']) {
      expect(recorderLeaks(`${line}\n${CONDITION}\n${call}\n#endif\n`), line).toEqual([]);
      expect(recorderLeaks(`${CONDITION}\n${line}\n#endif\n${call}\n`), line).toEqual([`4: ${call}`]);
    }
    // A comment in the real block may name the recorder; one outside may not.
    expect(recorderLeaks(`${CONDITION}\n/*\n see MotionRecordingStore\n*/\n#endif\n`)).toEqual([]);
    expect(recorderLeaks("/*\n see MotionRecordingStore\n*/\n")).toEqual(["2: see MotionRecordingStore"]);
  });

  it("keeps every Swift use of the recorder inside the condition", () => {
    const sources = walk("ios/App").filter(path => path.endsWith(".swift"));
    const ending = `#elseif ${FLAG}\n#error("${FLAG} is for the personal debug build only. Take it out of this build configuration.")\n#endif\n`;
    const whole = [];
    const hooked = [];
    for (const path of sources) {
      const source = readFileSync(path, "utf8");
      expect(recorderLeaks(source), path).toEqual([]);
      if (!source.includes(CONDITION)) continue;
      if (!/\/MotionRecord[A-Za-z]*\.swift$/.test(path)) { hooked.push(path); continue; }
      // A recorder-only file is one block from its first line to its last,
      // and refuses to compile when the condition is set without DEBUG.
      whole.push(path);
      expect(source.startsWith(CONDITION + "\n"), path).toBe(true);
      expect(source.endsWith(ending), path).toBe(true);
      expect(count(source, CONDITION), path).toBe(1);
    }
    expect(whole).toEqual(["ios/App/App/MotionRecordingInbox.swift", "ios/App/Shared/MotionRecording.swift", "ios/App/WatchApp/MotionRecorder.swift"]);
    // The places that hand the recorder a tap or a sample. A new one belongs in this list.
    expect(hooked).toEqual(["ios/App/App/WatchLink.swift", "ios/App/WatchApp/FreeLiftMotionSession.swift", "ios/App/WatchApp/RepCounterView.swift",
      "ios/App/WatchApp/SessionStore.swift", "ios/App/WatchApp/TodayView.swift"]);
  });

  it("compiles the recorder into the iPhone and Watch apps only, and the bench into neither", () => {
    const members = {};
    for (const target of nativeTargets()) {
      for (const path of target.sources.map(source => source.split("\\").join("/"))) {
        expect(path.includes("/ios/Bench/") || path.includes("/ios/Tests/"), path).toBe(false);
        const name = path.match(/\/(MotionRecord[A-Za-z]*\.swift)$/)?.[1];
        if (name) members[name] = [...(members[name] || []), target.name].sort();
      }
    }
    expect(members).toEqual({
      "MotionRecording.swift": ["App", "WatchApp"],
      "MotionRecordingInbox.swift": ["App"],
      "MotionRecorder.swift": ["WatchApp"],
    });
  });

  it("keeps recordings out of the repository", () => {
    const ignored = readFileSync(".gitignore", "utf8").split("\n");
    expect(ignored).toEqual(expect.arrayContaining(["motion-recordings/", "*.otmr", "*.xcappdata/"]));
    // What the check of every other file does not open is never committed either.
    expect(ignored).toEqual(expect.arrayContaining(["node_modules/", "dist/", ".netlify/", "coverage/", "artifacts/", "playwright-report/", "test-results/",
      ".env", ".env.*", "*.log", ".DS_Store"]));
    expect(readFileSync("ios/.gitignore", "utf8").split("\n")).toEqual(expect.arrayContaining(["App/build", "App/output", "DerivedData", "xcuserdata"]));
    // The bench reads from, and tells the owner to save into, the ignored folder.
    expect(readFileSync("ios/Bench/MotionBench.swift", "utf8")).toContain('static let defaultFolder = "motion-recordings"');
  });
});
