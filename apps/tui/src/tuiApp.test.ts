import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  OpenAiChatResponse,
  OrchestrationTopologySnapshot,
  ShellSnapshot,
  ThreadSnapshot,
  UsageHistory,
} from "@chorus/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { TopicSubscriptionHandlers, UrielClient } from "@/client/urielClient.js";
import type { TuiConfig } from "@/config.js";
import { stripAnsi } from "@/ui/ansi.js";

import { attachTui, createTuiApp } from "./tuiApp.js";

function makeConfig(): TuiConfig {
  return {
    serverUrl: "http://127.0.0.1:4317",
    sessionToken: "tok",
    noColor: true,
    env: { PATH: "/usr/bin" },
    explicitUrl: true,
    autoStart: false,
    serverEntry: null,
  };
}

function makeFakeClient(options: { topology?: () => unknown } = {}) {
  const requests: Array<{ method: string; params: unknown }> = [];
  const subs: Array<{ kind: string; handlers: TopicSubscriptionHandlers }> = [];

  const shell: ShellSnapshot = {
    projects: [],
    threads: [
      {
        id: "t-1",
        projectId: "p-1",
        title: "Fix lockfile",
        profileId: "claude",
        model: { model: "sonnet" },
        mode: "ask",
        status: "waiting",
        worktree: null,
        nativeSessionId: null,
        parent: null,
        team: null,
        archived: false,
        pinned: false,
        scratch: false,
        scratchDir: null,
        lifecycle: "active",
        snoozedUntil: null,
        autoSettle: "default",
        sortOrder: 0,
        linkedPr: null,
        queuedCount: 0,
        tokens: null,
        lastError: null,
        lastRunId: null,
        createdAt: "2026-12-09T00:00:00.000Z",
        updatedAt: "2026-12-09T00:00:00.000Z",
      },
      {
        id: "t-2",
        projectId: "p-1",
        title: "Add docs",
        profileId: "codex",
        model: { model: "gpt-6.2-sol" },
        mode: "auto",
        status: "running",
        worktree: null,
        nativeSessionId: null,
        parent: null,
        team: null,
        archived: false,
        pinned: false,
        scratch: false,
        scratchDir: null,
        lifecycle: "active",
        snoozedUntil: null,
        autoSettle: "default",
        sortOrder: 0,
        linkedPr: null,
        queuedCount: 0,
        tokens: null,
        lastError: null,
        lastRunId: null,
        createdAt: "2026-12-09T00:00:00.000Z",
        updatedAt: "2026-12-09T00:00:00.000Z",
      },
    ],
    teamRuns: [],
    providers: [],
  };

  const threadSnap: ThreadSnapshot = {
    thread: shell.threads[0]!,
    runs: [],
    items: [],
    hasOlder: false,
    requests: [
      {
        threadId: "t-1",
        runId: "run-1",
        status: "open",
        decision: null,
        resolvedAt: null,
        request: {
          kind: "approval",
          id: "req-1",
          subject: "command",
          title: "Run pnpm test",
          detail: "pnpm --filter @chorus/tui run test",
          options: [
            { id: "allow_once", label: "Allow", kind: "allow_once" },
            { id: "reject_once", label: "Deny", kind: "reject_once" },
          ],
          openedAt: "2026-12-09T00:00:00.000Z",
        },
      },
    ],
  };

  const usageHistory: UsageHistory = {
    range: "7d",
    totalTurns: 3,
    totalInputTokens: 2000,
    totalOutputTokens: 1000,
    totalCachedInputTokens: 500,
    cacheHitRate: 0.25,
    estimatedCostUsd: 0.42,
    byModel: [],
    byDay: [],
  };

  const fuguResponse: OpenAiChatResponse = {
    id: "chatcmpl-9",
    object: "chat.completion",
    created: 1700000000,
    model: "uriel/fugu",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: "Ship the TUI state machine." },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 15, completion_tokens: 25, total_tokens: 40 },
    uriel_meta: {
      councilId: "c-9",
      format: "fugu",
      agreement: "unanimous",
      confidence: "high",
      voicesParticipated: 3,
      verificationPassed: true,
    },
  };

  const client: UrielClient = {
    state: "open",
    onStateChange: () => () => {},
    connect: vi.fn(async () => {}),
    close: vi.fn(),
    request: vi.fn(async (method: string, params: unknown) => {
      requests.push({ method, params });
      if (method === "usage.history") return usageHistory;
      if (method === "orchestration.topology" && options.topology !== undefined) {
        return options.topology();
      }
      return { ok: true };
    }) as UrielClient["request"],
    subscribe: vi.fn((topic, handlers) => {
      subs.push({ kind: topic.kind, handlers });
      if (topic.kind === "shell") {
        handlers.onSnapshot(shell, 1);
      } else if (topic.kind === "thread" && topic.threadId === "t-1") {
        handlers.onSnapshot(threadSnap, 1);
      }
      return () => {};
    }),
    health: vi.fn(async () => ({ ok: true, protocol: 1 })),
    listOpenAiModels: vi.fn(async () => []),
    runFuguCompletion: vi.fn(async () => fuguResponse),
    uploadAttachment: vi.fn(async () => {
      throw new Error("not used in this test");
    }),
  };

  return { client, requests, subs };
}

