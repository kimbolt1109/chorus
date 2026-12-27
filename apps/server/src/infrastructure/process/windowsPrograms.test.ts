import { existsSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { setWindowsDirectory, windowsProgram } from "./windowsPrograms.js";

afterEach(() => setWindowsDirectory(undefined));

describe("windowsProgram", () => {
  it("names every helper program by its full System32 path", () => {
    expect(windowsProgram("cmd")).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(windowsProgram("netstat")).toBe("C:\\Windows\\System32\\netstat.exe");
    expect(windowsProgram("reg")).toBe("C:\\Windows\\System32\\reg.exe");
    expect(windowsProgram("taskkill")).toBe("C:\\Windows\\System32\\taskkill.exe");
    expect(windowsProgram("where")).toBe("C:\\Windows\\System32\\where.exe");
    expect(windowsProgram("powershell")).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
  });

  it("follows the Windows folder it is told", () => {
    setWindowsDirectory("D:\\WinNT");
    expect(windowsProgram("cmd")).toBe("D:\\WinNT\\System32\\cmd.exe");
  });

  it("keeps the usual folder when it is told nothing, an empty text or a relative path", () => {
    for (const useless of [undefined, "", "  ", "Windows", "\\Windows", "D:Windows"]) {
      setWindowsDirectory("D:\\WinNT");
      setWindowsDirectory(useless);
      expect(windowsProgram("cmd")).toBe("C:\\Windows\\System32\\cmd.exe");
    }
  });

  it.runIf(process.platform === "win32")("finds each of them on this computer", () => {
    setWindowsDirectory(process.env.SystemRoot);
    const names = ["cmd", "netstat", "powershell", "reg", "taskkill", "where"] as const;
    expect(names.filter((name) => !existsSync(windowsProgram(name)))).toEqual([]);
  });
});
