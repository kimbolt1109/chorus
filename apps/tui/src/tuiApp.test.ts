import { EventEmitter } from "node:events";

import type { OpenAiChatResponse, ShellSnapshot, ThreadSnapshot, UsageHistory } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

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
  };
}

function makeFakeClient() {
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
  };

  return { client, requests };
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

describe("attachTui", () => {
  it("spawns child process with stdio inherit and runs lifecycle hooks", async () => {
    const child = new EventEmitter();
    const spawnFn = vi.fn(() => child as never);
    const beforeSpawn = vi.fn();
    const afterExit = vi.fn();

    const task = attachTui("opencode", ["--cwd", "."], {
      spawnFn: spawnFn as never,
      env: { PATH: "/bin" },
      beforeSpawn,
      afterExit,
    });

    expect(beforeSpawn).toHaveBeenCalledTimes(1);
    expect(spawnFn).toHaveBeenCalledWith(
      "opencode",
      ["--cwd", "."],
      expect.objectContaining({ stdio: "inherit", env: { PATH: "/bin" } }),
    );

    child.emit("exit", 0, null);
    await expect(task).resolves.toEqual({ exitCode: 0, signal: null });
    expect(afterExit).toHaveBeenCalledTimes(1);
  });
});