describe("createTuiApp keyboard state machine", () => {
  it("handles 1-6 tab switching, j/k and Up/Down navigation, ?, r, and q/Ctrl+C", async () => {
    const { client, requests } = makeFakeClient();
    const app = createTuiApp({ config: makeConfig(), client, renderWidth: 96 });
    await app.start();

    expect(app.getState().activeTab).toBe("today");
    await app.handleKey("2");
    expect(app.getState().activeTab).toBe("threads");

    await app.handleKey("j");
    expect(app.getState().selectedIndex).toBe(1);
    await app.handleKey({ name: "up" });
    expect(app.getState().selectedIndex).toBe(0);
    await app.handleKey({ name: "down" });
    expect(app.getState().selectedIndex).toBe(1);
    await app.handleKey("k");
    expect(app.getState().selectedIndex).toBe(0);

    await app.handleKey("?");
    expect(app.getState().helpOpen).toBe(true);
    expect(stripAnsi(app.render())).toContain("Uriel Keyboard Help (?)");
    await app.handleKey("?");
    expect(app.getState().helpOpen).toBe(false);

    await app.handleKey("6");
    expect(app.getState().activeTab).toBe("usage");
    expect(stripAnsi(app.render())).toContain("$0.42");

    requests.length = 0;
    await app.handleKey("r");
    expect(requests.some((r) => r.method === "usage.history")).toBe(true);

    const quitRes = await app.handleKey("q");
    expect(quitRes.quit).toBe(true);

    const ctrlCRes = await app.handleKey("\x03");
    expect(ctrlCRes.quit).toBe(true);
    app.stop();
  });

  it("does not allow with one key what leaves the project or the sandbox", async () => {
    const { client, requests, subs } = makeFakeClient();
    const app = createTuiApp({ config: makeConfig(), client, renderWidth: 96 });
    await app.start();
    const opened = app.getState().threadsById["t-1"];
    const asked = opened?.requests[0];
    if (opened === undefined || asked === undefined) throw new Error("Expected an open request");
    const request = { ...asked.request, leavesSandbox: true };
    subs
      .find(({ kind }) => kind === "thread")
      ?.handlers.onSnapshot?.({ ...opened, requests: [{ ...asked, request }] }, 1);

    await app.handleKey("a");
    expect(requests.filter(({ method }) => method === "threads.respond")).toEqual([]);
    expect(app.getState().statusMessage).toContain("Open the conversation to allow it");
    app.stop();
  });

  it("handles a/d approval decisions and c quick council/fugu prompt", async () => {
    const { client, requests } = makeFakeClient();
    const app = createTuiApp({ config: makeConfig(), client, renderWidth: 96 });
    await app.start();

    await app.handleKey("a");
    expect(requests).toContainEqual({
      method: "threads.respond",
      params: {
        threadId: "t-1",
        requestId: "req-1",
        decision: { type: "option", optionId: "allow_once" },
      },
    });

    await app.handleKey("d");
    expect(requests).toContainEqual({
      method: "threads.respond",
      params: {
        threadId: "t-1",
        requestId: "req-1",
        decision: { type: "option", optionId: "reject_once" },
      },
    });

    await app.handleKey("c");
    expect(app.getState().promptMode).toBe(true);
    expect(app.getState().activeTab).toBe("council");
    for (const ch of "Best caching?") {
      await app.handleKey(ch);
    }
    await app.handleKey({ name: "return" });
    expect(app.getState().promptMode).toBe(false);
    expect(stripAnsi(app.render())).toContain("Ship the TUI state machine.");
    app.stop();
  });

  it("spawns selected external TUI on Enter in Connectors view", async () => {
    const { client } = makeFakeClient();
    const attachFn = vi.fn(async () => ({ exitCode: 0, signal: null }));
    const app = createTuiApp({ config: makeConfig(), client, attachFn, renderWidth: 96 });
    await app.start();

    await app.handleKey("5");
    expect(app.getState().activeTab).toBe("connectors");
    await app.handleKey("j"); // Codex
    await app.handleKey({ name: "return" });

    expect(attachFn).toHaveBeenCalledWith(
      "codex",
      [],
      expect.objectContaining({ env: { PATH: "/usr/bin" } }),
    );
    app.stop();
  });
});

