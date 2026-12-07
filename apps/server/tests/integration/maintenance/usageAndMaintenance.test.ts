import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

import type { RpcMethod, RpcParams, RpcResult, ServerFrame } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import type { AdapterFactory } from "@/domain/providers/providerPorts.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { createChorusApp, type ChorusApp } from "@/index.js";

import { createRepo, createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

/** Both turns play this scenario: 1200 input / 300 output / 600 cached-input tokens each. */
const USAGE_REPLY: ReplayScenario = {
  id: "usage-reply",
  title: "Reply and report token usage",
  match: "report the tokens",
  steps: [
    { type: "text", text: "Reported the turn usage." },
    { type: "tokens", inputTokens: 1200, outputTokens: 300, cachedInputTokens: 600 },
  ],
};

const INPUT_TOKENS_PER_TURN = 1200;
const OUTPUT_TOKENS_PER_TURN = 300;
const CACHED_INPUT_TOKENS_PER_TURN = 600;

const SILENT = (): void => undefined;

/** A killed shell on Windows releases its working directory a moment later. */
function settleFileHandles(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 300));
}

interface TestApp {
  call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>>;
  close(): Promise<void>;
}

/** A minimal WebSocket client speaking the same JSON frames as the real app. */
class RpcSocket {
  private readonly socket: WebSocket;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly opened: Promise<void>;
  private nextId = 0;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.socket.once("open", () => resolve());
      this.socket.once("error", (error) => reject(error));
    });
    this.socket.on("message", (raw) => this.handle(raw.toString()));
  }

  ready(): Promise<void> {
    return this.opened;
  }

  call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as RpcResult<M>),
        reject,
      });
      this.socket.send(JSON.stringify({ t: "req", id, method, params }));
    });
  }

  close(): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.close();
  }

  private handle(raw: string): void {
    const frame: ServerFrame = JSON.parse(raw) as ServerFrame;
    if (frame.t !== "res" && frame.t !== "err") return;
    const waiter = this.pending.get(frame.id);
    if (waiter === undefined) return;
    this.pending.delete(frame.id);
    if (frame.t === "err") waiter.reject(new Error(`${frame.error.code}: ${frame.error.message}`));
    else waiter.resolve(frame.result);
  }
}

