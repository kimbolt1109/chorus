import { describe, expect, it, vi } from "vitest";

import { createCodexAdapter } from "@/infrastructure/providers/codex/codexAdapter.js";

import { assertContract, NOW, replay, THREAD, watch } from "./codexReplay.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

describe("Codex discovery and startup", () => {
  it("discovers user MCP names passively, reuses them across launches and refreshes them on probe", async () => {
    const originalOverrides = [
      "-c",
      "mcp_servers.codegraph.enabled=false",
      "-c",
      'mcp_servers."team.dev".enabled=false',
    ];
    const run = replay("01-probe", {
      launches: [
        { role: "version" },
        { role: "discovery", fixture: "01-probe" },
        { role: "session", fixture: "03-fork", mcpOverrides: originalOverrides },
        { role: "session", fixture: "03-fork", mcpOverrides: originalOverrides },
        { role: "version" },
        { role: "discovery", fixture: "lean-probe-refreshed" },
        {
          role: "session",
          fixture: "03-fork",
          mcpOverrides: ["-c", 'mcp_servers."review team".enabled=false'],
        },
      ],
    });
    async function fork() {
      const session = await run.open({ resume: { nativeSessionId: THREAD, fork: true } });
      const events = watch(session);
      await session.close();
      assertContract(await events.done, 0);
    }
    const first = await run.adapter.probe();
    expect(first.warnings).toEqual([]);
    expect(JSON.stringify(first)).not.toContain("synthetic-config-value");
    await fork();
    await fork();
    expect((await run.adapter.probe()).warnings).toEqual([]);
    await fork();
    expect(JSON.stringify(run.logger.debug.mock.calls)).not.toContain("synthetic-config-value");
    await run.assertExit([0, 0, 0, 0, 0, 0, 0]);
  });

  it("closes malformed passive discovery without opening an unisolated lean session", async () => {
    const run = replay("lean-config-failure", {
      launches: [{ role: "discovery", fixture: "lean-config-failure" }],
    });
    await expect(run.open()).rejects.toMatchObject({
      code: "provider",
      message: "Codex could not read user MCP server names for lean mode",
    });
    await run.assertExit([0]);
  });

  it("probes its version, account and visible models without opening a thread", async () => {
    const run = replay("01-probe");
    const status = await run.adapter.probe();
    expect(status).toMatchObject({
      installed: true,
      version: "0.173.0",
      signedIn: "yes",
      checkedAt: NOW,
      warnings: [],
    });
    expect(status.models[0]?.id).toBe("gpt-6.2-sol");
    expect(status.models).toContainEqual({
      id: "gpt-6-luna",
      label: "GPT-6-Luna",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "medium",
      quotaPool: null,
    });
    expect(status.models.some(({ id }) => id === "codex-auto-review")).toBe(false);
    expect(status.models.flatMap(({ efforts }) => efforts)).not.toContain("ultra");
    await run.assertExit([0, 0]);
  });

  it("classifies a missing rollout and closes the startup process", async () => {
    const run = replay("08-missing-rollout");
    await expect(
      run.open({
        resume: { nativeSessionId: "00000000-0000-0000-0000-000000000000", fork: false },
      }),
    ).rejects.toMatchObject({
      code: "provider",
      failure: { class: "validation_error", retryable: false },
    });
    await run.assertExit([0]);
  });

  it("settles an in-flight probe when the captured app-server exits", async () => {
    const run = replay("09-killed-discovery");
    const status = await run.adapter.probe();
    expect(status).toMatchObject({ installed: true, signedIn: "unknown", models: [] });
    expect(status.warnings).toContain("Codex did not return its model catalog.");
    await run.assertExit([0, 143]);
  });

  it("pulls the two quota windows and ignores reset credits", async () => {
    const run = replay("01-quota");
    expect(await run.adapter.readQuota()).toEqual({
      profileId: "codex-test",
      readAt: NOW,
      source: "cli-call",
      windows: [
        {
          id: "five_hour",
          label: "5-hour",
          usedPercent: 98,
          resetsAt: "2026-12-05T17:28:47.000Z",
          pool: null,
        },
        {
          id: "weekly",
          label: "Weekly",
          usedPercent: 49,
          resetsAt: "2026-12-10T11:18:52.000Z",
          pool: null,
        },
      ],
    });
    await run.assertExit([0]);
  });

  it("reports a missing executable and refuses unsupported auto without spawning", async () => {
    const run = replay("01-probe");
    const profile = { ...run.profile, binaryPath: null };
    const adapter = createCodexAdapter(profile, { ...run.deps, env: { PATH: "" } });
    expect(await adapter.probe()).toMatchObject({
      installed: false,
      binaryPath: null,
      signedIn: "unknown",
      models: [],
    });
    expect(await adapter.readQuota()).toBeNull();
    await expect(run.open({ mode: "auto" })).rejects.toMatchObject({ code: "unsupported" });
    await run.assertExit([]);
  });

  it("aborts an outstanding startup and reaps the process", async () => {
    const controller = new AbortController();
    const run = replay("abort-startup", {
      spawned: () => queueMicrotask(() => controller.abort()),
    });
    await expect(run.open({ signal: controller.signal })).rejects.toMatchObject({
      code: "provider",
      failure: { class: "transport_error", message: "Codex startup aborted" },
    });
    await run.assertExit([0]);
  });
});
