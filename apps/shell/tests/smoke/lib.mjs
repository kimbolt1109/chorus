// Helpers shared by the shell smoke runners (shell.mjs drives the built exe, installer.mjs the
// installed one): PowerShell and Win32 window calls, the process tree, waiting, the WebView2
// debugging port and a pass/fail reporter.
import { execFileSync } from "node:child_process";
import { existsSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import process from "node:process";
import { setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const windowScript = join(here, "window.ps1");

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Collects PASS and FAIL lines and the final tally; `summarize()` returns the exit code. */
export function createReporter() {
  const results = [];
  return {
    check(name, ok, detail = "") {
      results.push({ name, ok, detail });
      process.stdout.write(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}\n`);
    },
    info(name, detail) {
      process.stdout.write(`INFO  ${name}  (${detail})\n`);
    },
    summarize() {
      const failed = results.filter((result) => !result.ok);
      process.stdout.write(`\n${results.length - failed.length} passed, ${failed.length} failed\n`);
      return failed.length === 0 ? 0 : 1;
    },
  };
}

export function powershell(args) {
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args],
    { encoding: "utf8", windowsHide: true },
  ).trim();
}

export function win32(action, extra = []) {
  const out = powershell(["-File", windowScript, "-Action", action, ...extra]);
  return JSON.parse(out === "" ? "null" : out);
}

/**
 * Every process: ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine, and Created (start
 * time in Unix milliseconds, 0 when Windows will not say).
 */
export function processTable() {
  const out = powershell([
    "-Command",
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine,@{n='Created';e={if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }}} | ConvertTo-Json -Compress",
  ]);
  const rows = JSON.parse(out);
  return Array.isArray(rows) ? rows : [rows];
}

/**
 * The process and everything it started. Windows keeps a dead parent's ID on its children and reuses
 * IDs, so a process that started before its supposed parent is an older stranger, not a child.
 */
export function descendants(rootPid) {
  const rows = processTable();
  const created = new Map(rows.map((row) => [row.ProcessId, row.Created]));
  const startedAfterParent = (row) => {
    const parentStart = created.get(row.ParentProcessId) ?? 0;
    return parentStart === 0 || row.Created === 0 || row.Created >= parentStart;
  };
  const found = new Set([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) {
      if (found.has(row.ParentProcessId) && !found.has(row.ProcessId) && startedAfterParent(row)) {
        found.add(row.ProcessId);
        grew = true;
      }
    }
  }
  return rows.filter((row) => found.has(row.ProcessId));
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitFor(label, produce, timeoutMs = 20_000, everyMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await produce();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(everyMs);
  }
}

export function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

export function mainWindow(pid) {
  const windows = win32("list", ["-Pids", String(pid)]);
  return windows.find((window) => window.title === "Uriel" && window.class !== "") ?? null;
}

export function killTree(pid) {
  try {
    execFileSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore" });
  } catch {
    // already gone
  }
}

/** Connects Playwright to the WebView2 debugging port and returns the app page once loaded. */
export async function connectPage(debugPort) {
  const browser = await waitFor(
    "the WebView2 debugging port",
    async () => {
      try {
        return await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
      } catch {
        return null;
      }
    },
    20_000,
    300,
  );
  const page = await waitFor("the app page", async () => {
    for (const context of browser.contexts()) {
      for (const candidate of context.pages()) {
        if (candidate.url().startsWith("http://127.0.0.1:")) return candidate;
      }
    }
    return null;
  });
  await page.waitForLoadState("load");
  return { browser, page };
}

/**
 * Moves the shell's remembered window rectangle aside, so a run neither reads nor leaves one, and
 * returns the function that puts the original back. (The plugin keeps it in the real %APPDATA%
 * whatever the environment says, so it cannot be redirected.)
 */
export function setAsideWindowState() {
  const file = join(process.env.APPDATA ?? "", "dev.chorus.uriel", ".window-state.json");
  const backup = `${file}.smoke-backup`;
  if (existsSync(file)) renameSync(file, backup);
  return () => {
    rmSync(file, { force: true });
    if (existsSync(backup)) renameSync(backup, file);
  };
}
