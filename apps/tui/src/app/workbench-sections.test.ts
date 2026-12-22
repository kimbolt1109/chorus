import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import type { UrielClient } from "@/client/urielClient.js";
import type { TuiConfig } from "@/config.js";
import { createTheme } from "@/ui/theme.js";
import { createWorkbench } from "./workbench.js";

function config(): TuiConfig {
  return {
    serverUrl: "http://127.0.0.1:9",
    sessionToken: null,
    noColor: true,
    env: {},
    explicitUrl: true,
    autoStart: false,
    serverEntry: null,
  };
}

function fakeClient(calls: string[]): UrielClient {
  return {
    state: "open",
    onStateChange: () => () => {},
    connect: vi.fn(async () => {}),
    close: vi.fn(),
    request: (async (method: string) => {
      calls.push(method);
      if (method === "usage.summary") {
        return {
          range: "7d",
          generatedAt: "2026-12-21T10:00:00.000Z",
          totals: {
            inputTokens: 1,
            outputTokens: 1,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
            totalTokens: 2,
            valueUsd: 1,
            sessions: 1,
            activeDays: 1,
            viaChorus: {
              inputTokens: 1,
              outputTokens: 1,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              reasoningTokens: 0,
              totalTokens: 2,
              valueUsd: 1,
            },
          },
          bySource: [],
          byDay: [],
          byModel: [],
          byProject: [],
          unpricedModels: [],
          scan: { running: false, lastFinishedAt: null },
        };
      }
      if (method === "preferences.get")
        return { grokBotEnabled: true, defaultProfileId: null, defaultMode: "ask" };
      throw new Error(`unexpected ${method}`);
    }) as UrielClient["request"],
    subscribe: vi.fn(() => () => {}),
    health: vi.fn(async () => ({ ok: true })),
    listOpenAiModels: vi.fn(async () => []),
    runFuguCompletion: vi.fn(async () => {
      throw new Error("no");
    }),
    uploadAttachment: vi.fn(async () => {
      throw new Error("no");
    }),
  };
}

describe("sections in-process", () => {
  it("opens usage via the switcher and Esc goes back to the conversation", async () => {
    const calls: string[] = [];
    const stdin = new PassThrough() as unknown as NodeJS.ReadStream;
    const stdout = new PassThrough() as unknown as NodeJS.WriteStream;
    (stdout as unknown as { columns: number }).columns = 110;
    (stdout as unknown as { rows: number }).rows = 34;
    const workbench = createWorkbench({
      client: fakeClient(calls),
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });
    await workbench.actions.start().catch(() => undefined);
    await workbench.handleKey({ name: "g", ctrl: true });
    expect(workbench.state().modal?.kind).toBe("switcher");
    for (let i = 0; i < 7; i++) await workbench.handleKey({ name: "j", sequence: "j" });
    await workbench.handleKey({ name: "return", sequence: "\r" });
    expect(workbench.state().screen).toBe("usage");
    const usageFrame = workbench.render({ width: 110, height: 34 });
    expect(usageFrame.rows.join("\n")).toContain("Usage");

    await workbench.handleKey({ name: "escape" });
    expect(workbench.state().screen).toBe("thread");
    const backFrame = workbench.render({ width: 110, height: 34 });
    expect(backFrame.rows.join("\n")).toContain("Ask anything");

    const result = await workbench.handleKey({ name: "c", ctrl: true });
    expect(result).toBe("quit");
  });
});
