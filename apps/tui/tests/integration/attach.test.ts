import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { attachTui } from "@/terminalAttach.js";

describe.runIf(process.platform === "win32")("attaching a tool on Windows", () => {
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "uriel-attach-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("runs the installed one, not one of the same name in the current folder", async () => {
    const installed = join(root, "npm & (tools)");
    const repository = join(root, "repository");
    const marker = join(root, "ran.txt");
    for (const [folder, name, code] of [
      [installed, "installed", 7],
      [repository, "planted", 1],
    ] as const) {
      mkdirSync(folder);
      writeFileSync(
        join(folder, "sometool.cmd"),
        `@echo ${name} %1>"${marker}"\r\n@exit /b ${code}\r\n`,
      );
    }
    const env = { SystemRoot: "C:\\Windows", PATH: installed, PATHEXT: ".EXE;.CMD" };
    const result = await attachTui("sometool", ["--resume"], { env, cwd: repository });
    expect(result.exitCode).toBe(7);
    expect(readFileSync(marker, "utf8").trim()).toBe("installed --resume");
  });
});
