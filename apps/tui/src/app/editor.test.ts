import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { editInEditor, editorCommand, keepEdit } from "./editor.js";

describe("editorCommand", () => {
  const command = (value: string) => editorCommand({ VISUAL: value });

  it("splits a plain value into the program and its arguments", () => {
    expect(command("code --wait")).toEqual({ command: "code", args: ["--wait"] });
    expect(command(" vim ")).toEqual({ command: "vim", args: [] });
  });

  it("takes the program out of its quotes, whichever slashes it has", () => {
    expect(command('"C:/Program Files/Notepad++/notepad++.exe" -multiInst -nosession')).toEqual({
      command: "C:/Program Files/Notepad++/notepad++.exe",
      args: ["-multiInst", "-nosession"],
    });
    expect(command('"C:\\R&D tools\\ed.cmd"')).toEqual({
      command: "C:\\R&D tools\\ed.cmd",
      args: [],
    });
    expect(command('"code" --wait')).toEqual({ command: "code", args: ["--wait"] });
    expect(command('"C:/Program Files"/Ed/ed.cmd --wait')).toEqual({
      command: "C:/Program Files/Ed/ed.cmd",
      args: ["--wait"],
    });
  });

  it("leaves the quotes of an argument to the shell", () => {
    expect(command('code --user-data-dir "C:/a b" --wait').args.join(" ")).toBe(
      '--user-data-dir "C:/a b" --wait',
    );
  });

  it("prefers VISUAL and falls back to an editor every system has", () => {
    expect(editorCommand({ VISUAL: "a", EDITOR: "b" }).command).toBe("a");
    expect(editorCommand({ EDITOR: "b" }).command).toBe("b");
    expect(editorCommand({}).command).toBe(process.platform === "win32" ? "notepad.exe" : "vi");
  });
});

describe("editInEditor", () => {
  /** An editor that does `edit` to the file it is given and then ends with `code`. */
  function fakeEditor(edit: (file: string) => void, code = 0) {
    const files: string[] = [];
    const spawnFn = vi.fn((_command: string, args: string[]) => {
      const child = new EventEmitter();
      // On Windows the shell takes the quotes off.
      const file = (args.at(-1) ?? "").replace(/^"(.*)"$/, "$1");
      files.push(file);
      queueMicrotask(() => {
        edit(file);
        child.emit("exit", code, null);
      });
      return child;
    });
    const env = { EDITOR: "/opt/ed --wait", SystemRoot: "C:\\Windows" };
    const run = () => editInEditor("src/a b.ts", "before", env, spawnFn as unknown as typeof spawn);
    return { run, spawnFn, files };
  }

  it("returns what was saved and leaves no copy behind", async () => {
    const editor = fakeEditor((file) => {
      expect(readFileSync(file, "utf8")).toBe("before");
      writeFileSync(file, "after");
    });
    await expect(editor.run()).resolves.toBe("after");
    expect(basename(editor.files[0] ?? "")).toBe("a_b.ts");
    expect(existsSync(dirname(editor.files[0] ?? ""))).toBe(false);
  });

  it("returns null when nothing was changed", async () => {
    await expect(fakeEditor(() => undefined).run()).resolves.toBeNull();
  });

  it("says so when the editor fails, and still keeps a change it saved", async () => {
    await expect(fakeEditor(() => undefined, 9).run()).rejects.toThrow(
      "/opt/ed ended with exit code 9 and changed nothing.",
    );
    await expect(fakeEditor((file) => writeFileSync(file, "after"), 9).run()).resolves.toBe(
      "after",
    );
  });

  it("says so when the editor cannot be started", async () => {
    const spawnFn = vi.fn(() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("error", new Error("spawn ENOENT")));
      return child;
    });
    await expect(
      editInEditor("a.md", "x", { EDITOR: "/opt/ed" }, spawnFn as unknown as typeof spawn),
    ).rejects.toThrow("Could not start /opt/ed: spawn ENOENT");
  });
});

describe("keepEdit", () => {
  it("writes the text to a file of its own each time", () => {
    const kept = [keepEdit("src/a b.ts", "first"), keepEdit("src/a b.ts", "second")];
    try {
      expect(kept.map((file) => basename(file))).toEqual(["a_b.ts", "a_b.ts"]);
      expect(kept.map((file) => readFileSync(file, "utf8"))).toEqual(["first", "second"]);
    } finally {
      for (const file of kept) rmSync(dirname(file), { recursive: true, force: true });
    }
  });
});
