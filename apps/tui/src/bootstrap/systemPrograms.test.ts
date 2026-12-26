import { describe, expect, it } from "vitest";

import { systemProgram } from "./systemPrograms.js";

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
