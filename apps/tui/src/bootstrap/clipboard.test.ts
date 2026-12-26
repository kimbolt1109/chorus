import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { readClipboard, type CommandRunner } from "./clipboard.js";

function runner(
  handlers: Record<string, { code: number; stdout?: string | Buffer }>,
): CommandRunner {
  return async (command) => {
    const result = handlers[command];
    if (result === undefined) return { code: 127, stdout: Buffer.alloc(0), stderr: "missing" };
    const stdout =
      typeof result.stdout === "string"
        ? Buffer.from(result.stdout, "utf8")
        : (result.stdout ?? Buffer.alloc(0));
    return { code: result.code, stdout, stderr: "" };
  };
}

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "uriel-clip-test-"));
}

describe("clipboard reading", () => {
  it("reads a Windows clipboard image as a saved PNG", async () => {
    const dir = scratch();
    let savedPath = "";
    const run: CommandRunner = async (command, args) => {
      const script = args.join(" ");
      const match = /Save\('([^']+)'/.exec(script);
      if (match?.[1] !== undefined) {
        savedPath = match[1];
        writeFileSync(savedPath, "png");
      }
      return { code: 0, stdout: Buffer.from("IMAGE\r\n"), stderr: "" };
    };
    const content = await readClipboard({ platform: "win32", run, scratchDir: () => dir });
    expect(content?.kind).toBe("image");
    expect(content?.kind === "image" ? content.path : "").toBe(join(dir, "uriel-clipboard.png"));
    expect(savedPath).toBe(join(dir, "uriel-clipboard.png"));
  });

  it("reads Windows clipboard text through Windows' own PowerShell, named by its full path", async () => {
    const base64 = Buffer.from("hello from clipboard", "utf8").toString("base64");
    const powershell = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    const content = await readClipboard({
      platform: "win32",
      env: { SystemRoot: "C:\\Windows" },
      run: runner({ [powershell]: { code: 0, stdout: `TEXT ${base64}\r\n` } }),
      scratchDir: scratch,
    });
    expect(content).toEqual({ kind: "text", text: "hello from clipboard" });
  });

  it("falls back to text when macOS has no image on the clipboard", async () => {
    const content = await readClipboard({
      platform: "darwin",
      run: runner({
        pngpaste: { code: 1 },
        osascript: { code: 0, stdout: "pasted words\n" },
      }),
      scratchDir: scratch,
    });
    expect(content).toEqual({ kind: "text", text: "pasted words" });
  });

  it("prefers an image from wl-paste on Linux and writes it to the scratch folder", async () => {
    const dir = scratch();
    const content = await readClipboard({
      platform: "linux",
      run: runner({
        "wl-paste": { code: 0, stdout: Buffer.from("png-bytes") },
        xclip: { code: 1 },
      }),
      scratchDir: () => dir,
    });
    expect(content).toEqual({ kind: "image", path: join(dir, "uriel-clipboard.png") });
  });

  it("returns null when no clipboard tool answers", async () => {
    const content = await readClipboard({
      platform: "linux",
      run: runner({}),
      scratchDir: scratch,
    });
    expect(content).toBeNull();
  });
});
