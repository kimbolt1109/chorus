// Smoke test for the Tauri shell: starts the built shell against the real built server and drives
// the real window (Win32 for the frame, WebView2's debugging port through Playwright for the page).
//
//   node tests/smoke/shell.mjs [--exe path\to\Uriel.exe]
//
// Needs `pnpm run build` first (apps/server/dist, apps/web/dist) and a built shell
// (`cargo build --release` in src-tauri, or `pnpm --filter @chorus/shell run bundle`).
// It never touches your real data: the server gets a temporary APP_DATA_DIR and WebView2 a
// temporary profile. The window-state file under %APPDATA%\dev.chorus.uriel is moved aside while it
// runs and put back afterwards.
//
// Not covered because they need a person: the tray menu, the quit prompt, a notification click and
// a link opening in the default browser. See HUMAN_WORK_LIST.md.
/* global fetch, document, location, window -- fetch is Node's; the others run inside the page */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { clearInterval, setInterval } from "node:timers";
import { fileURLToPath, URL } from "node:url";

import {
  connectPage,
  createReporter,
  descendants,
  freePort,
  isAlive,
  killTree,
  mainWindow,
  processTable,
  setAsideWindowState,
  sleep,
  waitFor,
  win32,
} from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const shellDir = resolve(here, "..", "..");

const argExe = process.argv.includes("--exe")
  ? process.argv[process.argv.indexOf("--exe") + 1]
  : null;
const exe =
  argExe ??
  [
    join(shellDir, "src-tauri", "target", "release", "Uriel.exe"),
    join(shellDir, "src-tauri", "target", "debug", "Uriel.exe"),
  ].find((candidate) => existsSync(candidate));
if (exe === undefined || !existsSync(exe)) {
  throw new Error("No built shell found. Run `cargo build --release` in apps/shell/src-tauri.");
}

const workDir = mkdtempSync(join(tmpdir(), "uriel-shell-smoke-"));
const report = createReporter();
const { check, info } = report;
const spawned = new Set();
let restoreWindowState = () => {};

