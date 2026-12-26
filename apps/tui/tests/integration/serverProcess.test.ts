import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startServer } from "@/bootstrap/serverProcess.js";

const appDir = fileURLToPath(new URL("../..", import.meta.url));
const fixture = (name: string): string => join(appDir, "tests", "integration", "fixtures", name);

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const startFolder = process.cwd();

describe("a server started by the terminal", { timeout: 60_000 }, () => {
  let root = "";
  let entry = "";
  let env: NodeJS.ProcessEnv = {};

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "uriel-stop-"));
    // A folder name that cmd.exe would misread without quotes.
    mkdirSync(join(root, "a & (b)"));
    entry = join(root, "a & (b)", "server.mjs");
    copyFileSync(fixture("fakeServer.mjs"), entry);
    env = {
      ...process.env,
      APP_DATA_DIR: join(root, "data"),
      FAKE_SERVER_REPORT: join(root, "report.json"),
    };
  });

  afterEach(async () => {
    process.chdir(startFolder);
    vi.unstubAllEnvs();
    for (const pid of pids()) if (isAlive(pid)) process.kill(pid, "SIGKILL");
    // The hidden cmd.exe works in this folder too and ends just after its server.
    await vi.waitFor(() => rmSync(root, { recursive: true, force: true }), 10_000);
  });

  function pids(): number[] {
    try {
      const report = JSON.parse(readFileSync(join(root, "report.json"), "utf8")) as {
        pids: number[];
      };
      return report.pids;
    } catch {
      return [];
    }
  }

  it("ends its agents and itself when it is asked to stop", async () => {
    const server = await startServer({ entry, env });
    expect(pids().map(isAlive)).toEqual([true, true, true]);
    await expect(server.stop()).resolves.toBe(true);
    await vi.waitFor(() => expect(pids().map(isAlive)).toEqual([false, false, false]), 5_000);
  });

  it("leaves nothing running when it ignores the request", async () => {
    env.FAKE_SERVER_MODE = "stubborn";
    const server = await startServer({ entry, env, stopGraceMs: 200 });
    await expect(server.stop()).resolves.toBe(true);
    await vi.waitFor(() => expect(pids().map(isAlive)).toEqual([false, false, false]), 5_000);
  });

  it.runIf(process.platform === "win32")(
    "is started and ended by Windows' own programs, not by those in the current folder",
    async () => {
      const repository = join(root, "repository");
      mkdirSync(repository);
      for (const name of ["cmd.exe", "taskkill.exe"]) {
        copyFileSync("C:\\Windows\\System32\\whoami.exe", join(repository, name));
      }
      // Claude Code sets it for everything it starts, and with it this test could not fail.
      vi.stubEnv("NoDefaultCurrentDirectoryInExePath", undefined);
      process.chdir(repository);
      env.FAKE_SERVER_MODE = "stubborn";
      const server = await startServer({ entry, env, stopGraceMs: 200 });
      await expect(server.stop()).resolves.toBe(true);
      await vi.waitFor(() => expect(pids().map(isAlive)).toEqual([false, false, false]), 5_000);
    },
  );

  it("still ends its agents and itself when the terminal is killed", async () => {
    const terminal = spawn(
      process.execPath,
      ["--import", "tsx", fixture("standInTerminal.ts"), entry],
      { cwd: appDir, env, stdio: ["ignore", "pipe", "inherit"], windowsHide: true },
    );
    await new Promise<void>((started) => terminal.stdout.once("data", () => started()));
    expect(pids().map(isAlive)).toEqual([true, true, true]);
    terminal.kill("SIGKILL");
    await vi.waitFor(() => expect(pids().map(isAlive)).toEqual([false, false, false]), 15_000);
  });
});
