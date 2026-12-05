import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findOnPath, npmGlobalRoot } from "./findExecutable.js";

let root: string;

function makeDir(name: string, files: string[] = []): string {
  const directory = join(root, name);
  mkdirSync(directory, { recursive: true });
  for (const file of files) writeFileSync(join(directory, file), "");
  return directory;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "chorus-find-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("findOnPath on win32", () => {
  it("returns the absolute path of name plus .exe", () => {
    const bin = makeDir("bin", ["tool.exe"]);
    const found = findOnPath(["tool"], { env: { PATH: bin }, platform: "win32" });
    expect(found).toBe(join(bin, "tool.exe"));
    expect(isAbsolute(found ?? "")).toBe(true);
  });

  it("reads the PATH variable whatever its letter case", () => {
    const bin = makeDir("bin", ["tool.exe"]);
    expect(findOnPath(["tool"], { env: { Path: bin }, platform: "win32" })).toBe(
      join(bin, "tool.exe"),
    );
    expect(findOnPath(["tool"], { env: { pAtH: bin }, platform: "win32" })).toBe(
      join(bin, "tool.exe"),
    );
  });

  it("ignores script shims unless scripts are allowed", () => {
    const bin = makeDir("bin", ["tool.cmd", "tool.bat", "tool.ps1"]);
    expect(findOnPath(["tool"], { env: { PATH: bin }, platform: "win32" })).toBeNull();
    expect(
      findOnPath(["tool"], { env: { PATH: bin }, platform: "win32", allowScripts: true }),
    ).toBe(join(bin, "tool.cmd"));
  });

  it("prefers a native exe over a script shim found earlier on PATH", () => {
    const shimDir = makeDir("shims", ["tool.cmd"]);
    const nativeDir = makeDir("native", ["tool.exe"]);
    const env = { PATH: [shimDir, nativeDir].join(delimiter) };
    expect(findOnPath(["tool"], { env, platform: "win32", allowScripts: true })).toBe(
      join(nativeDir, "tool.exe"),
    );
  });

  it("returns the match from the earliest PATH directory", () => {
    const first = makeDir("first", ["tool.exe"]);
    const second = makeDir("second", ["tool.exe"]);
    const env = { PATH: [first, second].join(delimiter) };
    expect(findOnPath(["tool"], { env, platform: "win32" })).toBe(join(first, "tool.exe"));
  });

  it("tries the names in the order given", () => {
    const bin = makeDir("bin", ["alpha.exe", "beta.exe"]);
    expect(findOnPath(["beta", "alpha"], { env: { PATH: bin }, platform: "win32" })).toBe(
      join(bin, "beta.exe"),
    );
  });

  it("does not return an extensionless file", () => {
    const bin = makeDir("bin", ["tool"]);
    expect(findOnPath(["tool"], { env: { PATH: bin }, platform: "win32" })).toBeNull();
  });

  it("accepts a name that already carries a native extension", () => {
    const bin = makeDir("bin", ["tool.exe"]);
    expect(findOnPath(["tool.exe"], { env: { PATH: bin }, platform: "win32" })).toBe(
      join(bin, "tool.exe"),
    );
  });

  it("skips quoted, relative and empty PATH entries that point nowhere", () => {
    const bin = makeDir("bin", ["tool.exe"]);
    const env = { PATH: ["", "relative-dir", `"${bin}"`].join(delimiter) };
    expect(findOnPath(["tool"], { env, platform: "win32" })).toBe(join(bin, "tool.exe"));
  });

  it("returns null when PATH is missing or the tool is absent", () => {
    const bin = makeDir("bin");
    expect(findOnPath(["tool"], { env: {}, platform: "win32" })).toBeNull();
    expect(findOnPath(["tool"], { env: { PATH: bin }, platform: "win32" })).toBeNull();
  });
});

describe("findOnPath on other platforms", () => {
  it("returns the bare name without trying extensions", () => {
    const bin = makeDir("bin", ["tool", "other.exe"]);
    expect(findOnPath(["tool"], { env: { PATH: bin }, platform: "linux" })).toBe(join(bin, "tool"));
    expect(findOnPath(["other"], { env: { PATH: bin }, platform: "linux" })).toBeNull();
  });

  it("reads only the exact PATH variable name", () => {
    const bin = makeDir("bin", ["tool"]);
    expect(findOnPath(["tool"], { env: { Path: bin }, platform: "linux" })).toBeNull();
  });
});

describe("npmGlobalRoot", () => {
  it("returns the npm node_modules directory under APPDATA on win32", () => {
    const appData = makeDir("appdata");
    const modules = join(appData, "npm", "node_modules");
    mkdirSync(modules, { recursive: true });
    expect(npmGlobalRoot({ APPDATA: appData }, "win32")).toBe(modules);
  });

  it("finds APPDATA whatever its letter case on win32", () => {
    const appData = makeDir("appdata");
    const modules = join(appData, "npm", "node_modules");
    mkdirSync(modules, { recursive: true });
    expect(npmGlobalRoot({ AppData: appData }, "win32")).toBe(modules);
  });

  it("returns null when the directory does not exist", () => {
    expect(npmGlobalRoot({ APPDATA: makeDir("appdata") }, "win32")).toBeNull();
  });

  it("returns null when APPDATA is not set", () => {
    expect(npmGlobalRoot({}, "win32")).toBeNull();
  });

  it("returns null on platforms other than win32", () => {
    const appData = makeDir("appdata");
    mkdirSync(join(appData, "npm", "node_modules"), { recursive: true });
    expect(npmGlobalRoot({ APPDATA: appData }, "linux")).toBeNull();
  });
});