async function launchShell(label, { serverEntry } = {}) {
  const debugPort = await freePort();
  const dataDir = join(workDir, `${label}-data`);
  mkdirSync(dataDir, { recursive: true });
  const env = {
    ...process.env,
    APP_DATA_DIR: dataDir,
    APP_PORT: "0",
    WEBVIEW2_USER_DATA_FOLDER: join(workDir, `${label}-webview`),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort}`,
  };
  if (serverEntry !== undefined) env.APP_SERVER_ENTRY = serverEntry;
  const startedAt = Date.now();
  const child = spawn(exe, [], { env, stdio: "ignore" });
  spawned.add(child);
  const exited = new Promise((done) => child.once("exit", (code) => done(code)));
  return { child, exited, debugPort, dataDir, startedAt, env };
}

async function waitForWindow(shell) {
  const found = await waitFor("the Uriel window", () => {
    const window = mainWindow(shell.child.pid);
    return window?.visible ? window : null;
  });
  return { window: found, ms: Date.now() - shell.startedAt };
}

async function main() {
  restoreWindowState = setAsideWindowState();
  info("shell", exe);

  // 1. Start, 9. no console window, 8. the data folder, and the page loads from the real server.
  const first = await launchShell("first");
  const sawConsole = [];
  const sampler = setInterval(() => {
    try {
      const pids = descendants(first.child.pid).map((row) => row.ProcessId);
      for (const window of win32("list", ["-Pids", pids.join(",")])) {
        if (
          window.visible &&
          /ConsoleWindowClass|CASCADIA_HOSTING_WINDOW_CLASS/.test(window.class)
        ) {
          sawConsole.push(window.class);
        }
      }
    } catch {
      // the sampler must never end the test
    }
  }, 400);
  const { window: shown, ms: coldStartMs } = await waitForWindow(first);
  clearInterval(sampler);
  check("window titled Uriel appears", shown.title === "Uriel", `${coldStartMs} ms from launch`);
  check(
    "no console window at start (parity 9)",
    sawConsole.length === 0,
    sawConsole.join(",") || "none seen",
  );

  const nodeRows = descendants(first.child.pid).filter(
    (row) => row.ParentProcessId === first.child.pid && /^node(\.exe)?$/i.test(row.Name),
  );
  check(
    "the shell started node as its direct child",
    nodeRows.length === 1,
    nodeRows.map((r) => r.ProcessId).join(","),
  );

  const { browser, page } = await connectPage(first.debugPort);
  const appUrl = new URL(page.url());
  check(
    "the window loads the real server page",
    appUrl.hostname === "127.0.0.1",
    `${appUrl.origin}`,
  );
  const health = await page.evaluate(() => fetch("/api/health").then((r) => r.json()));
  check("/api/health answers through the page", health.ok === true, JSON.stringify(health));
  const bodyText = await page.evaluate(() =>
    document.body.innerText.slice(0, 80).replace(/\s+/g, " "),
  );
  info("page text", bodyText);
  check("the page rendered something", bodyText.length > 0);
  check(
    "server used the data folder it was given (parity 8)",
    readdirSync(first.dataDir).length > 0,
    readdirSync(first.dataDir).slice(0, 4).join(","),
  );

  // 6. The window never leaves the app.
  const before = page.url();
  // Without the shell's navigation policy WebView2 would follow about:blank and the file: link.
  for (const target of ["about:blank", "file:///C:/Windows/win.ini"]) {
    await page.evaluate((href) => {
      location.href = href;
    }, target);
    await sleep(800);
    check(
      `a ${target.split(":")[0]}: navigation does not move the window (parity 6)`,
      page.url() === before,
    );
  }
  const bigWindows = () =>
    win32("list", [
      "-Pids",
      descendants(first.child.pid)
        .map((r) => r.ProcessId)
        .join(","),
    ]).filter((w) => w.visible && w.width > 50);
  const windowsBefore = bigWindows().length;
  await page.evaluate(() => {
    window.open("about:blank");
  });
  await sleep(1000);
  const windowsAfter = bigWindows().length;
  check(
    "window.open creates no second window (parity 6)",
    windowsAfter === windowsBefore,
    `${windowsBefore} visible window(s) before, ${windowsAfter} after`,
  );
  await browser.close();

  // 3. Closing the window keeps Uriel running (hides it). 1. A second launch brings it back.
  const initial = mainWindow(first.child.pid);
  win32("close", ["-Hwnd", String(initial.hwnd)]);
  await waitFor("the window to hide", () => mainWindow(first.child.pid)?.visible === false, 5000);
  check(
    "closing the window hides it and the shell keeps running (parity 3)",
    isAlive(first.child.pid),
  );
  const healthy = await fetch(`${appUrl.origin}/api/health`)
    .then((r) => r.ok)
    .catch(() => false);
  check("the server keeps running while the window is hidden", healthy);

  const second = spawn(exe, [], { env: first.env, stdio: "ignore" });
  const secondCode = await new Promise((done) => second.once("exit", (code) => done(code)));
  const restored = await waitFor(
    "the hidden window to come back",
    () => {
      const window = mainWindow(first.child.pid);
      return window?.visible ? window : null;
    },
    5000,
  );
  check("a second launch shows the hidden window (parity 1)", restored.visible && !restored.iconic);
  check(
    "the second launch exits by itself (parity 1)",
    secondCode === 0 || secondCode === null,
    `exit code ${secondCode}`,
  );
  const shellsRunning = processTable().filter((row) => row.Name.toLowerCase() === "uriel.exe");
  check(
    "only one shell is running (parity 1)",
    shellsRunning.length === 1,
    `${shellsRunning.length}`,
  );

  // The window came back from the tray; a thread created now still streams (Wave 3 Task 15 lowers
  // the WebView2 memory target while hidden, so coming back must not wedge the page).
  {
    let streams = false;
    let detail = "";
    let trayBrowser = null;
    try {
      const connected = await connectPage(first.debugPort);
      trayBrowser = connected.browser;
      const trayPage = connected.page;
      await trayPage.getByRole("button", { name: "New scratch thread" }).click();
      const dialog = trayPage.getByRole("dialog", { name: "New thread" });
      await dialog.getByLabel("Project").selectOption({ label: "Scratch (no project)" });
      await dialog.getByRole("button", { name: /^Model/ }).click();
      await trayPage.getByRole("combobox", { name: "Search models" }).fill("replay-fast");
      await trayPage.keyboard.press("Enter");
      await dialog.getByRole("button", { name: /^Model Replay fast/ }).waitFor();
      await dialog.getByLabel("Title").fill("After tray");
      await dialog.getByRole("button", { name: "Create thread" }).click();
      await dialog.waitFor({ state: "detached", timeout: 15_000 });
      await trayPage.getByRole("log", { name: "Conversation transcript" }).waitFor({
        state: "visible",
        timeout: 15_000,
      });
      await trayPage
        .getByRole("textbox", { name: "Message", exact: true })
        .fill("hello after the tray");
      await trayPage.getByRole("button", { name: "Send message" }).click();
      await trayPage.getByText(/Replay echo\. You wrote:/).waitFor({
        state: "visible",
        timeout: 15_000,
      });
      streams = true;
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    } finally {
      await trayBrowser?.close().catch(() => undefined);
    }
    check("a thread streams after the window comes back from the tray", streams, detail);
  }

  win32("show", ["-Hwnd", String(restored.hwnd), "-Cmd", "minimize"]);
  await waitFor("the window to minimise", () => mainWindow(first.child.pid)?.iconic === true, 5000);
  const third = spawn(exe, [], { env: first.env, stdio: "ignore" });
  await new Promise((done) => third.once("exit", () => done()));
  const unminimised = await waitFor(
    "the minimised window to come back",
    () => {
      const window = mainWindow(first.child.pid);
      return window && !window.iconic ? window : null;
    },
    5000,
  );
  check(
    "a second launch restores a minimised window (parity 1)",
    unminimised.visible && !unminimised.iconic,
  );
  const foreground = win32("foreground");
  info(
    "foreground after second launch",
    `pid ${foreground.pid} (${foreground.pid === first.child.pid ? "the shell" : "another app"})`,
  );

  // 2. Size, position and maximised state are remembered. Closing saves; killing the shell then
  // proves it was saved to disk and not only kept in memory.
  const wanted = { x: 140, y: 90, w: 1180, h: 760 };
  win32("set-rect", [
    "-Hwnd",
    String(unminimised.hwnd),
    "-X",
    String(wanted.x),
    "-Y",
    String(wanted.y),
    "-W",
    String(wanted.w),
    "-H",
    String(wanted.h),
  ]);
  await sleep(500);
  const set = mainWindow(first.child.pid);
  win32("close", ["-Hwnd", String(set.hwnd)]);
  await waitFor("the window to hide", () => mainWindow(first.child.pid)?.visible === false, 5000);
  const treeBeforeKill = descendants(first.child.pid).map((row) => row.ProcessId);
  killTree(first.child.pid);
  await first.exited;
  await sleep(1000);
  const orphans = treeBeforeKill.filter((pid) => pid !== first.child.pid && isAlive(pid));
  check(
    "killing the shell leaves no process of its tree behind (job object)",
    orphans.length === 0,
    orphans.length === 0
      ? `${treeBeforeKill.length} processes ended`
      : `still alive: ${orphans.join(",")}`,
  );

  const reopened = await launchShell("second");
  const { window: back } = await waitForWindow(reopened);
  const tolerance = 3;
  const near = (a, b) => Math.abs(a - b) <= tolerance;
  check(
    "size and position are remembered (parity 2)",
    near(back.left, set.left) &&
      near(back.top, set.top) &&
      near(back.width, set.width) &&
      near(back.height, set.height),
    `saved ${set.left},${set.top} ${set.width}x${set.height}; restored ${back.left},${back.top} ${back.width}x${back.height}`,
  );
  win32("show", ["-Hwnd", String(back.hwnd), "-Cmd", "maximize"]);
  await waitFor(
    "the window to maximise",
    () => mainWindow(reopened.child.pid)?.zoomed === true,
    5000,
  );
  win32("close", ["-Hwnd", String(back.hwnd)]);
  await waitFor(
    "the window to hide",
    () => mainWindow(reopened.child.pid)?.visible === false,
    5000,
  );
  killTree(reopened.child.pid);
  await reopened.exited;
  const third2 = await launchShell("third");
  const { window: maxed } = await waitForWindow(third2);
  check("the maximised state is remembered (parity 2)", maxed.zoomed === true);

  // 5. If the server stops, an error box says so and the shell quits.
  const serverRow = descendants(third2.child.pid).find((row) => /^node(\.exe)?$/i.test(row.Name));
  killTree(serverRow.ProcessId);
  const dialog = await waitFor(
    "the server-stopped error box",
    () => {
      const windows = win32("list", ["-Pids", String(third2.child.pid)]);
      return windows.find((w) => w.visible && /server stopped/i.test(w.title)) ?? null;
    },
    15_000,
  );
  check(
    "an error box says the server stopped (parity 5)",
    /Uriel server stopped/.test(dialog.title),
    dialog.title,
  );
  win32("close", ["-Hwnd", String(dialog.hwnd)]);
  const quitCode = await Promise.race([third2.exited, sleep(10_000).then(() => "still running")]);
  check("the shell quits after the error box (parity 5)", quitCode === 1, `exit code ${quitCode}`);
}

try {
  await main();
} catch (error) {
  check("the smoke run completed", false, error instanceof Error ? error.message : String(error));
} finally {
  for (const child of spawned)
    if (child.pid !== undefined && isAlive(child.pid)) killTree(child.pid);
  await sleep(500);
  restoreWindowState();
  try {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 30, retryDelay: 500 });
  } catch (error) {
    info(
      "cleanup",
      `could not remove ${workDir}: ${error instanceof Error ? error.message : error}`,
    );
  }
}

process.exitCode = report.summarize();
