#!/usr/bin/env node
/**
 * Builds the server's two small Windows programs into apps/server/dist/native:
 *
 *   win-console-helper.exe  native/win-console-helper.cs, with the .NET Framework compiler. A
 *                           Windows-subsystem program rather than a PowerShell script, because a
 *                           console program owns a console of its own and swallows the keystrokes
 *                           it is meant to inject into the target terminal.
 *   uriel-launcher.exe      native/uriel-launcher, with cargo. It starts the agent CLIs, so that
 *                           nothing they started is left behind when they die.
 *
 * Nothing is built on other systems. A compiler that is missing or too old is reported and is not an
 * error: without the helper Uriel sees no ordinary consoles for timers, and without the launcher it
 * starts the agent CLIs directly. Source that does not compile fails the build.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "apps",
  "server",
);
const outputDir = path.join(projectRoot, "dist", "native");

if (process.platform !== "win32") {
  process.stdout.write("skipping the native helpers (Windows only)\n");
  process.exit(0);
}

fs.mkdirSync(outputDir, { recursive: true });
buildConsoleHelper();
buildLauncher();

function buildConsoleHelper() {
  const csc = findCompiler();
  if (csc === undefined) {
    process.stderr.write(
      "warning: csc.exe (.NET Framework) not found; universal terminal support will be unavailable\n",
    );
    return;
  }
  const outputPath = path.join(outputDir, "win-console-helper.exe");
  const result = spawnSync(
    csc.path,
    [
      "/nologo",
      "/target:winexe",
      `/platform:${csc.platform}`,
      "/optimize+",
      `/out:${outputPath}`,
      path.join(projectRoot, "native", "win-console-helper.cs"),
    ],
    { stdio: "inherit" },
  );
  if (result.status !== 0) fail("native/win-console-helper.cs", result.status);
  report(outputPath);
}

function findCompiler() {
  const frameworkRoot = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET");
  const candidates = [
    { path: path.join(frameworkRoot, "Framework64", "v4.0.30319", "csc.exe"), platform: "x64" },
    { path: path.join(frameworkRoot, "Framework", "v4.0.30319", "csc.exe"), platform: "anycpu" },
  ];
  return candidates.find((candidate) => fs.existsSync(candidate.path));
}

function buildLauncher() {
  const without = "agent CLIs will be started directly, and what they leave behind is not cleared";
  const crate = path.join(projectRoot, "native", "uriel-launcher");
  const problem = rustProblem(path.join(crate, "Cargo.toml"));
  if (problem !== null) {
    process.stderr.write(`warning: ${problem}; ${without}\n`);
    return;
  }
  const targetDir = path.join(crate, "target");
  const result = spawnSync(
    "cargo",
    ["build", "--release", "--quiet", "--manifest-path", path.join(crate, "Cargo.toml")],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        CARGO_TARGET_DIR: targetDir,
        // Without this the program needs vcruntime140.dll, which a PC may not have.
        CARGO_ENCODED_RUSTFLAGS: "-Ctarget-feature=+crt-static",
      },
    },
  );
  process.stderr.write(result.stderr);
  if (result.status !== 0) {
    if (/linker `[^`]+` not found/.test(result.stderr)) {
      process.stderr.write(`warning: Rust has no linker here; ${without}\n`);
      return;
    }
    fail("native/uriel-launcher", result.status);
  }
  const outputPath = path.join(outputDir, "uriel-launcher.exe");
  replaceProgram(path.join(targetDir, "release", "uriel-launcher.exe"), outputPath);
  report(outputPath);
}

/**
 * Why Rust cannot build the launcher here, or null. Cargo refuses a version that is too old by
 * itself, but as an error like any other, in words that changed over time.
 */
function rustProblem(manifest) {
  // `--version` also fails where rustup is installed without a toolchain.
  const [cargo, rustc] = ["cargo", "rustc"].map((tool) =>
    spawnSync(tool, ["--version"], { encoding: "utf8" }),
  );
  if (cargo.status !== 0 || rustc.status !== 0) return "cargo (Rust) not found";
  const installed = /^rustc (\d+)\.(\d+)\.\d+/.exec(rustc.stdout);
  const needed = /^rust-version = "(\d+)\.(\d+)"/m.exec(fs.readFileSync(manifest, "utf8"));
  if (installed === null || needed === null) return null;
  const [major, minor] = [1, 2].map((part) => Number(installed[part]) - Number(needed[part]));
  if (major > 0 || (major === 0 && minor >= 0)) return null;
  const [version, minimum] = [installed[0].slice("rustc ".length), `${needed[1]}.${needed[2]}`];
  return `Rust ${version} is too old, the launcher needs at least ${minimum}`;
}

/**
 * Copies a program over one that may be running, because an agent is open. Windows does not let
 * that file be replaced, but it can be renamed; a later build removes it.
 */
function replaceProgram(from, to) {
  for (const name of fs.readdirSync(path.dirname(to))) {
    if (!name.startsWith(path.basename(to)) || !name.endsWith(".old")) continue;
    try {
      fs.rmSync(path.join(path.dirname(to), name));
    } catch {
      // Still running.
    }
  }
  if (fs.existsSync(to)) {
    if (fs.readFileSync(from).equals(fs.readFileSync(to))) return;
    fs.renameSync(to, `${to}.${Date.now()}.old`);
  }
  fs.copyFileSync(from, to);
}

function fail(source, status) {
  process.stderr.write(`error: failed to compile ${source} (exit code ${String(status ?? 1)})\n`);
  process.exit(status ?? 1);
}

function report(outputPath) {
  process.stdout.write(`built ${path.relative(projectRoot, outputPath)}\n`);
}
