import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConflictError, NotFoundError, ValidationError } from "@chorus/core";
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
    expect(readme).toEqual({
      text: "# Chorus\n",
      truncated: false,
      binary: false,
      mtimeMs: expect.any(Number),
    });
    expect(readme.mtimeMs).toBeGreaterThan(0);

    const binaryBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);
    writeFileSync(join(root, "image.png"), binaryBuf);
    expect(await files.readFile(root, "image.png")).toEqual({
      text: "",
      truncated: false,
      binary: true,
      mtimeMs: expect.any(Number),
    });

    const large = "a".repeat(600 * 1024);
    writeFileSync(join(root, "large.txt"), large, "utf8");
    const readLarge = await files.readFile(root, "large.txt");
    expect(readLarge.binary).toBe(false);
    expect(readLarge.truncated).toBe(true);
    expect(Buffer.byteLength(readLarge.text, "utf8")).toBe(512 * 1024);
  });

  it("writes a valid relative file atomically and reports a fresh mtime", async () => {
    const result = await files.writeFile(root, "src/components/New.tsx", "export const y = 2;\n");

    expect(readFileSync(join(root, "src", "components", "New.tsx"), "utf8")).toBe(
      "export const y = 2;\n",
    );
    expect(result.mtimeMs).toBeGreaterThan(0);
    expect((await files.readFile(root, "src/components/New.tsx")).text).toBe(
      "export const y = 2;\n",
    );

    // A file in the root itself, and a write through an inside symlink, both stay sandboxed.
    const rootFile = await files.writeFile(root, "CHANGELOG.md", "one\n");
    expect(rootFile.mtimeMs).toBeGreaterThan(0);
    mkdirSync(join(root, "real-dir"), { recursive: true });
    symlinkSync(
      join(root, "real-dir"),
      join(root, "inside-link"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await files.writeFile(root, "inside-link/file.md", "through link\n");
    expect(readFileSync(join(root, "real-dir", "file.md"), "utf8")).toBe("through link\n");
  });

  it("rejects traversal, absolute paths, null bytes, directories, and symlinks escaping root", async () => {
    await expect(files.writeFile(root, "../outside.txt", "x")).rejects.toThrow(ValidationError);
    await expect(files.writeFile(root, "src/../../outside.txt", "x")).rejects.toThrow(
      ValidationError,
    );
    await expect(files.writeFile(root, join(root, "README.md"), "x")).rejects.toThrow(
      ValidationError,
    );
    await expect(files.writeFile(root, "/etc/passwd", "x")).rejects.toThrow(ValidationError);
    await expect(files.writeFile(root, "nul\0byte.txt", "x")).rejects.toThrow(ValidationError);
    await expect(files.writeFile(root, "src", "x")).rejects.toThrow(ValidationError);

    const outside = makeTemp("chorus-write-outside-");
    writeFileSync(join(outside, "secret.txt"), "top secret");
    symlinkSync(
      outside,
      join(root, "escape-dir"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(files.writeFile(root, "escape-dir/secret.txt", "hacked")).rejects.toThrow(
      ValidationError,
    );
    await expect(files.writeFile(root, "escape-dir/created.txt", "hacked")).rejects.toThrow(
      ValidationError,
    );
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("top secret");
    expect(existsSync(join(outside, "created.txt"))).toBe(false);
  });

  it("creates the missing folders of a new file inside the project", async () => {
    await files.writeFile(root, "docs/adr/001-event-store.md", "# ADR 001\n");
    expect(readFileSync(join(root, "docs", "adr", "001-event-store.md"), "utf8")).toBe(
      "# ADR 001\n",
    );
  });

  it("never creates folders through a link that leads outside the project", async () => {
    const outside = makeTemp("chorus-mkdir-outside-");
    symlinkSync(
      outside,
      join(root, "escape-dir"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(files.writeFile(root, "escape-dir/new/created.txt", "x")).rejects.toThrow(
      ValidationError,
    );
    expect(existsSync(join(outside, "new"))).toBe(false);
  });

  it("refuses a save when the file changed on disk since it was opened", async () => {
    // Opened some time after it was written: the checks compare whole milliseconds, and a rewrite
    // in the same millisecond or clock tick as the file's creation would not move its mtime.
    const earlier = new Date(Date.now() - 60_000);
    utimesSync(join(root, "README.md"), earlier, earlier);
    const opened = await files.readFile(root, "README.md");
    await files.writeFile(root, "README.md", "# Chorus v2\n", {
      expectedMtimeMs: opened.mtimeMs,
    });
    expect(readFileSync(join(root, "README.md"), "utf8")).toBe("# Chorus v2\n");
    expect((await files.readFile(root, "README.md")).mtimeMs).not.toBe(opened.mtimeMs);

    await expect(
      files.writeFile(root, "README.md", "# stale\n", { expectedMtimeMs: opened.mtimeMs }),
    ).rejects.toThrow(ConflictError);
    expect(readFileSync(join(root, "README.md"), "utf8")).toBe("# Chorus v2\n");

    // A permissive timestamp is still accepted for a file that does not exist yet.
    await expect(
      files.writeFile(root, "fresh.md", "new\n", { expectedMtimeMs: 1 }),
    ).resolves.toEqual({ mtimeMs: expect.any(Number) });
  });

  it("rejects writes larger than 2 MiB without touching the file", async () => {
    const tooLarge = "a".repeat(2 * 1024 * 1024 + 1);
    await expect(files.writeFile(root, "README.md", tooLarge)).rejects.toThrow(ValidationError);
    expect(readFileSync(join(root, "README.md"), "utf8")).toBe("# Chorus\n");
  });
});
