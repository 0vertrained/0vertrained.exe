#!/usr/bin/env node
// Checks that each native target's PrivacyInfo.xcprivacy declares every
// required-reason API category its own sources use. App Store Connect rejects
// a bundle that calls one of these APIs without a declared reason, and the
// targets compile different files (ios/App/Shared/* lands in several), so the
// check follows each target's Sources and Resources build phases in
// project.pbxproj. The patterns are deliberately broad: a match that is not a
// required-reason call should be renamed rather than declared.
// https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_PROJECT = join(root, "ios/App/App.xcodeproj/project.pbxproj");

/** Apple's categories, the reasons each accepts, and what marks a use. */
export const CATEGORIES = {
  NSPrivacyAccessedAPICategoryFileTimestamp: {
    reasons: ["DDA9.1", "C617.1", "3B52.1", "0A2A.1"],
    patterns: [
      /\.(creationDate|modificationDate)\b/,
      /\b(creationDate|contentModificationDate|attributeModificationDate|contentAccessDate|addedToDirectoryDate)Key\b/,
      /\bfile(Creation|Modification)Date\s*\(/,
      /\bNSFile(Creation|Modification)Date\b/,
      /\battributesOfItem\s*\(/,
      /\b(getattrlist|getattrlistbulk|fgetattrlist|getattrlistat|stat|fstat|fstatat|lstat)\s*\(/,
    ],
  },
  NSPrivacyAccessedAPICategorySystemBootTime: {
    reasons: ["35F9.1", "8FFB.1", "3D61.1"],
    patterns: [/\bsystemUptime\b/, /\bmach_absolute_time\b/],
  },
  NSPrivacyAccessedAPICategoryDiskSpace: {
    reasons: ["85F4.1", "E174.1", "7D9E.1", "B728.1"],
    patterns: [
      /\bvolume(Available|Total)Capacity\w*/,
      /\.system(Free)?Size\b/,
      /\bNSFileSystem(Free)?Size\b/,
      /\b(statfs|statvfs|fstatfs|fstatvfs)\s*\(/,
    ],
  },
  NSPrivacyAccessedAPICategoryActiveKeyboards: {
    reasons: ["3EC4.1", "54BD.1"],
    patterns: [/\bactiveInputModes\b/],
  },
  NSPrivacyAccessedAPICategoryUserDefaults: {
    reasons: ["CA92.1", "1C8F.1", "C56D.1", "AC6B.1"],
    patterns: [/\b(NS)?UserDefaults\b/, /@AppStorage\b/],
  },
};

const SOURCE_FILE = /\.(swift|m|mm|c|cc|cpp)$/;

/** Parses the old-style (OpenStep) property list Xcode writes. */
export function parseOpenStep(text) {
  let at = 0;
  const fail = message => { throw new Error(`project.pbxproj: ${message} at offset ${at}`); };
  const skip = () => {
    for (;;) {
      while (at < text.length && /\s/.test(text[at])) at++;
      if (text.startsWith("//", at)) {
        const end = text.indexOf("\n", at);
        at = end < 0 ? text.length : end + 1;
      } else if (text.startsWith("/*", at)) {
        const end = text.indexOf("*/", at + 2);
        if (end < 0) fail("unterminated comment");
        at = end + 2;
      } else return;
    }
  };
  const expect = char => {
    skip();
    if (text[at] !== char) fail(`expected "${char}"`);
    at++;
  };
  const string = () => {
    skip();
    if (text[at] === "\"") {
      at++;
      let out = "";
      while (text[at] !== "\"") {
        if (at >= text.length) fail("unterminated string");
        if (text[at] === "\\") {
          const escaped = text[at + 1];
          out += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped;
          at += 2;
        } else out += text[at++];
      }
      at++;
      return out;
    }
    const word = /[A-Za-z0-9_$+\-./:]+/y;
    word.lastIndex = at;
    const match = word.exec(text);
    if (!match) fail("expected a value");
    at = word.lastIndex;
    return match[0];
  };
  const value = () => {
    skip();
    if (text[at] === "{") {
      at++;
      const out = {};
      for (;;) {
        skip();
        if (text[at] === "}") { at++; return out; }
        const key = string();
        expect("=");
        out[key] = value();
        expect(";");
      }
    }
    if (text[at] === "(") {
      at++;
      const out = [];
      for (;;) {
        skip();
        if (text[at] === ")") { at++; return out; }
        out.push(value());
        skip();
        if (text[at] === ",") at++;
      }
    }
    return string();
  };
  const result = value();
  skip();
  if (at !== text.length) fail("unexpected trailing content");
  return result;
}

/**
 * Each native target with the source files it compiles and the privacy
 * manifest it copies into its bundle (absolute paths; manifest null if none).
 */
export function nativeTargets(projectFile = DEFAULT_PROJECT, text = readFileSync(projectFile, "utf8")) {
  const { objects, rootObject } = parseOpenStep(text);
  const project = objects[rootObject];
  const projectRoot = resolve(dirname(dirname(projectFile)), project.projectDirPath || "");
  const paths = new Map();
  const place = (id, parent) => {
    const item = objects[id];
    if (!item) return;
    let path = null;
    if (item.sourceTree === "<group>") path = parent === null ? null : join(parent, item.path || "");
    else if (item.sourceTree === "SOURCE_ROOT") path = join(projectRoot, item.path || "");
    else if (item.sourceTree === "<absolute>") path = item.path;
    if (path !== null) paths.set(id, path);
    for (const child of item.children || []) place(child, path);
  };
  place(project.mainGroup, projectRoot);
  const files = (phase, accept) => (phase.files || [])
    .map(id => paths.get(objects[id]?.fileRef))
    .filter(path => path && accept(path));
  return project.targets.map(id => {
    const target = objects[id];
    const phases = (target.buildPhases || []).map(phase => objects[phase]).filter(Boolean);
    const sources = phases.filter(phase => phase.isa === "PBXSourcesBuildPhase")
      .flatMap(phase => files(phase, path => SOURCE_FILE.test(path)));
    const manifests = phases.filter(phase => phase.isa === "PBXResourcesBuildPhase")
      .flatMap(phase => files(phase, path => path.endsWith("/PrivacyInfo.xcprivacy")));
    return { name: target.name, sources, manifest: manifests[0] || null };
  });
}

/** Decodes an XML property list's top-level value. */
export function parsePlist(xml) {
  const tokens = [...xml.replace(/<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<!--[\s\S]*?-->/g, "")
    .matchAll(/<(\/?)([A-Za-z]+)[^>]*?(\/?)>|([^<]+)/g)]
    .filter(token => token[4] === undefined || token[4].trim());
  let at = 0;
  const decode = text => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const text = () => (tokens[at]?.[4] !== undefined ? decode(tokens[at++][4].trim()) : "");
  const close = name => {
    const token = tokens[at++];
    if (!token || token[1] !== "/" || token[2] !== name) throw new Error(`plist: expected </${name}>`);
  };
  const value = () => {
    const token = tokens[at++];
    if (!token || token[4] !== undefined || token[1] === "/") throw new Error("plist: expected a value");
    const [, , name, selfClosing] = token;
    if (name === "true" || name === "false") {
      if (!selfClosing) close(name);
      return name === "true";
    }
    if (selfClosing) return name === "array" ? [] : name === "dict" ? {} : "";
    if (name === "plist") {
      const inner = value();
      close(name);
      return inner;
    }
    const closing = () => tokens[at]?.[1] === "/" && tokens[at][2] === name;
    if (name === "array") {
      const out = [];
      while (!closing()) out.push(value());
      at++;
      return out;
    }
    if (name === "dict") {
      const out = {};
      while (!closing()) {
        const key = tokens[at++];
        if (!key || key[1] === "/" || key[2] !== "key") throw new Error("plist: expected <key>");
        const label = text();
        close("key");
        out[label] = value();
      }
      at++;
      return out;
    }
    const content = text();
    close(name);
    if (name === "integer") return Number.parseInt(content, 10);
    if (name === "real") return Number.parseFloat(content);
    return content;
  };
  return value();
}

/** Blanks comments, keeping every newline so line numbers still match. */
export function stripComments(source) {
  let out = "";
  let at = 0;
  const blank = chunk => chunk.replace(/[^\n]/g, " ");
  while (at < source.length) {
    if (source.startsWith("//", at)) {
      const end = source.indexOf("\n", at);
      const stop = end < 0 ? source.length : end;
      out += blank(source.slice(at, stop));
      at = stop;
    } else if (source.startsWith("/*", at)) {
      // Swift block comments nest.
      let depth = 0;
      let end = at;
      do {
        if (source.startsWith("/*", end)) { depth++; end += 2; }
        else if (source.startsWith("*/", end)) { depth--; end += 2; }
        else end++;
      } while (depth > 0 && end < source.length);
      out += blank(source.slice(at, end));
      at = end;
    } else if (source.startsWith("\"\"\"", at)) {
      const end = source.indexOf("\"\"\"", at + 3);
      const stop = end < 0 ? source.length : end + 3;
      out += source.slice(at, stop);
      at = stop;
    } else if (source[at] === "\"") {
      let end = at + 1;
      while (end < source.length && source[end] !== "\"" && source[end] !== "\n") end += source[end] === "\\" ? 2 : 1;
      out += source.slice(at, end + 1);
      at = end + 1;
    } else out += source[at++];
  }
  return out;
}

/** Every required-reason API use in a source file: { category, line, match }. */
export function apiUses(source) {
  const uses = [];
  stripComments(source).split("\n").forEach((text, index) => {
    for (const [category, { patterns }] of Object.entries(CATEGORIES)) {
      const hit = patterns.map(pattern => text.match(pattern)).find(Boolean);
      if (hit) uses.push({ category, line: index + 1, match: hit[0] });
    }
  });
  return uses;
}

/** The categories a manifest declares, each with its reasons. */
export function declaredCategories(xml) {
  const manifest = parsePlist(xml);
  const declared = new Map();
  for (const entry of manifest?.NSPrivacyAccessedAPITypes || []) {
    declared.set(entry?.NSPrivacyAccessedAPIType, entry?.NSPrivacyAccessedAPITypeReasons || []);
  }
  return declared;
}

/**
 * Problems for targets shaped { name, manifest: { path, xml } | null,
 * sources: [{ path, text }] }. Paths print relative to the repository.
 */
export function findProblems(targets, base = root) {
  const show = path => relative(base, path) || path;
  const problems = [];
  for (const target of targets) {
    const declared = target.manifest ? declaredCategories(target.manifest.xml) : new Map();
    if (target.manifest) {
      for (const [category, reasons] of declared) {
        const known = CATEGORIES[category];
        if (!known) {
          problems.push(`${target.name}: ${show(target.manifest.path)} declares unknown category ${category}.`);
          continue;
        }
        if (!Array.isArray(reasons) || reasons.length === 0) {
          problems.push(`${target.name}: ${show(target.manifest.path)} declares ${category} without a reason.`);
        }
        for (const reason of Array.isArray(reasons) ? reasons : []) {
          if (!known.reasons.includes(reason)) {
            problems.push(`${target.name}: ${show(target.manifest.path)} gives ${category} the reason ${reason}, which Apple accepts only for another category. Use one of ${known.reasons.join(", ")}.`);
          }
        }
      }
    }
    for (const source of target.sources) {
      for (const use of apiUses(source.text)) {
        if (declared.has(use.category)) continue;
        const where = target.manifest
          ? `${show(target.manifest.path)} does not declare it`
          : "the target copies no PrivacyInfo.xcprivacy into its bundle";
        problems.push(`${target.name}: ${show(source.path)}:${use.line} uses ${use.match} (${use.category}), but ${where}.`);
      }
    }
  }
  return problems;
}

/** Reads the project's targets, their sources and manifests from disk. */
export function loadTargets(projectFile = DEFAULT_PROJECT) {
  return nativeTargets(projectFile).map(target => ({
    name: target.name,
    manifest: target.manifest ? { path: target.manifest, xml: readFileSync(target.manifest, "utf8") } : null,
    sources: target.sources.map(path => ({ path, text: readFileSync(path, "utf8") })),
  }));
}

// Run as a command, not imported. Node loads the script at its real path, so
// compare real paths: through a symlink (macOS /tmp and /var are symlinks)
// argv[1] names the link and the checks would silently be skipped.
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const targets = loadTargets(process.argv[2] ? resolve(process.argv[2]) : DEFAULT_PROJECT);
  const problems = findProblems(targets);
  if (problems.length) {
    console.error("Privacy manifests are missing required-reason API declarations:");
    for (const problem of problems) console.error("  " + problem);
    process.exitCode = 1;
  } else {
    console.log(`Privacy manifests declare the required-reason APIs used by ${targets.map(target => target.name).join(", ")}.`);
  }
}
