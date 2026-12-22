// Installs the `uriel` command into the user's global npm bin folder (which is on PATH), so the
// terminal app can be started from any directory with `uriel`, `uriel --continue` or `uriel --resume`.
//
//   node scripts/install-cli.mjs
//
// Run `pnpm run build` first so apps/tui/dist/index.js exists. The shims point at that file by
// absolute path; rebuild and the command picks up the new build with no reinstall.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const entry = join(root, "apps", "tui", "dist", "index.js");

if (!existsSync(entry)) {
  process.stderr.write("apps/tui/dist/index.js is missing. Run `pnpm run build` first.\n");
  process.exit(1);
}

const binDir = globalBinDirectory();
if (binDir === null) {
  process.stderr.write(
    "Could not find the npm global bin folder. Add npm's global bin to PATH, or run `npm prefix -g`.\n",
  );
  process.exit(1);
}
mkdirSync(binDir, { recursive: true });

const target = entry.replace(/\\/g, "/");

// On Windows the three shims npm itself creates: cmd for cmd/PowerShell/cmd, ps1 for PowerShell,
// and a POSIX sh script for Git Bash. Elsewhere only the sh script is needed.
const files = {
  "uriel.cmd": ["@ECHO off", `node "${target}" %*`, ""].join("\r\n"),
  "uriel.ps1": [`& node "${target}" @args`, "exit $LASTEXITCODE", ""].join("\r\n"),
  uriel: ["#!/bin/sh", `exec node "${target}" "$@"`, ""].join("\n"),
};

const written = [];
for (const [name, content] of Object.entries(files)) {
  if (process.platform !== "win32" && name !== "uriel") continue;
  const file = join(binDir, name);
  writeFileSync(file, content, "utf8");
  if (name === "uriel") chmodSync(file, 0o755);
  written.push(file);
}

process.stdout.write(`Installed the uriel command into ${binDir}:\n`);
for (const file of written) process.stdout.write(`  ${file}\n`);
process.stdout.write("\nOpen a new terminal and run `uriel --help` from any folder.\n");

function globalBinDirectory() {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    if (appData !== undefined && appData !== "") return join(appData, "npm");
  }
  try {
    const prefix = execFileSync("npm", ["prefix", "-g"], { encoding: "utf8" }).trim();
    return prefix === "" ? null : join(prefix, "bin");
  } catch {
    return null;
  }
}
