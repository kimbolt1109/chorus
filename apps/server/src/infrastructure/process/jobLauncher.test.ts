import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { launcherStart, launcherStartError, LauncherLink } from "./jobLauncher.js";

let dir: string;
let launcher: string;
let program: string;

function touch(name: string): string {
  const path = join(dir, name);
  writeFileSync(path, "");
  return path;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "chorus job launcher "));
  launcher = touch("uriel-launcher.exe");
  program = touch("agent.EXE");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("launcherStart", () => {
  it("names the program file first, then the command line the program is to receive", () => {
    expect(
      launcherStart({ command: program, args: ["-p", 'say "hi"'] }, launcher, "win32"),
    ).toEqual({
      file: launcher,
      args: [program, program, "-p", 'say "hi"'],
      argv0: "uriel-launcher",
    });
  });

  it("quotes only the program file when the caller has quoted the rest itself", () => {
    const start = { command: program, args: ["/c", '"a b"'], windowsVerbatimArguments: true };
    expect(launcherStart(start, launcher, "win32")?.args).toEqual([
      `"${program}"`,
      program,
      "/c",
      '"a b"',
    ]);
  });

  it("starts directly when there is no launcher", () => {
    const start = { command: program, args: [] };
    expect(launcherStart(start, null, "win32")).toBeNull();
    expect(launcherStart(start, join(dir, "gone.exe"), "win32")).toBeNull();
    expect(launcherStart(start, launcher, "linux")).toBeNull();
  });

  it("starts directly where Node reports the error itself: a missing file, a script, a bare name", () => {
    mkdirSync(join(dir, "folder.exe"));
    for (const command of [
      join(dir, "missing.exe"),
      join(dir, "folder.exe"),
      touch("tool.cmd"),
      "cmd.exe",
    ]) {
      expect(launcherStart({ command, args: [] }, launcher, "win32")).toBeNull();
    }
  });

  it.runIf(process.platform === "win32")(
    "starts directly what Node cannot look at, as with the EACCES of a Store app alias",
    () => {
      const command = join(dir, "a\\".repeat(17_000), "python.exe");
      expect(() => statSync(command, { throwIfNoEntry: false })).toThrow("ENAMETOOLONG");
      expect(launcherStart({ command, args: [] }, launcher, "win32")).toBeNull();
    },
  );
});

describe("launcherStartError", () => {
  it("names the Windows error the launcher passed on", () => {
    expect(launcherStartError(0xe55a0002)).toBe("ENOENT");
    expect(launcherStartError(0xe55a0005)).toBe("EPERM");
    expect(launcherStartError(0xe55a04c7)).toBe("Windows error 1223");
  });

  it("leaves every other exit code to the program", () => {
    for (const code of [null, 0, 1, 98, 0xc0000005, 0xe559ffff, 0xe55b0000]) {
      expect(launcherStartError(code)).toBeNull();
    }
  });
});

describe("LauncherLink", () => {
  it("sends one letter for each order, as win32.rs expects", () => {
    const stream = new PassThrough();
    const link = new LauncherLink(stream);
    link.leaveTheRest();
    link.clearTheRest();
    expect(String(stream.read())).toBe("LC");
  });

  it("says nothing more, and does not fail, when the launcher is gone", () => {
    const stream = new PassThrough();
    const link = new LauncherLink(stream);
    stream.destroy(new Error("EPIPE"));
    expect(() => link.clearTheRest()).not.toThrow();
  });
});
