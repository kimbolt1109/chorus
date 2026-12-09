// Smoke test for the self-contained installer (parity item 10, spec 12.3): installs the built NSIS
// setup for the current user into a temporary folder, starts the installed app with a PATH that
// has no Node on it, waits for the server it starts to answer /api/health, quits it, uninstalls,
// and checks that the install folder and the Start menu shortcut are gone.
//
//   node tests/smoke/installer.mjs [--installer path\to\Uriel_x.y.z_x64-setup.exe]
//
// Needs `pnpm run package:shell` first. It never touches real data: the app gets a temporary
// APP_DATA_DIR and WebView2 profile, and the installer's own side effects (the install-location
// registry value, the shortcuts) are checked before and put back after. It refuses to run, and
// waits for it, while another Uriel.exe is running (the single-instance guard would hand the
// launch over to it) and refuses while a real Uriel install exists. It ends only processes it
// started itself.
/* global fetch, document -- fetch is Node's; document runs inside the page */
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import {
  connectPage,
  createReporter,
  descendants,
  freePort,
  isAlive,
  killTree,
  mainWindow,
  powershell,
  processTable,
  setAsideWindowState,
  sleep,
  waitFor,
} from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const shellDir = resolve(here, "..", "..");
const { check, info, summarize } = createReporter();

const config = JSON.parse(readFileSync(join(shellDir, "src-tauri", "tauri.conf.json"), "utf8"));
const argInstaller = process.argv.includes("--installer")
  ? process.argv[process.argv.indexOf("--installer") + 1]
  : null;
const installer =
  argInstaller ??
  join(
    shellDir,
    "src-tauri",
    "target",
    "release",
    "bundle",
    "nsis",
    `${config.productName}_${config.version}_x64-setup.exe`,
  );
if (!existsSync(installer)) {
  throw new Error(`No installer at ${installer}. Run \`pnpm run package:shell\` first.`);
}