async function bootApp(
  scenarios: ReplayScenario[],
  logLevel: "error" | "debug" = "error",
): Promise<TestApp> {
  const dataDir = createTempDir("chorus usage data ");
  const adapterDeps: AdapterDeps = {
    env: {},
    dataDir,
    clock: () => new Date().toISOString(),
    newId: () => randomBytes(8).toString("hex"),
    spawn: () => {
      throw new Error("the usage integration test never spawns a CLI");
    },
    logger: { debug: SILENT, info: SILENT, warn: SILENT, error: SILENT },
  };
  const adapterFactory: AdapterFactory = (profile) =>
    createReplayAdapter({ ...profile, kind: "replay" }, adapterDeps, {
      stepDelayMs: 0,
      scenarios,
    });
  const sessionToken = randomBytes(24).toString("base64url");
  const app: ChorusApp = createChorusApp({
    config: {
      port: 0,
      host: "127.0.0.1",
      dataDir,
      logLevel,
      sessionToken,
      webDir: null,
      publicUrl: "http://127.0.0.1",
      env: hermeticEnv(),
    },
    adapterFactory,
    startBackgroundWork: false,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const { port } = app.server.address() as AddressInfo;
  const socket = new RpcSocket(
    `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(sessionToken)}`,
  );
  await socket.ready();
  return {
    call: (method, params) => socket.call(method, params),
    async close() {
      socket.close();
      await app.close();
    },
  };
}

async function waitFor<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  describe: (value: T) => string,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${describe(value)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("usage history and maintenance (integration)", () => {
  const apps: TestApp[] = [];

  function makeApp(...args: Parameters<typeof bootApp>): Promise<TestApp> {
    return bootApp(...args).then((app) => {
      apps.push(app);
      return app;
    });
  }

  afterEach(async () => {
    for (const app of apps.splice(0)) await app.close();
    await settleFileHandles();
    removeTempDirs();
  });

  it("records token usage for two replay turns and reports it through usage.history", async () => {
    const app = await makeApp([USAGE_REPLY]);
    const repo = createRepo();
    const project = await app.call("projects.add", { path: repo.dir });

    const readHistory = () => app.call("usage.history", { range: "24h" });

    const thread = await app.call("threads.create", {
      projectId: project.id,
      profileId: "claude",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Usage",
      worktree: null,
      message: { text: "report the tokens", attachments: [] },
    });
    await waitFor(
      readHistory,
      (history) => history.totalTurns === 1,
      (history) => `1 recorded turn, saw ${history.totalTurns}`,
    );

    await app.call("threads.send", {
      threadId: thread.id,
      text: "report the tokens",
      attachments: [],
      delivery: "queue",
    });
    const history = await waitFor(
      readHistory,
      (value) => value.totalTurns === 2,
      (value) => `2 recorded turns, saw ${value.totalTurns}`,
    );

    expect(history.range).toBe("24h");
    expect(history.totalInputTokens).toBe(2 * INPUT_TOKENS_PER_TURN);
    expect(history.totalOutputTokens).toBe(2 * OUTPUT_TOKENS_PER_TURN);
    expect(history.totalCachedInputTokens).toBe(2 * CACHED_INPUT_TOKENS_PER_TURN);
    expect(history.cacheHitRate).toBeCloseTo(
      CACHED_INPUT_TOKENS_PER_TURN / INPUT_TOKENS_PER_TURN,
      10,
    );
    expect(history.byModel).toHaveLength(1);
    expect(history.byModel[0]).toMatchObject({
      profileId: "claude",
      providerKind: "claude",
      model: "replay-fast",
      turns: 2,
      inputTokens: 2 * INPUT_TOKENS_PER_TURN,
      outputTokens: 2 * OUTPUT_TOKENS_PER_TURN,
      cachedInputTokens: 2 * CACHED_INPUT_TOKENS_PER_TURN,
    });
    expect(history.byDay).toHaveLength(1);
    expect(history.byDay[0]?.turns).toBe(2);
    expect(history.byDay[0]?.inputTokens).toBe(2 * INPUT_TOKENS_PER_TURN);
    // "replay-fast" is not in the default table, so it is unpriced until the user prices it.
    expect(history.estimatedCostUsd).toBe(0);

    await app.call("preferences.update", {
      patch: {
        customPrices: {
          "replay-fast": { inputPerMillion: 10, outputPerMillion: 20, cachedInputPerMillion: 1 },
        },
      },
    });
    const priced = await app.call("usage.history", { range: "24h" });
    const perTurnUsd = (600 * 10 + 600 * 1 + 300 * 20) / 1_000_000;

    expect(priced.estimatedCostUsd).toBeCloseTo(2 * perTurnUsd, 10);
    expect(priced.byModel[0]?.estimatedCostUsd).toBeCloseTo(2 * perTurnUsd, 10);
    expect(priced.byDay[0]?.estimatedCostUsd).toBeCloseTo(2 * perTurnUsd, 10);
  });

  it("reports diagnostics, reclaims space, and stops an active child process", async () => {
    const app = await makeApp([USAGE_REPLY], "debug");
    const repo = createRepo();
    const project = await app.call("projects.add", { path: repo.dir });
    await app.call("threads.create", {
      projectId: project.id,
      profileId: "claude",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Maintenance",
      worktree: null,
      message: { text: "report the tokens", attachments: [] },
    });
    await waitFor(
      () => app.call("usage.history", { range: "24h" }),
      (history) => history.totalTurns === 1,
      (history) => `1 recorded turn, saw ${history.totalTurns}`,
    );

    const diagnostics = await app.call("maintenance.diagnostics", {});
    expect(diagnostics.dbSizeBytes).toBeGreaterThan(0);
    expect(diagnostics.eventCount).toBeGreaterThan(0);
    expect(diagnostics.memoryRssBytes).toBeGreaterThan(0);
    expect(Array.isArray(diagnostics.recentLogs)).toBe(true);

    const dryRun = await app.call("maintenance.reclaim", {
      dryRun: true,
      pruneEventsOlderThanDays: 30,
    });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.prunedEvents).toBe(0);
    expect(dryRun.prunedUsageRecords).toBe(0);
    expect(dryRun.beforeBytes).toBe(diagnostics.dbSizeBytes);

    const reclaimed = await app.call("maintenance.reclaim", {
      dryRun: false,
      pruneEventsOlderThanDays: 30,
    });
    expect(reclaimed.dryRun).toBe(false);
    expect(reclaimed.afterBytes).toBeGreaterThan(0);
    expect(reclaimed.reclaimedBytes).toBe(
      Math.max(0, reclaimed.beforeBytes - reclaimed.afterBytes),
    );

    const { terminalId } = await app.call("terminals.open", {
      projectId: project.id,
      cols: 80,
      rows: 24,
    });
    // Let the shell finish starting, so killing it later tears down a live ConPTY.
    await settleFileHandles();
    const withTerminal = await waitFor(
      () => app.call("maintenance.diagnostics", {}),
      (value) => value.activeChildren.some((child) => child.id === terminalId),
      (value) => `terminal ${terminalId} in activeChildren (${value.activeChildren.length})`,
    );
    const terminal = withTerminal.activeChildren.find((child) => child.id === terminalId);
    expect(terminal).toMatchObject({ kind: "terminal", profileId: null });
    expect(terminal?.label).toBeTruthy();
    // The logger tee parsed an already-redacted JSON line into the maintenance log buffer.
    expect(withTerminal.recentLogs.map((entry) => entry.msg)).toContain("terminal opened");
    const threads = withTerminal.activeChildren.filter((child) => child.kind === "thread");
    expect(threads).toEqual([
      {
        kind: "thread",
        id: expect.any(String) as string,
        label: "Maintenance",
        profileId: "claude",
      },
    ]);

    await app.call("maintenance.stopChild", { kind: "terminal", id: terminalId });
    const withoutTerminal = await waitFor(
      () => app.call("maintenance.diagnostics", {}),
      (value) => !value.activeChildren.some((child) => child.id === terminalId),
      () => `terminal ${terminalId} to disappear from activeChildren`,
    );
    expect(withoutTerminal.activeChildren.map((child) => child.kind)).toEqual(["thread"]);
  });
});