const GROKBOT_ON: OrchestrationTopologySnapshot = {
  enabled: true,
  layers: [
    {
      layer: "chief",
      label: "Chief of Staff",
      healthy: true,
      activeCount: 2,
      detail: "1 team run, 0 workflows, 1 handoff",
    },
  ],
  activeHandoffs: [],
  connectedConnectors: [],
  recentHandoffs: [],
};

const GROKBOT_OFF: OrchestrationTopologySnapshot = {
  enabled: false,
  layers: [],
  activeHandoffs: [],
  connectedConnectors: [],
  recentHandoffs: [],
};

describe("createTuiApp GrokBot topology", () => {
  it("reads the topology on start and lists the server's layers in the Team view", async () => {
    const { client, requests } = makeFakeClient({ topology: () => GROKBOT_ON });
    const app = createTuiApp({ config: makeConfig(), client, renderWidth: 96 });
    await app.start();

    expect(requests).toContainEqual({ method: "orchestration.topology", params: {} });
    expect(app.getState().topology).toEqual(GROKBOT_ON);
    await app.handleKey("4");
    const out = stripAnsi(app.render());
    expect(out).toContain("Chief of Staff (2 active)");
    expect(out).not.toContain("GrokBot is off");
    app.stop();
  });

  it("says GrokBot is off in the Team view when the server reports it off", async () => {
    const { client } = makeFakeClient({ topology: () => GROKBOT_OFF });
    const app = createTuiApp({ config: makeConfig(), client, renderWidth: 96 });
    await app.start();

    expect(app.getState().topology).toEqual(GROKBOT_OFF);
    await app.handleKey("4");
    expect(stripAnsi(app.render())).toContain("GrokBot is off");
    app.stop();
  });

  it("asks again on r, so turning GrokBot off elsewhere shows up", async () => {
    let answer: OrchestrationTopologySnapshot = GROKBOT_ON;
    const { client, requests } = makeFakeClient({ topology: () => answer });
    const app = createTuiApp({ config: makeConfig(), client, renderWidth: 96 });
    await app.start();
    expect(app.getState().topology?.enabled).toBe(true);

    answer = GROKBOT_OFF;
    requests.length = 0;
    await app.handleKey("r");
    expect(requests.filter((r) => r.method === "orchestration.topology")).toHaveLength(1);
    expect(app.getState().topology?.enabled).toBe(false);
    app.stop();
  });

  it("leaves the topology unread when the answer is not a topology", async () => {
    // The fake answers unknown methods with { ok: true }, as an older server might.
    const { client } = makeFakeClient();
    const app = createTuiApp({ config: makeConfig(), client, renderWidth: 96 });
    await app.start();

    expect(app.getState().topology).toBeNull();
    expect(app.getState().errorMessage).toBeNull();
    expect(app.getState().statusMessage).toBe("Refreshed");
    await app.handleKey("4");
    expect(stripAnsi(app.render())).not.toContain("GrokBot is off");
    app.stop();
  });

  it("does not take a half-shaped answer for off", async () => {
    const { client } = makeFakeClient({ topology: () => ({ enabled: false }) });
    const app = createTuiApp({ config: makeConfig(), client, renderWidth: 96 });
    await app.start();

    expect(app.getState().topology).toBeNull();
    await app.handleKey("4");
    expect(stripAnsi(app.render())).not.toContain("GrokBot is off");
    app.stop();
  });

  it("keeps going when the call fails, and keeps the last reading through a later failure", async () => {
    let failing = true;
    const { client } = makeFakeClient({
      topology: () => {
        if (failing) throw new Error("Unknown method orchestration.topology");
        return GROKBOT_OFF;
      },
    });
    const app = createTuiApp({ config: makeConfig(), client, renderWidth: 96 });
    await app.start();
    expect(app.getState().topology).toBeNull();
    expect(app.getState().errorMessage).toBeNull();
    expect(app.getState().usageHistory?.totalTurns).toBe(3);

    failing = false;
    await app.refresh();
    expect(app.getState().topology).toEqual(GROKBOT_OFF);

    failing = true;
    await app.refresh();
    expect(app.getState().topology).toEqual(GROKBOT_OFF);
    expect(app.getState().errorMessage).toBeNull();
    app.stop();
  });

  it("says that its own server stopped, and stops trying to reach it", async () => {
    const { client } = makeFakeClient();
    const close = vi.fn();
    let lose: (reason: string) => void = () => {};
    const app = createTuiApp({
      config: makeConfig(),
      client: { ...client, close },
      renderWidth: 96,
      onServerLost: (listener) => {
        lose = listener;
      },
    });
    lose("exit code 1\nerror disk full");
    expect(close).toHaveBeenCalledOnce();
    expect(stripAnsi(app.render())).toContain("The Uriel server stopped (exit code 1)");
  });

  it("says that it lost the Uriel it had joined", () => {
    const { client } = makeFakeClient();
    let lose: (reason: string, next?: string) => void = () => {};
    const app = createTuiApp({
      config: makeConfig(),
      client: { ...client, close: vi.fn() },
      renderWidth: 140,
      onServerLost: (listener) => {
        lose = listener;
      },
    });
    lose("The Uriel that this terminal had joined was closed.", "Press Ctrl+C to quit.");
    expect(stripAnsi(app.render())).toContain(
      "The Uriel that this terminal had joined was closed. Press q to quit.",
    );
  });

  it("does not ask while the connection is not open", async () => {
    const { client, requests } = makeFakeClient({ topology: () => GROKBOT_ON });
    const app = createTuiApp({
      config: makeConfig(),
      client: { ...client, state: "disconnected" },
      renderWidth: 96,
    });
    await app.refresh();

    expect(requests.some((r) => r.method === "orchestration.topology")).toBe(false);
    expect(app.getState().topology).toBeNull();
    app.stop();
  });
});

