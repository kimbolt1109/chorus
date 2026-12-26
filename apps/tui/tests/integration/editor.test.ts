import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { editInEditor } from "@/app/editor.js";

describe.runIf(process.platform === "win32")("editing with a real editor on Windows", () => {
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "uriel-editor-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** An editor that replaces the file it gets after `--wait` with its own name. */
  function installEditor(folder: string, name: string): string {
    const path = join(root, folder, "ed.cmd");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `@echo ${name} %1>%2\r\n`);
    return path;
  }

  const forward = (path: string): string => path.replaceAll("\\", "/");

  it.each([
    ["a quoted path", (path: string) => `"${path}"`],
    ["a quoted path with forward slashes", (path: string) => `"${forward(path)}"`],
    ["a quoted name", () => '"ed"'],
    ["a bare name", () => "ed"],
  ])("starts %s", async (_label, quoted) => {
    for (const folder of ["Program Files (x86)\\Ed", "R&D tools", "tools"]) {
      const path = installEditor(folder, "real");
      const env = {
        SystemRoot: "C:\\Windows",
        PATH: dirname(path),
        PATHEXT: ".EXE;.CMD",
        VISUAL: `${quoted(path)} --wait`,
      };
      expect((await editInEditor("note.md", "before", env))?.trim()).toBe("real --wait");
    }
  });
});
