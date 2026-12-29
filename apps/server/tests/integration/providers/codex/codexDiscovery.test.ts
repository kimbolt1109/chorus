import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createCodexAdapter } from "@/infrastructure/providers/codex/codexAdapter.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { assertContract, CWD, DEFAULT_CWD, NOW, replay, THREAD, watch } from "./codexReplay.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const defaultWarnings = [
  'Codex lean mode cannot disable MCP server "review team".',
  'Codex lean mode cannot disable MCP server "team.dev".',
];

/** A folder whose own Codex configuration can add MCP servers. */
function projectWithCodexConfig(): string {
  const folder = createTempDir("chorus-codex-");
  mkdirSync(join(folder, ".codex"));
  writeFileSync(join(folder, ".codex", "config.toml"), "");
  return folder;
}

describe("Codex discovery and startup", () => {
  afterEach(removeTempDirs);

  it("caches MCP names per configuration, clears them on probe and warns about unsupported keys", async () => {
    const project = projectWithCodexConfig();
    const defaultLaunch = {
      role: "session" as const,
      fixture: "03-fork",
      cwd: DEFAULT_CWD,
      mcpOverrides: ["-c", "mcp_servers.codegraph.enabled=false"],
    };
    const projectLaunch = {
      role: "session" as const,
      fixture: "03-fork",
      cwd: project,
      mcpOverrides: ["-c", "mcp_servers.project_tools.enabled=false"],
    };
    const run = replay("01-probe", {
      launches: [
        { role: "version" },
        { role: "discovery", fixture: "01-probe", configReadCwd: DEFAULT_CWD },
        defaultLaunch,
        { role: "discovery", fixture: "lean-project-mcp", configReadCwd: project },
        projectLaunch,
        defaultLaunch,
        { role: "version" },
        { role: "discovery", fixture: "lean-probe-refreshed", configReadCwd: DEFAULT_CWD },
        {
          ...defaultLaunch,
          mcpOverrides: ["-c", "mcp_servers.refreshed.enabled=false"],
        },
        { role: "discovery", fixture: "lean-project-mcp", configReadCwd: project },
        projectLaunch,
      ],
    });
    async function fork(cwd: string) {
      const session = await run.open({ cwd, resume: { nativeSessionId: THREAD, fork: true } });
      const events = watch(session);
      await session.close();
      assertContract(await events.done, 0);
    }
    const first = await run.adapter.probe();
    expect(first.warnings).toEqual(defaultWarnings);
    expect(JSON.stringify(first)).not.toContain("synthetic-config-value");
    await fork(DEFAULT_CWD);
    await fork(project);
    await fork(DEFAULT_CWD);
    expect((await run.adapter.probe()).warnings).toEqual([defaultWarnings[0]]);
    await fork(DEFAULT_CWD);
    await fork(project);
    expect(run.logger.warn.mock.calls).toEqual(
      ["review team", "team.dev", "project.tool", "review team", "project.tool"].map((server) => [
        "Codex lean mode cannot disable this MCP server",
        { server },
      ]),
    );
    expect(JSON.stringify(run.logger.debug.mock.calls)).not.toContain("synthetic-config-value");
    await run.assertExit([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("starts lean when only the session asks for it, and reads the server names once", async () => {
    const worktrees = [createTempDir("chorus-codex-"), createTempDir("chorus-codex-")];
    const run = replay("03-fork", {
      profileLean: false,
      launches: [
        { role: "discovery", fixture: "lean-user-mcp", configReadCwd: worktrees[0] },
        ...worktrees.map((cwd) => ({
          role: "session" as const,
          fixture: "03-fork",
          cwd,
          mcpOverrides: ["-c", "mcp_servers.codegraph.enabled=false"],
        })),
      ],
    });
    for (const cwd of worktrees) {
      const session = await run.open({
        cwd,
        lean: true,
        resume: { nativeSessionId: THREAD, fork: true },
      });
      // Read from the live session to tell when a thread that was switched needs a new one.
      expect(session.capabilities.lightThreads).toBe("leavesProjectOut");
      await session.close();
    }
    await run.assertExit([0, 0, 0]);
  });

  it("reads the server names once for sessions that start at the same moment", async () => {
    const worktrees = [createTempDir("chorus-codex-"), createTempDir("chorus-codex-")];
    const run = replay("03-fork", {
      profileLean: false,
      launches: [
        { role: "discovery", fixture: "lean-user-mcp", configReadCwd: worktrees[0] },
        ...worktrees.map((cwd) => ({
          role: "session" as const,
          fixture: "03-fork",
          cwd,
          mcpOverrides: ["-c", "mcp_servers.codegraph.enabled=false"],
        })),
      ],
    });
    const sessions = await Promise.all(
      worktrees.map((cwd) =>
        run.open({ cwd, lean: true, resume: { nativeSessionId: THREAD, fork: true } }),
      ),
    );
    for (const session of sessions) await session.close();
    await run.assertExit([0, 0, 0]);
  });

  it("goes on reading the names for the other sessions when one start is aborted", async () => {
    const run = replay("03-fork", {
      launches: [
        { role: "discovery", fixture: "lean-no-mcp", configReadCwd: CWD },
        { role: "session", fixture: "03-fork" },
      ],
    });
    const controller = new AbortController();
    const resume = { nativeSessionId: THREAD, fork: true };
    const aborted = run.open({ signal: controller.signal, resume });
    const other = run.open({ resume });
    controller.abort();

    await expect(aborted).rejects.toMatchObject({ message: "Codex startup aborted" });
    await (await other).close();
    await run.assertExit([0, 0]);
  });

  it("stops reading the names when no session waits for them, and reads them for the next", async () => {
    const run = replay("03-fork", {
      launches: [
        { role: "discovery", fixture: "abort-startup" },
        { role: "discovery", fixture: "lean-no-mcp", configReadCwd: CWD },
        { role: "session", fixture: "03-fork" },
      ],
    });
    const controller = new AbortController();
    const resume = { nativeSessionId: THREAD, fork: true };
    const aborted = run.open({ signal: controller.signal, resume });
    controller.abort();
    // By now the first lookup is being stopped, but its process is not gone yet.
    await new Promise((resolve) => setImmediate(resolve));
    const next = run.open({ resume });

    await expect(aborted).rejects.toMatchObject({ message: "Codex startup aborted" });
    await (await next).close();
    await run.assertExit([0, 0, 0]);
  });

  it("starts a session with everything when Codex cannot start lean and the owner did not ask for it", async () => {
    const run = replay("03-fork", {
      profileLean: false,
      launches: [
        { role: "discovery", fixture: "lean-config-failure", configReadCwd: CWD },
        { role: "session", fixture: "03-fork", lean: false },
      ],
    });
    const session = await run.open({
      lean: true,
      resume: { nativeSessionId: THREAD, fork: true },
    });
    await session.close();

    expect(run.logger.warn.mock.calls).toEqual([
      ["Codex did not give its MCP server names", { reason: "Malformed Codex MCP table" }],
      [
        "Codex could not start lean, so this session has the owner's hooks, plugins and MCP servers",
        { cwd: CWD },
      ],
    ]);
    await run.assertExit([0, 0]);
  });

  it("closes malformed passive discovery without opening an unisolated session for a lean profile", async () => {
    const run = replay("lean-config-failure", {
      launches: [{ role: "discovery", fixture: "lean-config-failure", configReadCwd: CWD }],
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
      warnings: defaultWarnings,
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
          minutes: 300,
        },
        {
          id: "weekly",
          label: "Weekly",
          usedPercent: 49,
          resetsAt: "2026-12-10T11:18:52.000Z",
          pool: null,
          minutes: 10_080,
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
