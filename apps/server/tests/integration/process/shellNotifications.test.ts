import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import type { WorkflowStep } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdapterFactory } from "@/domain/providers/providerPorts.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { attachShellStdio, type ShellOutbound } from "@/infrastructure/process/shellStdio.js";
import { createChorusApp, type ChorusApp } from "@/index.js";

import { createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

vi.setConfig({ testTimeout: 30_000 });

const SESSION_TOKEN = "shell-notifications-token-0000000000";
const SILENT = (): void => undefined;
const WAIT = { timeout: 15_000, interval: 25 };

/** A turn that runs one command, which asks for approval in "ask" mode, and then finishes. */
const SCENARIOS: ReplayScenario[] = [
  {
    id: "build",
    title: "Run the build",
    match: "run the build",
    steps: [
      { type: "text", text: "Running the build." },
      { type: "command", command: "pnpm run build", output: "built\n", exitCode: 0 },
    ],
  },
];

interface Rig {
  app: ChorusApp;
  rpc: RpcSocket;
  projectId: string;
  /** Every line the server wrote to the shell, in order. */
  lines: ShellOutbound[];
  /** Plays the shell: tells the server whether its window has focus. */
  setFocus(focused: boolean): Promise<void>;
  notifies(): Array<Extract<ShellOutbound, { type: "chorus.notify" }>>;
  busyCounts(): number[];
  newThread(title: string, mode: "ask" | "full"): Promise<string>;
  send(threadId: string, text: string): Promise<void>;
  openApproval(threadId: string): Promise<string>;
  approve(threadId: string, requestId: string): Promise<void>;
}

const rigs: Array<{ app: ChorusApp; rpc: RpcSocket }> = [];

async function startRig(): Promise<Rig> {
  const tempRoot = createTempDir("uriel shell notifications ");
  const dataDir = join(tempRoot, "data");
  const projectDir = join(tempRoot, "project");
  mkdirSync(projectDir, { recursive: true });
  const adapterDeps: AdapterDeps = {
    env: {},
    dataDir,
    clock: () => new Date().toISOString(),
    newId: () => randomBytes(8).toString("hex"),
    spawn: () => {
      throw new Error("the shell notification test never spawns a CLI");
    },
    logger: { debug: SILENT, info: SILENT, warn: SILENT, error: SILENT },
  };
  const adapterFactory: AdapterFactory = (profile) => ({
    ...createReplayAdapter({ ...profile, kind: "replay" }, adapterDeps, {
      stepDelayMs: 0,
      scenarios: SCENARIOS,
    }),
    profile,
  });
  const app = createChorusApp({
    config: {
      port: 0,
      host: "127.0.0.1",
      dataDir,
      logLevel: "error",
      sessionToken: SESSION_TOKEN,
      webDir: null,
      publicUrl: "http://127.0.0.1",
      env: hermeticEnv(),
    },
    adapterFactory,
    homeDir: join(tempRoot, "home"),
    startBackgroundWork: false,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const { port } = app.server.address() as AddressInfo;
  const rpc = new RpcSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(SESSION_TOKEN)}`);
  await rpc.ready();
  rigs.push({ app, rpc });

  // The shell's end of the pipes: the server writes lines to `output` and reads them from `input`.
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: ShellOutbound[] = [];
  let pending = "";
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    pending += chunk;
    const parts = pending.split("\n");
    pending = parts.pop() ?? "";
    for (const part of parts) lines.push(JSON.parse(part) as ShellOutbound);
  });
  let focused = false;
  const shell = attachShellStdio({
    input,
    output,
    onShutdown: SILENT,
    onWindowFocus: (value) => {
      focused = value;
    },
  });
  app.attachShell({ shell, isWindowFocused: () => focused });

  const project = await rpc.call("projects.add", { path: projectDir, name: "Shell test" });
  return {
    app,
    rpc,
    projectId: project.id,
    lines,
    async setFocus(value) {
      input.write(`{"type":"chorus.window","focused":${value}}\n`);
      await vi.waitFor(() => expect(focused).toBe(value), WAIT);
    },
    notifies: () =>
      lines.filter(
        (line): line is Extract<ShellOutbound, { type: "chorus.notify" }> =>
          line.type === "chorus.notify",
      ),
    busyCounts: () => lines.flatMap((line) => (line.type === "chorus.busy" ? [line.working] : [])),
    async newThread(title, mode) {
      const thread = await rpc.call("threads.create", {
        projectId: project.id,
        profileId: "replay",
        model: { model: "replay-fast" },
        mode,
        title,
        worktree: null,
      });
      return thread.id;
    },
    async send(threadId, text) {
      await rpc.call("threads.send", { threadId, text, attachments: [], delivery: "queue" });
    },
    async openApproval(threadId) {
      let requestId = "";
      await vi.waitFor(async () => {
        const history = await rpc.call("threads.history", {
          threadId,
          beforeOrdinal: 1000,
          maxRuns: 10,
        });
        const open = history.requests.find(
          (entry) => entry.status === "open" && entry.request.kind === "approval",
        );
        expect(open).toBeDefined();
        requestId = open?.request.id ?? "";
      }, WAIT);
      return requestId;
    },
    async approve(threadId, requestId) {
      await rpc.call("threads.respond", {
        threadId,
        requestId,
        decision: { type: "option", optionId: "allow_once" },
      });
    },
  };
}

afterEach(async () => {
  for (const { app, rpc } of rigs.splice(0)) {
    rpc.close();
    await app.close();
  }
  removeTempDirs();
});

describe("the desktop shell link through createChorusApp", () => {
  it("tells the shell once when a thread waits for approval, counts it as working, and says when it finishes", async () => {
    const rig = await startRig();
    await vi.waitFor(() => expect(rig.busyCounts()).toEqual([0]), WAIT);

    const threadId = await rig.newThread("Ship the build", "ask");
    await rig.send(threadId, "run the build");
    const requestId = await rig.openApproval(threadId);

    await vi.waitFor(() => expect(rig.notifies()).toHaveLength(1), WAIT);
    expect(rig.notifies()[0]).toEqual({
      type: "chorus.notify",
      id: expect.stringMatching(/^thread-waiting:/),
      title: "Uriel — Approval needed",
      body: "Ship the build",
      route: `/t/${threadId}`,
    });

    await rig.approve(threadId, requestId);
    await vi.waitFor(() => expect(rig.busyCounts()).toEqual([0, 1, 0]), WAIT);
    await vi.waitFor(() => expect(rig.notifies()).toHaveLength(2), WAIT);
    expect(rig.notifies()[1]).toEqual({
      type: "chorus.notify",
      id: expect.stringMatching(/^thread-idle:/),
      title: "Uriel — Thread finished",
      body: "Ship the build",
      route: `/t/${threadId}`,
    });
  });

  it("changes the busy count when a thread starts and when it finishes, and says it finished", async () => {
    const rig = await startRig();
    await vi.waitFor(() => expect(rig.busyCounts()).toEqual([0]), WAIT);

    const threadId = await rig.newThread("Say hello", "full");
    await rig.send(threadId, "say hello");

    await vi.waitFor(() => expect(rig.busyCounts()).toEqual([0, 1, 0]), WAIT);
    await vi.waitFor(() => expect(rig.notifies()).toHaveLength(1), WAIT);
    expect(rig.notifies()[0]).toMatchObject({
      title: "Uriel — Thread finished",
      body: "Say hello",
      route: `/t/${threadId}`,
    });
  });

  it("tells the shell about a workflow that needs an answer and one whose command fails", async () => {
    const rig = await startRig();
    const workflow = async (name: string, step: WorkflowStep): Promise<void> => {
      const saved = await rig.rpc.call("workflows.save", {
        workflow: {
          name,
          description: "",
          projectId: rig.projectId,
          enabled: true,
          steps: [step],
          triggers: [{ kind: "manual" }],
          concurrencyCap: 1,
          tags: [],
        },
      });
      await rig.rpc.call("workflows.start", { workflowId: saved.id });
    };

    await workflow("Release", {
      id: "ship",
      title: "Ship it?",
      kind: "approval",
      prompt: "Ship the build?",
      questionKind: "approval",
      choices: ["Approve", "Reject"],
      requireReason: false,
    });
    await vi.waitFor(() => expect(rig.notifies()).toHaveLength(1), WAIT);
    await workflow("Nightly", {
      id: "check",
      title: "Run the checks",
      kind: "command",
      command: "exit 1",
      timeoutMs: 20_000,
      retryDelaysMinutes: [],
    });
    await vi.waitFor(() => expect(rig.notifies()).toHaveLength(2), WAIT);

    expect(rig.notifies()).toEqual([
      {
        type: "chorus.notify",
        id: expect.stringMatching(/^workflow-question:/),
        title: "Uriel — Approval needed",
        body: "Release: Ship it?",
        route: "/workflows",
      },
      {
        type: "chorus.notify",
        id: expect.stringMatching(/^workflow-failed:/),
        title: "Uriel — Workflow failed",
        body: "Nightly: Run the checks",
        route: "/workflows/workflows",
      },
    ]);
  });

  it("stays quiet while the window has focus, then speaks for the next event once it has not", async () => {
    const rig = await startRig();
    await vi.waitFor(() => expect(rig.busyCounts()).toEqual([0]), WAIT);
    await rig.setFocus(true);

    const seen = await rig.newThread("Seen on screen", "ask");
    await rig.send(seen, "run the build");
    const seenRequest = await rig.openApproval(seen);
    await vi.waitFor(() => expect(rig.busyCounts()).toEqual([0, 1]), WAIT);
    expect(rig.notifies()).toEqual([]);

    await rig.setFocus(false);
    const missed = await rig.newThread("Waiting in the tray", "ask");
    await rig.send(missed, "run the build");
    const missedRequest = await rig.openApproval(missed);
    await vi.waitFor(() => expect(rig.notifies()).toHaveLength(1), WAIT);
    expect(rig.notifies()[0]).toMatchObject({ body: "Waiting in the tray", route: `/t/${missed}` });

    await rig.approve(seen, seenRequest);
    await vi.waitFor(() => expect(rig.busyCounts()).toEqual([0, 1, 2, 1]), WAIT);
    await vi.waitFor(() => expect(rig.notifies()).toHaveLength(2), WAIT);
    expect(rig.notifies()[1]).toMatchObject({
      title: "Uriel — Thread finished",
      body: "Seen on screen",
      route: `/t/${seen}`,
    });

    await rig.approve(missed, missedRequest);
    await vi.waitFor(() => expect(rig.busyCounts().at(-1)).toBe(0), WAIT);
    await vi.waitFor(() => expect(rig.notifies()).toHaveLength(3), WAIT);
    expect(rig.notifies()[2]).toMatchObject({
      title: "Uriel — Thread finished",
      route: `/t/${missed}`,
    });
  });

  it("stays quiet when the owner has turned notifications off", async () => {
    const rig = await startRig();
    await rig.rpc.call("preferences.update", { patch: { notifications: false } });

    const threadId = await rig.newThread("Muted", "ask");
    await rig.send(threadId, "run the build");
    const requestId = await rig.openApproval(threadId);
    await vi.waitFor(() => expect(rig.busyCounts()).toEqual([0, 1]), WAIT);
    expect(rig.notifies()).toEqual([]);

    await rig.approve(threadId, requestId);
    await vi.waitFor(() => expect(rig.busyCounts()).toEqual([0, 1, 0]), WAIT);
    expect(rig.notifies()).toEqual([]);
  });
});
