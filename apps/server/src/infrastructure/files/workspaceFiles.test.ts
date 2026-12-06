import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NotFoundError, ValidationError } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createWorkspaceFiles } from "./workspaceFiles.js";

describe("WorkspaceFiles", () => {
  const files = createWorkspaceFiles();
  const tempDirs: string[] = [];
  let root: string;

  function makeTemp(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    root = makeTemp("chorus-files-");
    mkdirSync(join(root, "src", "components"), { recursive: true });
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
    mkdirSync(join(root, "dist"), { recursive: true });
    mkdirSync(join(root, ".worktrees", "wt1"), { recursive: true });

    writeFileSync(join(root, "README.md"), "# Chorus\n");
    writeFileSync(join(root, "src", "index.ts"), "export const x = 1;\n");
    writeFileSync(join(root, "src", "components", "Button.tsx"), "export function Button() {}\n");
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(root, "node_modules", "pkg", "index.js"), "module.exports = {};\n");
    writeFileSync(join(root, "dist", "bundle.js"), "console.log(1);\n");
    writeFileSync(join(root, ".worktrees", "wt1", "index.ts"), "ignored\n");
  });

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it("checks directoryExists accurately for directories, files, and missing paths", async () => {
    expect(await files.directoryExists(root)).toBe(true);
    expect(await files.directoryExists(join(root, "src"))).toBe(true);
    expect(await files.directoryExists(join(root, "README.md"))).toBe(false);
    expect(await files.directoryExists(join(root, "does-not-exist"))).toBe(false);
    expect(await files.directoryExists("   ")).toBe(false);
  });

  it("searches files case-insensitively with POSIX paths, skipping ignored directories and respecting limit", async () => {
    const all = await files.searchFiles(root, "", 100);
    const paths = all.map((entry) => entry.path);
    expect(paths).toContain("README.md");
    expect(paths).toContain("src/index.ts");
    expect(paths).toContain("src/components/Button.tsx");
    expect(paths).toContain("src/components");
    expect(paths.some((p) => p.includes(".git"))).toBe(false);
    expect(paths.some((p) => p.includes("node_modules"))).toBe(false);
    expect(paths.some((p) => p.includes("dist"))).toBe(false);
    expect(paths.some((p) => p.includes(".worktrees"))).toBe(false);

    const buttonMatches = await files.searchFiles(root, "button", 10);
    expect(buttonMatches).toEqual([{ path: "src/components/Button.tsx", kind: "file" }]);

    const limited = await files.searchFiles(root, "src", 2);
    expect(limited).toHaveLength(2);
    // Exact basename match "src" ranks ahead of deeper paths.
    expect(limited[0]).toEqual({ path: "src", kind: "dir" });
  });

  it("never follows symlinks/junctions pointing outside rootDir during search or read", async () => {
    const outside = makeTemp("chorus-outside-");
    writeFileSync(join(outside, "secret.txt"), "top secret");

    const linkPath = join(root, "escape-link");
    symlinkSync(outside, linkPath, process.platform === "win32" ? "junction" : "dir");

    const matches = await files.searchFiles(root, "secret", 20);
    expect(matches).toEqual([]);

    await expect(files.readFile(root, "escape-link/secret.txt")).rejects.toThrow(ValidationError);
  });

  it("rejects path traversal and absolute escapes with ValidationError and missing files with NotFoundError", async () => {
    await expect(files.readFile(root, "../outside.txt")).rejects.toThrow(ValidationError);
    await expect(files.readFile(root, "src/../../outside.txt")).rejects.toThrow(ValidationError);
    await expect(files.readFile(root, join(root, "README.md"))).rejects.toThrow(ValidationError);
    await expect(files.readFile(root, "/etc/passwd")).rejects.toThrow(ValidationError);
    await expect(files.readFile(root, "src")).rejects.toThrow(ValidationError);
    await expect(files.readFile(root, "missing.txt")).rejects.toThrow(NotFoundError);
  });

  it("reads UTF-8 text, detects binary files via null bytes in first 8 KiB, and truncates at 512 KiB", async () => {
    const readme = await files.readFile(root, "README.md");
    expect(readme).toEqual({ text: "# Chorus\n", truncated: false, binary: false });

    const binaryBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);
    writeFileSync(join(root, "image.png"), binaryBuf);
    expect(await files.readFile(root, "image.png")).toEqual({
      text: "",
      truncated: false,
      binary: true,
    });

    const large = "a".repeat(600 * 1024);
    writeFileSync(join(root, "large.txt"), large, "utf8");
    const readLarge = await files.readFile(root, "large.txt");
    expect(readLarge.binary).toBe(false);
    expect(readLarge.truncated).toBe(true);
    expect(Buffer.byteLength(readLarge.text, "utf8")).toBe(512 * 1024);
  });
});
