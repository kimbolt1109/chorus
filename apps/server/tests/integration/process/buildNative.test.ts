import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const WORKSPACE = fileURLToPath(new URL("../../../../../", import.meta.url));
const SCRIPT = join("scripts", "build-native.mjs");
const NATIVE = join("apps", "server", "native");
const BUILT = join("apps", "server", "dist", "native");
const hasRust = spawnSync("cargo", ["--version"]).status === 0;

/** The build script and its sources in a folder of their own, so that nothing here is replaced. */
function copyWorkspace(): string {
  const dir = createTempDir("uriel build native ");
  cpSync(join(WORKSPACE, SCRIPT), join(dir, SCRIPT));
  cpSync(join(WORKSPACE, NATIVE), join(dir, NATIVE), {
    recursive: true,
    filter: (source) => !source.endsWith("target"),
  });
  return dir;
}

function build(dir: string, env: NodeJS.ProcessEnv = process.env) {
  const result = spawnSync(process.execPath, [join(dir, SCRIPT)], { env, encoding: "utf8" });
  return { status: result.status, stderr: result.stderr };
}

afterEach(removeTempDirs);

describe.runIf(process.platform === "win32")("building the native programs", () => {
  it.skipIf(!hasRust)("goes on without the launcher when Rust is too old for it", () => {
    const dir = copyWorkspace();
    const manifest = join(dir, NATIVE, "uriel-launcher", "Cargo.toml");
    const text = readFileSync(manifest, "utf8");
    writeFileSync(manifest, text.replace(/^rust-version = .*$/m, 'rust-version = "1.999"'));

    const { status, stderr } = build(dir);

    expect(stderr).toMatch(/^warning: Rust 1\.\d+\.\d+ is too old, .* 1\.999; agent CLIs will be/m);
    expect(status).toBe(0);
    expect(existsSync(join(dir, BUILT, "uriel-launcher.exe"))).toBe(false);
  });

  it("goes on without the launcher when there is no Rust", () => {
    const dir = copyWorkspace();
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (key.toUpperCase() !== "PATH") env[key] = value;
    }

    const { status, stderr } = build(dir, { ...env, PATH: dir });

    expect(stderr).toMatch(/^warning: cargo \(Rust\) not found; agent CLIs will be/m);
    expect(status).toBe(0);
    expect(existsSync(join(dir, BUILT, "uriel-launcher.exe"))).toBe(false);
  });
});