describe("attachTui", () => {
  const isWindows = process.platform === "win32";
  let bin = "";
  beforeAll(() => {
    bin = mkdtempSync(join(tmpdir(), "uriel-attach-"));
    for (const name of ["opencode.cmd", "claude.cmd"]) writeFileSync(join(bin, name), "");
  });
  afterAll(() => rmSync(bin, { recursive: true, force: true }));

  it("spawns child process with stdio inherit and runs lifecycle hooks", async () => {
    const child = new EventEmitter();
    const spawnFn = vi.fn(() => child as never);
    const beforeSpawn = vi.fn();
    const afterExit = vi.fn();

    const task = attachTui("opencode", ["--cwd", "."], {
      spawnFn: spawnFn as never,
      env: { PATH: bin },
      beforeSpawn,
      afterExit,
    });

    expect(beforeSpawn).toHaveBeenCalledTimes(1);
    const env = isWindows ? { PATH: bin, NoDefaultCurrentDirectoryInExePath: "1" } : { PATH: bin };
    expect(spawnFn).toHaveBeenCalledWith(
      isWindows ? `"${join(bin, "opencode.cmd")}"` : "opencode",
      ["--cwd", "."],
      expect.objectContaining({ stdio: "inherit", env }),
    );

    child.emit("exit", 0, null);
    await expect(task).resolves.toEqual({ exitCode: 0, signal: null });
    expect(afterExit).toHaveBeenCalledTimes(1);
  });

  it("leaves Ctrl+C to the attached program while it owns the screen", async () => {
    const child = new EventEmitter();
    const before = process.listenerCount("SIGINT");
    const task = attachTui("claude", [], {
      env: { PATH: bin },
      spawnFn: vi.fn(() => child as never) as never,
    });
    expect(process.listenerCount("SIGINT")).toBe(before + 1);
    child.emit("exit", 0, null);
    await task;
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  it.runIf(isWindows)(
    "says that a tool is not installed instead of trying the current folder",
    async () => {
      const spawnFn = vi.fn();
      await expect(
        attachTui("codex", [], { env: { PATH: bin }, spawnFn: spawnFn as never }),
      ).rejects.toThrow("codex was not found on PATH.");
      expect(spawnFn).not.toHaveBeenCalled();
    },
  );
});
