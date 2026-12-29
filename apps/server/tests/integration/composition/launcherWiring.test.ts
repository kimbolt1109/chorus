import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { WorkflowStepSchema } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createChorusApp, type ChorusApp } from "@/index.js";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { builtLauncher } from "@tests/support/launcher.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

vi.setConfig({ testTimeout: 30_000 });

const SESSION_TOKEN = "launcher-wiring-session-token-0000";
/** Starts a helper that does not hang on it, writes the helper's id to a file, and crashes. */
const CRASH = `
  const helper = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });
  helper.unref();
  require('node:fs').writeFileSync(process.argv[2], String(helper.pid));
  process.exit(9);
`;

let dir: string;
let script: string;
let app: ChorusApp;
let rpc: RpcSocket;
let helper = 0;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function expectHelperGone(pidFile: string): Promise<void> {
  await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 15_000, interval: 25 });
  await vi.waitFor(() =>
    expect((helper = Number(readFileSync(pidFile, "utf8")))).toBeGreaterThan(0),
  );
  await vi.waitFor(() => expect(isAlive(helper)).toBe(false), { timeout: 5000, interval: 25 });
}

beforeEach(async () => {
  dir = createTempDir("uriel launcher wiring ");
  script = join(dir, "crash.cjs");
  writeFileSync(script, CRASH);
  const homeDir = join(dir, "home");
  mkdirSync(homeDir);
  const windows = process.env.SystemRoot ?? "C:\\Windows";
  const system = join(windows, "System32");
  app = createChorusApp({
    config: {
      port: 0,
      host: "127.0.0.1",
      dataDir: join(dir, "data"),
      logLevel: "error",
      sessionToken: SESSION_TOKEN,
      webDir: null,
      publicUrl: "http://127.0.0.1",
      env: { SystemRoot: windows, ComSpec: join(system, "cmd.exe"), PATH: system, TEMP: dir },
    },
    homeDir,
    startBackgroundWork: false,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const { port } = app.server.address() as AddressInfo;
  rpc = new RpcSocket(`ws://127.0.0.1:${port}/ws?token=${SESSION_TOKEN}`);
  await rpc.ready();
});

afterEach(async () => {
  if (helper > 0 && isAlive(helper)) process.kill(helper);
  helper = 0;
  rpc.close();
  await app.close();
  removeTempDirs();
});

describe.skipIf(builtLauncher === null)("the job launcher in createChorusApp", () => {
  it("starts the agent CLIs", async () => {
    const pidFile = join(dir, "agent.pid");
    await rpc.call("providers.saveProfile", {
      profile: {
        id: "crasher",
        kind: "tui",
        label: "Crasher",
        binaryPath: process.execPath,
        enabled: true,
        tuiCommand: ["node", script, pidFile, "{prompt}"],
        lean: false,
        maxConcurrentSessions: 1,
      },
    });
    await rpc.call("threads.create", {
      projectId: null,
      profileId: "crasher",
      model: { model: "default" },
      mode: "auto",
      worktree: null,
      message: { text: "go", attachments: [] },
    });
    await expectHelperGone(pidFile);
  });

  it("starts the check commands", async () => {
    const pidFile = join(dir, "check.pid");
    const project = await rpc.call("projects.add", { path: dir });
    const workflow = await rpc.call("workflows.save", {
      workflow: {
        name: "Crash",
        projectId: project.id,
        enabled: true,
        triggers: [{ kind: "manual" }],
        steps: [
          WorkflowStepSchema.parse({
            id: "crash",
            title: "Crash",
            kind: "command",
            command: `"${process.execPath}" "${script}" "${pidFile}"`,
            retryDelaysMinutes: [],
          }),
        ],
      },
    });
    await rpc.call("workflows.start", { workflowId: workflow.id });
    await expectHelperGone(pidFile);
  });
});
