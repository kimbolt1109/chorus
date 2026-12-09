#!/usr/bin/env node
/**
 * Compiles native/win-console-helper.cs into dist/native/win-console-helper.exe.
 *
 * The helper is a tiny Windows-subsystem executable rather than a PowerShell
 * script because a console-subsystem helper owns a console of its own and
 * swallows the keystrokes it is meant to inject into the target terminal.
 *
 * The build is skipped on non-Windows hosts. If the .NET Framework compiler is
 * missing, the build still succeeds: Orca terminals keep working and the
 * universal-terminal adapter reports the missing helper instead of crashing.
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
const sourcePath = path.join(projectRoot, "native", "win-console-helper.cs");
const outputDir = path.join(projectRoot, "dist", "native");
const outputPath = path.join(outputDir, "win-console-helper.exe");

if (process.platform !== "win32") {
  process.stdout.write("skipping win-console helper (Windows only)\n");
  process.exit(0);
}

const windowsDir = process.env.WINDIR || "C:\\Windows";
const frameworkRoot = path.join(windowsDir, "Microsoft.NET");

function findCompiler() {
  const candidates = [
    {
      path: path.join(frameworkRoot, "Framework64", "v4.0.30319", "csc.exe"),
      platform: "x64",
    },
    {
      path: path.join(frameworkRoot, "Framework", "v4.0.30319", "csc.exe"),
      platform: "anycpu",
    },
  ];
  return candidates.find((candidate) => fs.existsSync(candidate.path));
}

const csc = findCompiler();
if (!csc) {
  process.stderr.write(
    "warning: csc.exe (.NET Framework) not found; universal terminal support will be unavailable\n",
  );
  process.exit(0);
}

fs.mkdirSync(outputDir, { recursive: true });

const result = spawnSync(
  csc.path,
  [
    "/nologo",
    "/target:winexe",
    `/platform:${csc.platform}`,
    "/optimize+",
    `/out:${outputPath}`,
    sourcePath,
  ],
  { stdio: "inherit" },
);

if (result.status !== 0) {
  process.stderr.write(
    "error: failed to compile native/win-console-helper.cs (exit code " +
      String(result.status ?? 1) +
      ")\n",
  );
  process.exit(result.status ?? 1);
}

process.stdout.write(`built ${path.relative(projectRoot, outputPath)}\n`);
