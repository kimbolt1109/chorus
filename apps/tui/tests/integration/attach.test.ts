import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { attachTui } from "@/terminalAttach.js";

import { npmShim } from "./fixtures/npmShim.js";

describe.runIf(process.platform === "win32")("attaching a tool on Windows", () => {
  let root = "";
  let installed = "";
  let repository = "";
  let marker = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "uriel-attach-"));
    installed = join(root, "npm & (tools)");
    repository = join(root, "repository");
    marker = join(root, "ran.txt");
    mkdirSync(installed);
    mkdirSync(repository);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function writeCommand(folder: string, name: string, says: string, code: number): void {
    const text = `@echo ${says} %1>"${marker}"\r\n@exit /b ${code}\r\n`;
    writeFileSync(join(folder, `${name}.cmd`), text);
  }

  it("runs the installed one, not one of the same name in the current folder", async () => {
    writeCommand(installed, "sometool", "installed", 7);
    writeCommand(repository, "sometool", "planted", 1);
    const env = { SystemRoot: "C:\\Windows", PATH: installed, PATHEXT: ".EXE;.CMD" };
    const result = await attachTui("sometool", ["--resume"], { env, cwd: repository });
    expect(result.exitCode).toBe(7);
    expect(readFileSync(marker, "utf8").trim()).toBe("installed --resume");
  });

  it("does not let the tool's own .cmd file run a node from the current folder", async () => {
    // npm's file does not quote its own folder, so an & in it would break that.
    const npm = join(root, "npm tools");
    mkdirSync(npm);
    writeFileSync(join(npm, "sometool.cmd"), npmShim("sometool.js"));
    writeFileSync(join(npm, "sometool.js"), "process.exit(process.argv[2] === '-r' ? 7 : 8)");
    writeCommand(repository, "node", "planted", 1);
    const env = {
      SystemRoot: "C:\\Windows",
      PATH: `${npm};${dirname(process.execPath)}`,
      PATHEXT: ".EXE;.CMD",
    };
    const result = await attachTui("sometool", ["-r"], { env, cwd: repository });
    expect(existsSync(marker)).toBe(false);
    expect(result.exitCode).toBe(7);
  });
});
