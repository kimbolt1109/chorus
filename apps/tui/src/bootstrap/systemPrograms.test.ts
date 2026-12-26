import { win32 } from "node:path";
import { describe, expect, it } from "vitest";

import { findProgram, systemProgram } from "./systemPrograms.js";

describe("systemProgram", () => {
  it("names the program by its full path, whatever the case of the variable", () => {
    expect(systemProgram("cmd", { SystemRoot: "D:\\Win" })).toBe("D:\\Win\\System32\\cmd.exe");
    expect(systemProgram("taskkill", { SYSTEMROOT: "C:\\WINDOWS" })).toBe(
      "C:\\WINDOWS\\System32\\taskkill.exe",
    );
    expect(systemProgram("powershell", { SystemRoot: "C:\\Windows" })).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
  });

  it("never falls back to a bare name", () => {
    expect(systemProgram("cmd", {})).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(systemProgram("cmd", { SystemRoot: "" })).toBe("C:\\Windows\\System32\\cmd.exe");
  });
});

describe("findProgram", () => {
  const on = (...files: string[]) => ({
    platform: "win32" as const,
    exists: (path: string) => files.includes(path),
  });
  const env = { Path: "C:\\npm;;.;tools;C:\\Program Files\\Code\\bin", PATHEXT: ".EXE;.CMD" };

  it("looks through PATH in order and adds the usual endings", () => {
    expect(findProgram("code", env, on("C:\\Program Files\\Code\\bin\\code.cmd"))).toBe(
      "C:\\Program Files\\Code\\bin\\code.cmd",
    );
    expect(findProgram("claude.cmd", env, on("C:\\npm\\claude.cmd"))).toBe("C:\\npm\\claude.cmd");
  });

  it("never takes a program from the current folder, not even through PATH", () => {
    const planted = [
      "claude.cmd",
      ".\\claude.cmd",
      "tools\\claude.cmd",
      win32.resolve("claude.cmd"),
    ];
    expect(findProgram("claude", env, on(...planted))).toBeNull();
  });

  it("leaves a program named with its folder, and every name outside Windows, as they are", () => {
    expect(findProgram("D:\\my tools\\ed.exe", env, on())).toBe("D:\\my tools\\ed.exe");
    expect(findProgram("vi", {}, { platform: "linux", exists: () => false })).toBe("vi");
  });
});