const product = config.productName;
const exeName = `${config.mainBinaryName}.exe`;
const uninstallKey = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${product}`;
const locationKey = `HKCU\\Software\\${product}\\${product}`;
const startMenuLink = join(
  process.env.APPDATA ?? "",
  "Microsoft",
  "Windows",
  "Start Menu",
  "Programs",
  `${product}.lnk`,
);
const desktopLink = join(process.env.USERPROFILE ?? "", "Desktop", `${product}.lnk`);

const workDir = mkdtempSync(join(tmpdir(), "uriel-installer-smoke-"));
const installDir = join(workDir, "app");
const spawned = new Set();

/** The files the installed app must carry, relative to the install folder. */
const REQUIRED_FILES = [
  [exeName],
  ["uninstall.exe"],
  ["node", "node.exe"],
  ["server", "index.js"],
  ["web", "index.html"],
  ["node_modules", "node-pty", "package.json"],
  ["node_modules", "node-pty", "lib", "index.js"],
  ["node_modules", "node-pty", "lib", "shared", "conout.js"],
  ["node_modules", "node-pty", "lib", "worker", "conoutSocketWorker.js"],
  ["node_modules", "node-pty", "prebuilds", "win32-x64", "conpty.node"],
  ["node_modules", "node-pty", "prebuilds", "win32-x64", "pty.node"],
];

function registryDefault(key) {
  const result = spawnSync("reg.exe", ["query", key, "/ve"], { encoding: "utf8" });
  if (result.status !== 0) return null;
  const line = result.stdout.split(/\r?\n/).find((text) => text.includes("REG_SZ"));
  return line === undefined ? "" : line.slice(line.indexOf("REG_SZ") + "REG_SZ".length).trim();
}

function registryExists(key) {
  return spawnSync("reg.exe", ["query", key], { encoding: "utf8" }).status === 0;
}

/** Puts the install-location value the installer overwrites back as it was (or removes it). */
function restoreInstallLocation(original) {
  if (original === null) {
    spawnSync("reg.exe", ["delete", locationKey, "/f"], { stdio: "ignore" });
    const parent = `HKCU\\Software\\${product}`;
    const left = spawnSync("reg.exe", ["query", parent], { encoding: "utf8" }).stdout ?? "";
    const entries = left
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "" && !line.startsWith("HKEY"));
    if (registryExists(parent) && entries.length === 0) {
      spawnSync("reg.exe", ["delete", parent, "/f"], { stdio: "ignore" });
    }
    return;
  }
  spawnSync("reg.exe", ["add", locationKey, "/ve", "/d", original, "/f"], { stdio: "ignore" });
}

function runningShells() {
  return processTable().filter((row) => row.Name.toLowerCase() === exeName.toLowerCase());
}

/** Processes whose command line names the folder: ones this run started (its own temp folder). */
function processesUsing(folder) {
  const needle = folder.toLowerCase();
  return processTable().filter(
    (row) =>
      row.ProcessId !== process.pid && (row.CommandLine ?? "").toLowerCase().includes(needle),
  );
}

function directorySize(folder) {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    files += 1;
    bytes += statSync(join(entry.parentPath, entry.name)).size;
  }
  return { files, bytes };
}

const megabytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

/** System folders only: no Node, from whatever PATH the caller has. */
function environmentWithoutNode() {
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const path = [
    join(system, "System32"),
    system,
    join(system, "System32", "Wbem"),
    join(system, "System32", "WindowsPowerShell", "v1.0"),
  ];
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      !["PATH", "APP_SERVER_ENTRY", "APP_WEB_DIR", "ELECTRON_RUN_AS_NODE"].includes(
        key.toUpperCase(),
      )
    ) {
      env[key] = value;
    }
  }
  env.PATH = path.join(";");
  return { env, path };
}

function shortcutTarget(link) {
  return powershell([
    "-Command",
    `(New-Object -ComObject WScript.Shell).CreateShortcut('${link}').TargetPath`,
  ]);
}

const samePath = (a, b) => a.toLowerCase() === b.toLowerCase();

async function main() {
  info("installer", installer);
  const { size: installerBytes } = statSync(installer);
  info("installer size", `${installerBytes} B (${megabytes(installerBytes)})`);

  // Preconditions that keep this run from disturbing anything real.
  await waitFor(
    "other Uriel processes to finish (the single-instance guard would hand the launch to them)",
    () => runningShells().length === 0,
    180_000,
    2000,
  );
  for (const link of [startMenuLink, desktopLink]) {
    if (existsSync(link)) {
      throw new Error(
        `${link} exists already. A real ${product} install owns it; refusing to overwrite it.`,
      );
    }
  }
  if (registryExists(uninstallKey)) {
    throw new Error(
      `${uninstallKey} exists. A real ${product} install is present; refusing to touch it.`,
    );
  }
  const originalLocation = registryDefault(locationKey);
  info("install location value before", originalLocation ?? "not set");
  const restoreWindowState = setAsideWindowState();
  let installed = false;
  let uninstalled = false;

  try {
    // 1. Install for the current user into the temporary folder, silently.
    const installStart = Date.now();
    const install = spawnSync(installer, ["/S", `/D=${installDir}`], { windowsHide: true });
    installed = existsSync(installDir);
    check(
      "the silent install exits 0",
      install.status === 0,
      `exit ${install.status}, ${Date.now() - installStart} ms`,
    );
    for (const parts of REQUIRED_FILES) {
      check(`installed: ${parts.join("/")}`, existsSync(join(installDir, ...parts)));
    }
    const { files, bytes } = directorySize(installDir);
    info("installed size", `${bytes} B (${megabytes(bytes)}) in ${files} files`);
    check(
      "a Start menu shortcut points at the installed exe",
      existsSync(startMenuLink) &&
        samePath(shortcutTarget(startMenuLink), join(installDir, exeName)),
      existsSync(startMenuLink) ? shortcutTarget(startMenuLink) : "missing",
    );

    // 2. The same PATH the app will get has no node on it, so only the bundled one can work.
    const { env: cleanEnv, path } = environmentWithoutNode();
    const where = spawnSync("where.exe", ["node"], { env: cleanEnv, encoding: "utf8" });
    check(
      "node is not on the PATH the app gets",
      where.status !== 0 && !path.some((dir) => existsSync(join(dir, "node.exe"))),
      path.join(";"),
    );
    const installedNode = join(installDir, "node", "node.exe");
    const nodeVersion = spawnSync(installedNode, ["--version"], {
      env: cleanEnv,
      encoding: "utf8",
    });
    check(
      "the installed node.exe runs",
      nodeVersion.status === 0 && /^v24\./.test(nodeVersion.stdout),
      nodeVersion.stdout.trim(),
    );

    const probe = [
      `const pty = require(${JSON.stringify(join(installDir, "node_modules", "node-pty"))});`,
      "const term = pty.spawn('cmd.exe', ['/d', '/c', 'echo uriel-pty-ok'], {});",
      "let output = '';",
      "term.onData((data) => { output += data; });",
      "term.onExit(() => { process.exit(output.includes('uriel-pty-ok') ? 0 : 1); });",
    ].join("\n");
    const pty = spawnSync(installedNode, ["-e", probe], {
      env: cleanEnv,
      encoding: "utf8",
      timeout: 30_000,
    });
    check(
      "the installed node-pty spawns a terminal",
      pty.status === 0,
      pty.status === 0 ? "ok" : `${pty.stderr}`.trim(),
    );

    // 3. Start the installed app. APP_PORT is fixed so the test can ask the server directly.
    const port = await freePort();
    const debugPort = await freePort();
    const dataDir = join(workDir, "data");
    mkdirSync(dataDir, { recursive: true });
    const startedAt = Date.now();
    const shell = spawn(join(installDir, exeName), [], {
      env: {
        ...cleanEnv,
        APP_DATA_DIR: dataDir,
        APP_PORT: String(port),
        WEBVIEW2_USER_DATA_FOLDER: join(workDir, "webview"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort}`,
      },
      stdio: "ignore",
    });
    spawned.add(shell);
    const exited = new Promise((done) => shell.once("exit", (code) => done(code)));

    const health = await waitFor(
      "/api/health on the server the app started",
      async () => {
        if (!isAlive(shell.pid))
          throw new Error("the installed app exited before the server answered");
        try {
          const answer = await fetch(`http://127.0.0.1:${port}/api/health`);
          const body = await answer.json();
          return answer.status === 200 && body.ok === true ? body : null;
        } catch {
          return null;
        }
      },
      60_000,
      250,
    );
    check(
      "/api/health answers on the app's server",
      health.ok === true,
      `port ${port}, ${Date.now() - startedAt} ms from launch`,
    );

    const nodeRows = descendants(shell.pid).filter((row) => /^node(\.exe)?$/i.test(row.Name));
    const server = nodeRows[0];
    check(
      "the server runs on the bundled node.exe",
      nodeRows.length === 1 &&
        server.ExecutablePath !== null &&
        samePath(server.ExecutablePath, installedNode),
      server?.ExecutablePath ?? "no node process",
    );
    check(
      "the server runs the bundled server/index.js",
      server !== undefined &&
        (server.CommandLine ?? "")
          .toLowerCase()
          .includes(join(installDir, "server", "index.js").toLowerCase()),
      server?.CommandLine ?? "",
    );

    const shown = await waitFor("the Uriel window", () => {
      const found = mainWindow(shell.pid);
      return found?.visible ? found : null;
    });
    check(
      "the window titled Uriel appears",
      shown.title === "Uriel",
      `${Date.now() - startedAt} ms from launch`,
    );
    const { browser, page } = await connectPage(debugPort);
    const bodyText = await page.evaluate(() =>
      document.body.innerText.slice(0, 80).replace(/\s+/g, " "),
    );
    info("page text", bodyText);
    check(
      "the bundled web UI rendered in the window",
      bodyText.length > 0 && new URL(page.url()).port === String(port),
    );
    check(
      "the server used the data folder it was given",
      readdirSync(dataDir).length > 0,
      readdirSync(dataDir).slice(0, 4).join(","),
    );
    await browser.close();

    // 4. Quit: end the app we started and everything in its tree (the job object takes the server).
    const tree = descendants(shell.pid).map((row) => row.ProcessId);
    killTree(shell.pid);
    await exited;
    await sleep(1500);
    const left = tree.filter((pid) => isAlive(pid));
    check(
      "quitting leaves no process of the app's tree behind",
      left.length === 0,
      left.length === 0 ? `${tree.length} processes ended` : `still alive: ${left.join(",")}`,
    );
    const stillAnswers = await fetch(`http://127.0.0.1:${port}/api/health`).then(
      () => true,
      () => false,
    );
    check("the server's port is closed after quitting", !stillAnswers);

    // 5. Uninstall. The uninstaller copies itself to %TEMP% and returns at once; the copy removes
    // the folder first and the shortcuts and registry entry after, so wait for it to finish.
    const uninstall = spawnSync(join(installDir, "uninstall.exe"), ["/S"], { windowsHide: true });
    check("the silent uninstall starts", uninstall.status === 0, `exit ${uninstall.status}`);
    try {
      await waitFor(
        "the uninstaller to finish",
        () => !existsSync(installDir) && processesUsing(installDir).length === 0,
        90_000,
        500,
      );
    } catch {
      // reported by the checks below
    }
    uninstalled = !existsSync(installDir);
    check("the install folder is gone after the uninstall", !existsSync(installDir), installDir);
    check(
      "the Start menu shortcut is gone after the uninstall",
      !existsSync(startMenuLink),
      startMenuLink,
    );
    check(
      "the Desktop shortcut is gone after the uninstall",
      !existsSync(desktopLink),
      desktopLink,
    );
    check("the uninstall registry entry is gone", !registryExists(uninstallKey), uninstallKey);
  } finally {
    for (const child of spawned) {
      if (child.pid !== undefined && isAlive(child.pid)) killTree(child.pid);
    }
    if (installed && !uninstalled && existsSync(join(installDir, "uninstall.exe"))) {
      spawnSync(join(installDir, "uninstall.exe"), ["/S"], { windowsHide: true });
      await sleep(8000);
    }
    restoreInstallLocation(originalLocation);
    restoreWindowState();
  }
}

try {
  await main();
} catch (error) {
  check(
    "the installer smoke run completed",
    false,
    error instanceof Error ? error.message : String(error),
  );
} finally {
  for (const row of processesUsing(workDir)) killTree(row.ProcessId);
  await sleep(500);
  try {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 30, retryDelay: 500 });
  } catch (error) {
    info(
      "cleanup",
      `could not remove ${workDir}: ${error instanceof Error ? error.message : error}`,
    );
  }
}

process.exitCode = summarize();
