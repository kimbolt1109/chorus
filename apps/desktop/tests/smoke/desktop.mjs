import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import { _electron as electron, expect } from "@playwright/test";
import electronExecutable from "electron";

const desktopDir = fileURLToPath(new URL("../../", import.meta.url));
// `--packaged <dir>` launches the packaged Chorus.exe from `pnpm run package:win` instead of dist/.
const packagedFlag = process.argv.indexOf("--packaged");
const packagedDir =
  packagedFlag === -1 ? null : resolve(desktopDir, process.argv[packagedFlag + 1] ?? "");
const executablePath = packagedDir === null ? electronExecutable : join(packagedDir, "Chorus.exe");
const entryArgs = packagedDir === null ? [join(desktopDir, "dist", "main.js")] : [];
const tmp = await mkdtemp(join(tmpdir(), "chorus-electron-smoke-"));
let app;

try {
  app = await electron.launch({
    executablePath,
    args: [...entryArgs, `--user-data-dir=${join(tmp, "profile")}`],
    cwd: desktopDir,
    env: { ...process.env, APP_DATA_DIR: join(tmp, "data"), APP_PORT: "0" },
    timeout: 30_000,
  });
  const window = await app.firstWindow();
  await expect(window.getByRole("heading", { name: "Start a new thread" })).toBeVisible();
  await window
    .getByRole("complementary", { name: "Projects and runs" })
    .getByRole("button", { name: "Add project" })
    .click();
  await expect(window.getByRole("dialog", { name: "Add project" })).toBeVisible();
  const { origin, fragment, sandboxed, preloadLoaded } = await window.evaluate(() => ({
    origin: globalThis.location.origin,
    fragment: globalThis.location.hash,
    sandboxed: typeof globalThis.require === "undefined",
    preloadLoaded: globalThis.chorusDesktop?.isDesktop === true,
  }));
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(fragment, "");
  assert.equal(sandboxed, true);
  assert.equal(preloadLoaded, true);
  assert.equal(
    (
      await globalThis.fetch(`${origin}/api/health`, {
        signal: globalThis.AbortSignal.timeout(2_000),
      })
    ).ok,
    true,
  );

  await app.close();
  app = undefined;
  await expect
    .poll(async () => {
      try {
        await globalThis.fetch(`${origin}/api/health`, {
          signal: globalThis.AbortSignal.timeout(500),
        });
        return "listening";
      } catch {
        return "closed";
      }
    })
    .toBe("closed");
  process.stdout.write(
    `${packagedDir === null ? "Electron" : "Packaged Chorus.exe"} launched, authenticated, and shut down its local server.\n`,
  );
} finally {
  await app?.close();
  await rm(tmp, { recursive: true, force: true, maxRetries: 5 });
}
