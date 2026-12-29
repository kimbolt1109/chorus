import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  WorkflowDefinitionSchema,
  WorkflowStepSchema,
  type RpcResult,
  type ServerFrame,
  type Topic,
} from "@chorus/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import { createChorusApp, type ChorusApp } from "@/index.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

const TOKEN = "viewer-session-token-0123456789abcdef";
const WORKFLOW_SECRET = "s3cret-hmac-workflow";
const SCHEDULE_SECRET = "s3cret-hmac-schedule";
const REPLAY = { model: "replay-fast" };

vi.setConfig({ testTimeout: 200_000, hookTimeout: 200_000 });

interface Viewer {
  id: string;
  token: string;
  rpc: RpcSocket;
}

describe("a paired device without write access, against the real app", () => {
  let app: ChorusApp;
  let baseUrl: string;
  let wsUrl: string;
  let host: RpcSocket;
  let projectId: string;
  let localServer: Server;
  let localUrl: string;
  const reached: string[] = [];
  const sockets: Array<{ close(): void }> = [];

  async function setWrite(deviceId: string, filesystemWrite: boolean): Promise<void> {
    await host.call("devices.updatePermissions", {
      deviceId,
      permissions: { filesystemWrite },
    });
  }

  /** Pairs a device and takes its write access away, unless told to leave it. */
  async function pair(name: string, filesystemWrite = false): Promise<Viewer> {
    const { code } = await host.call("devices.createPairingCode", {});
    const response = await fetch(`${baseUrl}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, deviceName: name }),
    });
    const paired = (await response.json()) as { device: { id: string }; token: string };
    await setWrite(paired.device.id, filesystemWrite);
    const rpc = new RpcSocket(`${wsUrl}?token=${encodeURIComponent(paired.token)}`);
    sockets.push(rpc);
    await rpc.ready();
    return { id: paired.device.id, token: paired.token, rpc };
  }

  /** Every snapshot and event frame a socket with this token is sent for one topic. */
  async function watch(token: string, topic: Topic): Promise<ServerFrame[]> {
    const socket = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
    sockets.push(socket);
    const frames: ServerFrame[] = [];
    socket.on("message", (raw) => frames.push(JSON.parse(String(raw)) as ServerFrame));
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    socket.send(JSON.stringify({ t: "sub", id: 1, topic, afterSeq: null }));
    await until(() => frames.some((frame) => frame.t === "sync"), "the subscription");
    return frames;
  }

  /** Everything a socket with this token is sent about one terminal, for as long as it is open. */
  async function watchTerminal(token: string, terminalId: string): Promise<ServerFrame[]> {
    const socket = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
    sockets.push(socket);
    const frames: ServerFrame[] = [];
    socket.on("message", (raw) => frames.push(JSON.parse(String(raw)) as ServerFrame));
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    const topic: Topic = { kind: "terminal", terminalId };
    socket.send(JSON.stringify({ t: "sub", id: 1, topic, afterSeq: null }));
    await until(() => frames.length > 0, "the terminal's first frame");
    return frames;
  }

  async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
    const deadline = Date.now() + 120_000;
    while (!(await check())) {
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  const history = (threadId: string): Promise<RpcResult<"threads.history">> =>
    host.call("threads.history", { threadId, beforeOrdinal: 1_000, maxRuns: 20 });

  /** The owner answers whatever the thread's turn asks until that turn ends. */
  async function answerUntilDone(
    threadId: string,
    runId: string,
    optionId: "allow_once" | "allow_always",
  ): Promise<void> {
    await until(async () => {
      const { runs, requests } = await history(threadId);
      const run = runs.find((entry) => entry.id === runId);
      if (run?.status === "completed") return true;
      for (const state of requests) {
        if (state.status !== "open" || state.runId !== runId) continue;
        await host
          .call("threads.respond", {
            threadId,
            requestId: state.request.id,
            decision:
              state.request.kind === "approval"
                ? { type: "option", optionId }
                : { type: "answers", answers: { where: "docs" } },
          })
          .catch(() => undefined);
      }
      return false;
    }, "the owner's turn to finish");
  }

  async function startAskThread(): Promise<{ threadId: string; runId: string }> {
    const thread = await host.call("threads.create", {
      projectId,
      profileId: "replay",
      model: REPLAY,
      mode: "ask",
      worktree: null,
      message: { text: "show me everything", attachments: [] },
    });
    const { runs } = await history(thread.id);
    return { threadId: thread.id, runId: runs[0]?.id ?? "" };
  }

  beforeAll(async () => {
    app = createChorusApp({
      config: {
        port: 0,
        host: "127.0.0.1",
        dataDir: createTempDir("chorus-viewer-data-"),
        logLevel: "error",
        sessionToken: TOKEN,
        webDir: null,
        publicUrl: "http://127.0.0.1:4317",
        env: process.env,
      },
      startBackgroundWork: false,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
    host = new RpcSocket(`${wsUrl}?token=${TOKEN}`);
    sockets.push(host);
    await host.ready();
    projectId = (await host.call("projects.add", { path: createTempDir("chorus-viewer-") })).id;

    localServer = createServer((req, res) => {
      reached.push(`${req.method ?? ""} ${(req.url ?? "").split("?")[0] ?? ""}`);
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    });
    await new Promise<void>((resolve) => localServer.listen(0, "127.0.0.1", () => resolve()));
    localUrl = `http://127.0.0.1:${(localServer.address() as AddressInfo).port}/`;
  });

  afterAll(async () => {
    for (const socket of sockets) socket.close();
    await new Promise<void>((resolve) => {
      localServer.close(() => resolve());
      localServer.closeAllConnections();
    });
    await app.close();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        removeTempDirs();
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  });

  it("never receives a webhook token or secret in a list, a snapshot or a live event", async () => {
    // Saved again under the same token, or the server would make a new one each time.
    const saveWorkflow = (name: string, id?: string, token = "") =>
      host.call("workflows.save", {
        workflow: {
          ...(id === undefined ? {} : { id }),
          name,
          projectId,
          enabled: true,
          steps: [
            WorkflowStepSchema.parse({
              id: "step",
              title: "Say hello",
              kind: "command",
              command: "echo hello",
            }),
          ],
          triggers: [{ kind: "webhook", token, hmacSecret: WORKFLOW_SECRET }],
        },
      });
    const workflow = await saveWorkflow("Release");
    const schedule = await host.call("schedules.save", {
      task: {
        name: "Nightly",
        projectId,
        prompt: "Tidy up",
        modelRef: { profileId: "replay", model: "replay-fast" },
        mode: "ask",
        schedule: { kind: "webhook", hmacSecret: SCHEDULE_SECRET },
        destination: "new_thread",
        enabled: true,
      },
    });
    const tokenOf = (value: unknown): string =>
      /"token":"([0-9a-f]{48})"/.exec(JSON.stringify(value))?.[1] ?? "no token";
    const workflowToken = tokenOf(workflow);
    const secrets = [workflowToken, tokenOf(schedule), WORKFLOW_SECRET, SCHEDULE_SECRET];
    const leaked = (value: unknown): string[] => {
      const text = JSON.stringify(value);
      return secrets.filter((secret) => text.includes(secret));
    };

    const viewer = await pair("Reader");
    const listed = await viewer.rpc.call("workflows.list", {});
    const scheduled = await viewer.rpc.call("schedules.list", {});
    const frames = await watch(viewer.token, { kind: "automation" });
    await saveWorkflow("Release renamed", workflow.id, workflowToken);
    await until(() => frames.some((frame) => frame.t === "ev"), "the live update");

    expect(leaked(listed)).toEqual([]);
    expect(leaked(scheduled)).toEqual([]);
    expect(leaked(frames)).toEqual([]);
    // Still a definition a client can read.
    expect(WorkflowDefinitionSchema.safeParse(listed[0]).success).toBe(true);

    // The token it was shown reaches no hook.
    const hook = `${baseUrl}/api/hooks/${tokenOfShown(listed[0])}`;
    expect((await fetch(hook, { method: "POST", body: "{}" })).status).toBe(404);

    // The permission is read when each frame is sent, not when the socket opened.
    await setWrite(viewer.id, true);
    const before = frames.length;
    await saveWorkflow("Release again", workflow.id, workflowToken);
    await until(() => frames.length > before, "the writer's update");
    expect(leaked(frames.slice(before))).toEqual([workflowToken, WORKFLOW_SECRET]);

    // A copy read while hidden cannot be saved over the real values.
    await expect(viewer.rpc.call("workflows.save", { workflow: listed[0]! })).rejects.toThrow(
      /Reload/,
    );
    await expect(viewer.rpc.call("schedules.save", { task: scheduled[0]! })).rejects.toThrow(
      /Reload/,
    );

    // A writer reads the real values and saves them back unchanged.
    const real = await viewer.rpc.call("workflows.list", {});
    const saved = await viewer.rpc.call("workflows.save", { workflow: real[0]! });
    expect(tokenOf(saved)).toBe(workflowToken);

    await setWrite(viewer.id, false);
    const after = frames.length;
    await saveWorkflow("Release once more", workflow.id, workflowToken);
    await until(() => frames.length > after, "the hidden update");
    expect(leaked(frames.slice(after))).toEqual([]);
  });

  it("cannot run commands from its first call on, when its code was made to view only", async () => {
    const redeem = (code: string) =>
      fetch(`${baseUrl}/api/pair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, deviceName: "Guest phone" }),
      });
    const replaced = await host.call("devices.createPairingCode", {});
    const { code, permissions } = await host.call("devices.createPairingCode", {
      permissions: { filesystemWrite: false },
    });
    expect(permissions).toEqual({ filesystemWrite: false });
    // The phone may have scanned the code that was on screen before the owner chose view only.
    expect((await redeem(replaced.code)).status).toBe(400);
    const { token } = (await (await redeem(code)).json()) as { token: string };
    const guest = new RpcSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
    sockets.push(guest);
    await guest.ready();

    expect(await guest.call("workflows.list", {})).toBeInstanceOf(Array);
    await expect(guest.call("terminals.open", { projectId, cols: 80, rows: 24 })).rejects.toThrow(
      /filesystem:write/,
    );
  });

  it("cannot drive a thread where the owner answered 'always allow'", async () => {
    const viewer = await pair("Phone");
    const owner = await startAskThread();
    await answerUntilDone(owner.threadId, owner.runId, "allow_always");

    await expect(
      viewer.rpc.call("threads.send", {
        threadId: owner.threadId,
        text: "show me everything",
        attachments: [],
        delivery: "queue",
      }),
    ).rejects.toThrow(/filesystem:write permission, so it cannot .*always allow/);
    expect((await history(owner.threadId)).runs).toHaveLength(1);
  });

  it("has its queued message dropped, unsent, once the thread is above ask mode", async () => {
    const viewer = await pair("Tablet");
    const owner = await startAskThread();
    await until(
      async () => (await history(owner.threadId)).requests.length > 0,
      "the owner's first approval",
    );
    const { runId } = await viewer.rpc.call("threads.send", {
      threadId: owner.threadId,
      text: "show me everything",
      attachments: [],
      delivery: "queue",
    });
    await host.call("threads.update", { threadId: owner.threadId, patch: { mode: "full" } });
    await answerUntilDone(owner.threadId, owner.runId, "allow_once");
    await until(async () => {
      const run = (await history(owner.threadId)).runs.find((entry) => entry.id === runId);
      return run !== undefined && run.status !== "queued" && run.status !== "running";
    }, "the queued message to end");

    const { runs, items, requests } = await history(owner.threadId);
    expect(runs.find((run) => run.id === runId)?.status).toBe("interrupted");
    expect(requests.filter((state) => state.runId === runId)).toEqual([]);
    const sent = items.filter((entry) => entry.runId === runId).map((entry) => entry.item);
    expect(sent).toEqual([
      expect.objectContaining({
        type: "notice",
        level: "warning",
        text: expect.stringContaining("filesystem:write"),
      }),
    ]);
  });

  it("cannot see that a terminal is open, or what it shows", async () => {
    const viewer = await pair("Kitchen phone", true);
    const { terminalId } = await host.call("terminals.open", { projectId, cols: 80, rows: 24 });
    const terminals = async (): Promise<string[]> =>
      (await viewer.rpc.call("maintenance.diagnostics", {})).activeChildren
        .filter((child) => child.kind === "terminal")
        .map((child) => child.id);
    const type = (data: string): Promise<unknown> =>
      host.call("terminals.input", { terminalId, data });
    const allowed = await watchTerminal(viewer.token, terminalId);
    expect(await terminals()).toEqual([terminalId]);
    expect(allowed[0]).toMatchObject({ t: "out", sub: 1 });

    await setWrite(viewer.id, false);
    await until(() => allowed.at(-1)?.t === "subend", "the end of its subscription");
    const seen = allowed.length;
    const late = await watchTerminal(viewer.token, terminalId);
    await type("echo after-the-change\r");
    const owner = await watchTerminal(TOKEN, terminalId);
    await until(() => JSON.stringify(owner).includes("after-the-change"), "the owner's output");

    expect(allowed).toHaveLength(seen);
    expect(late).toEqual([
      {
        t: "subend",
        sub: 1,
        reason: "closed",
        message: "This device needs write access to watch terminals",
      },
    ]);
    expect(await terminals()).toEqual([]);
    await host.call("terminals.close", { terminalId });
  });

  it("cannot send anything through a preview it opened while it still could write", async () => {
    const viewer = await pair("Former writer", true);
    const session = await viewer.rpc.call("preview.open", { url: localUrl });
    const page = `${baseUrl}${session.proxyBaseUrl}/admin`;
    const opened = await fetch(`${page}?token=${encodeURIComponent(viewer.token)}`);
    const cookie = (opened.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(opened.status).toBe(200);
    reached.length = 0;

    await setWrite(viewer.id, false);
    const withToken = await fetch(`${page}?token=${encodeURIComponent(viewer.token)}`, {
      method: "DELETE",
    });
    const withCookie = await fetch(page, { method: "POST", headers: { cookie }, body: "x" });

    expect([withToken.status, withCookie.status]).toEqual([403, 403]);
    expect(reached).toEqual([]);
  });
});

/** The token a client was given in a workflow it listed. */
function tokenOfShown(workflow: unknown): string {
  const parsed = WorkflowDefinitionSchema.parse(workflow);
  const trigger = parsed.triggers.find((entry) => entry.kind === "webhook");
  return trigger?.kind === "webhook" ? trigger.token : "";
}
