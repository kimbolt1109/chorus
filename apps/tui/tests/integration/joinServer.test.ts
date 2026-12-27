import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ShellSnapshot } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startServer, type StartedServer } from "@/bootstrap/serverProcess.js";
import { createUrielClient, type UrielClient } from "@/client/urielClient.js";
import { stripAnsi } from "@/ui/ansi.js";

const appDir = fileURLToPath(new URL("../..", import.meta.url));
const fixture = (name: string): string => join(appDir, "tests", "integration", "fixtures", name);

// Each program is translated from its source when it starts, which is slow on a busy PC.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });
const WAIT = { timeout: 60_000, interval: 100 };

const ALREADY_OPEN =
  'Uriel is already open. Close it, or switch on "Let a terminal on this computer join" in its settings, and try again.\n';

interface Terminal {
  readonly output: () => string;
  readonly stderr: () => string;
  readonly exit: Promise<number | null>;
  type(keys: string): void;
}

describe("a terminal beside an open Uriel", () => {
  let root = "";
  let env: NodeJS.ProcessEnv = {};
  let silentUrl = "";
  let open: StartedServer;
  let owner: UrielClient;
  const children: ChildProcess[] = [];

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "uriel-join-")));
    const home = join(root, "home");
    mkdirSync(home);
    mkdirSync(join(root, "project"));
    const system = process.env.SystemRoot ?? "C:\\Windows";
    env = {
      SystemRoot: system,
      ComSpec: join(system, "System32", "cmd.exe"),
      PATH: home,
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TEMP: home,
      TMP: home,
      APP_HOME_DIR: home,
      APP_DATA_DIR: join(root, "data"),
      APP_SERVER_ENTRY: fixture("sourceServer.mjs"),
    };
    const listener = createServer().listen(0, "127.0.0.1");
    await once(listener, "listening");
    silentUrl = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
    listener.close();

    open = await startServer({ entry: fixture("sourceServer.mjs"), env, timeoutMs: 60_000 });
    owner = createUrielClient({ serverUrl: open.serverUrl, sessionToken: open.sessionToken });
    await owner.connect();
  });

  afterEach(async () => {
    for (const child of children.splice(0)) {
      if (child.exitCode === null && child.kill("SIGKILL")) await once(child, "exit");
    }
    owner.close();
    await open.stop();
    await vi.waitFor(() => rmSync(root, { recursive: true, force: true }), 20_000);
  });

  function startTerminal(serverUrl = silentUrl): Terminal {
    const child = spawn(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), fixture("uriel.ts")],
      {
        cwd: join(root, "project"),
        env: {
          ...env,
          TEST_SERVER_URL: serverUrl,
          TSX_TSCONFIG_PATH: join(appDir, "tsconfig.json"),
        },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    children.push(child);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    return {
      output: () => stripAnsi(stdout).replace(/[\s│┃|]+/g, " "),
      stderr: () => stderr,
      exit: once(child, "close").then(([code]) => code as number | null),
      type: (keys) => void child.stdin.write(keys),
    };
  }

  const setJoin = (terminalJoin: boolean) =>
    owner.request("preferences.update", { patch: { terminalJoin } });

  function projects(): Promise<string[]> {
    return new Promise((resolve) => {
      const stop = owner.subscribe<ShellSnapshot>(
        { kind: "shell" },
        {
          onSnapshot: (snapshot) => {
            resolve(snapshot.projects.map((project) => project.path));
            queueMicrotask(() => stop());
          },
          onEvent: () => undefined,
        },
      );
    });
  }

  it("works in the open Uriel, and leaves it running when it quits", async () => {
    await setJoin(true);
    const terminal = startTerminal();
    await expect.poll(projects, WAIT).toEqual([join(root, "project")]);
    terminal.type("\x03");
    await expect(terminal.exit).resolves.toBe(0);
    expect(terminal.stderr()).toBe("");
    await expect(owner.request("preferences.get", {})).resolves.toMatchObject({
      terminalJoin: true,
    });
  });

  it("says what to do when it may not join, and leaves the open Uriel alone", async () => {
    const terminal = startTerminal();
    await expect(terminal.exit).resolves.toBe(1);
    expect(terminal.stderr()).toBe(
      `Uriel's data folder is in use. Waiting a few seconds in case the other Uriel is closing…\n${ALREADY_OPEN}`,
    );
    expect(terminal.output()).toBe("");
    await expect(projects()).resolves.toEqual([]);
  });

  it("says the same when the server on its usual port wants a token it does not have", async () => {
    const terminal = startTerminal(open.serverUrl);
    await expect(terminal.exit).resolves.toBe(1);
    expect(terminal.stderr()).toBe(
      ALREADY_OPEN.replace(
        "\n",
        " An older Uriel does not have this setting and has to be closed.\n",
      ),
    );
  });

  it("is sent away at once when the owner switches the setting off", async () => {
    await setJoin(true);
    const terminal = startTerminal();
    await expect.poll(projects, WAIT).toHaveLength(1);
    await setJoin(false);
    await expect
      .poll(terminal.output, WAIT)
      .toContain('"Let a terminal on this computer join" was switched off in Uriel');
    expect(existsSync(join(root, "data", "terminal-join.json"))).toBe(false);
    terminal.type("\x03");
    await expect(terminal.exit).resolves.toBe(0);
  });

  it("says that the Uriel it joined was closed, and does not start one of its own", async () => {
    await setJoin(true);
    const terminal = startTerminal();
    await expect.poll(projects, WAIT).toHaveLength(1);
    await expect(open.stop()).resolves.toBe(true);
    await expect
      .poll(terminal.output, WAIT)
      .toContain("The Uriel that this terminal had joined was closed");
    expect(terminal.output()).toContain("uriel --continue");
    terminal.type("\x03");
    await expect(terminal.exit).resolves.toBe(0);
    expect(terminal.stderr()).toBe("");
  });
});
