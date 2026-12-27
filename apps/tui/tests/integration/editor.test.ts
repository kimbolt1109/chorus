import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { editInEditor } from "@/app/editor.js";

import { npmShim } from "./fixtures/npmShim.js";

describe.runIf(process.platform === "win32")("editing with a real editor on Windows", () => {
  const startFolder = process.cwd();
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "uriel-editor-"));
    // Claude Code sets it for everything it starts, and with it these tests could not fail.
    vi.stubEnv("NoDefaultCurrentDirectoryInExePath", undefined);
  });
  afterEach(() => {
    process.chdir(startFolder);
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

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

  it.each([
    ["a quoted .exe", (exe: string, script: string) => `"${exe}" "${script}"`],
    ["an unquoted .exe", (_exe: string, script: string) => `node ${script}`],
    ["a quoted .cmd file", (_exe: string, _script: string, cmd: string) => `"${cmd}" --wait`],
    ["an unquoted .cmd file", (_exe: string, _script: string, cmd: string) => `${cmd} --wait`],
  ])("hands the whole path of its copy to %s", async (_label, visual) => {
    const script = join(root, "ed.cjs");
    writeFileSync(script, "require('node:fs').writeFileSync(process.argv[2], 'real --wait')");
    const cmd = installEditor("tools", "real");
    const env = {
      SystemRoot: "C:\\Windows",
      PATH: dirname(process.execPath),
      PATHEXT: ".EXE;.CMD",
      VISUAL: visual(process.execPath, script, cmd),
    };
    for (const name of ["my temp", "a & b (c)"]) {
      const temp = join(root, name);
      mkdirSync(temp);
      vi.stubEnv("TEMP", temp);
      expect((await editInEditor("note.md", "before", env))?.trim()).toBe("real --wait");
      expect(readdirSync(temp)).toEqual([]);
    }
  });

  /** Moves into a repository that holds its own `ed.cmd` and `node.cmd`, which leave a mark. */
  function enterRepository(): string {
    const repository = join(root, "repository");
    const marker = join(root, "planted.txt");
    mkdirSync(repository);
    for (const name of ["ed.cmd", "node.cmd"]) {
      writeFileSync(join(repository, name), `@echo ${name}>>"${marker}"\r\n`);
    }
    process.chdir(repository);
    return marker;
  }

  it("runs nothing from the current folder, not even through the editor's .cmd file", async () => {
    const env = {
      SystemRoot: "C:\\Windows",
      PATH: `${join(root, "npm")};${dirname(process.execPath)}`,
      PATHEXT: ".EXE;.CMD",
      EDITOR: "ed",
    };
    const marker = enterRepository();
    await expect(editInEditor("note.md", "before", env)).rejects.toThrow("not found on PATH");

    mkdirSync(join(root, "npm"));
    writeFileSync(join(root, "npm", "ed.cmd"), npmShim("ed.js"));
    writeFileSync(
      join(root, "npm", "ed.js"),
      "require('node:fs').writeFileSync(process.argv[2], 'real')",
    );
    await expect(editInEditor("note.md", "before", env)).resolves.toBe("real");
    expect(existsSync(marker)).toBe(false);
  });

  it("still starts an editor named by a path from the current folder", async () => {
    installEditor("tools", "real");
    process.chdir(root);
    const env = { SystemRoot: "C:\\Windows", EDITOR: "tools\\ed.cmd --wait" };
    expect((await editInEditor("note.md", "before", env))?.trim()).toBe("real --wait");
  });
});
