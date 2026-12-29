import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { spawnCli } from "@/infrastructure/process/cliProcess.js";
import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { parseWireLine } from "@/infrastructure/providers/claude/claudeWire.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { nodeScript } from "@tests/support/nodeScript.js";
import { ScriptedClaude } from "@tests/support/scriptedClaude.js";

import { items, NOW, PASSIVE_ARGS, profile, replay, verifyEvents } from "./replaySession.js";

vi.setConfig({ testTimeout: 20_000 });

describe("Claude session lifecycle", () => {
  it("emits no turn events for a rejected start and one terminal for an accepted retry", async () => {
    let failed = false;
    const scenario = replay("plain-question", {
      beforeWrite(line) {
        if (parseWireLine(line)?.type === "user" && !failed) {
          failed = true;
          throw new Error("Stdin write rejected");
        }
      },
    });
    const session = await scenario.open();
    await expect(scenario.send(session)).rejects.toMatchObject({ code: "provider" });
    await scenario.send(session);
    const events = await verifyEvents(
      session,
      1,
      (event) => (event.type === "turn.terminal" ? session.close() : undefined),
      true,
    );
    const firstStart = events.findIndex((event) => event.type === "turn.started");
    expect(events.slice(0, firstStart).map((event) => event.type)).toEqual([
      "session.updated",
      "session.updated",
    ]);
    expect(events.filter((event) => event.type === "turn.started")).toHaveLength(1);
    expect(events.filter((event) => event.type === "turn.terminal")).toMatchObject([
      { status: "completed", sessionReusable: true },
    ]);
  });

  it("interrupts a streaming turn and reuses the same process for another turn", async () => {
    const scenario = replay("interrupt-mid-stream", { controlIds: ["probe-initialize", "int-1"] });
    const session = await scenario.open();
    await scenario.send(session);
    let didInterrupt = false;
    let turns = 0;
    const events = await verifyEvents(session, 2, (event) => {
      if (
        event.type === "item.updated" &&
        event.item.type === "reasoning" &&
        event.item.streaming &&
        !didInterrupt
      ) {
        didInterrupt = true;
        return session.interrupt();
      }
      if (event.type === "turn.terminal" && ++turns === 1) return scenario.send(session, 1);
      return undefined;
    });
    expect(events.filter((event) => event.type === "turn.terminal")).toMatchObject([
      { status: "interrupted", sessionReusable: true },
      { status: "completed", sessionReusable: true },
    ]);
    expect(items(events)).toContainEqual(
      expect.objectContaining({ type: "reasoning", status: "interrupted", streaming: false }),
    );
    expect(items(events)).toContainEqual(
      expect.objectContaining({ type: "assistant_message", text: "alive", streaming: false }),
    );
    expect(scenario.deps.spawn).toHaveBeenCalledTimes(1);
  });

  it("interrupts an approved command and settles the command as interrupted", async () => {
    const scenario = replay("interrupt-mid-tool", { controlIds: ["probe-initialize", "int-1"] });
    const session = await scenario.open();
    await scenario.send(session);
    let turns = 0;
    const events = await verifyEvents(session, 2, async (event) => {
      if (event.type === "request.opened") {
        expect(event.request).toMatchObject({ kind: "approval", subject: "command" });
        await session.respond(event.request.id, { type: "option", optionId: "allow_once" });
        await session.interrupt();
      }
      if (event.type === "turn.terminal" && ++turns === 1) await scenario.send(session, 1);
    });
    expect(items(events)).toContainEqual(
      expect.objectContaining({ type: "command", status: "interrupted" }),
    );
    expect(events.filter((event) => event.type === "turn.terminal")).toMatchObject([
      { status: "interrupted", sessionReusable: true },
      { status: "completed" },
    ]);
  });

  it("cancels a pending approval once and rejects a late answer during interrupt", async () => {
    const scenario = replay("interrupt-pending-approval", {
      controlIds: ["synthetic-initialize", "synthetic-interrupt"],
    });
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1, async (event) => {
      if (event.type !== "request.opened") return;
      const stopping = session.interrupt();
      await expect(
        session.respond(event.request.id, { type: "option", optionId: "allow_once" }),
      ).rejects.toMatchObject({ code: "validation" });
      await stopping;
      await expect(session.respond(event.request.id, { type: "decline" })).rejects.toMatchObject({
        code: "validation",
      });
    });
    expect(events.filter((event) => event.type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId: "pending-approval-1", outcome: "cancelled" },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "turn.terminal", status: "interrupted" });
  });

  it("settles an acknowledged interrupt locally when Claude withholds the result", async () => {
    const scenario = replay("interrupt-no-result", {
      controlIds: ["synthetic-initialize", "synthetic-interrupt"],
      interruptResultTimeoutMs: 50,
    });
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(
      session,
      1,
      (event) => (event.type === "request.opened" ? session.interrupt() : undefined),
      true,
    );
    expect(events.filter((event) => event.type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId: "pending-approval-1", outcome: "cancelled" },
    ]);
    expect(items(events)).toContainEqual(
      expect.objectContaining({ id: "tool_pending", status: "interrupted" }),
    );
    expect(events.at(-1)).toMatchObject({
      type: "turn.terminal",
      status: "interrupted",
      sessionReusable: false,
    });
    await expect(scenario.send(session)).rejects.toMatchObject({ code: "conflict" });
    await session.close();
  });

  it("fails a crashing turn with a redacted stderr tail and ends the event stream", async () => {
    const scenario = replay("process-crash");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1, undefined, true);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "session.updated", status: "error" }),
    );
    const terminal = events.at(-1);
    expect(terminal).toMatchObject({
      type: "turn.terminal",
      status: "failed",
      sessionReusable: false,
      failure: { class: "transport_error", message: expect.stringContaining("Fatal runtime exit") },
    });
    if (terminal?.type !== "turn.terminal") throw new Error("The crash did not end the turn");
    expect(terminal.failure?.message.length).toBeLessThanOrEqual(4096);
    expect(terminal.failure?.message).toMatch(/ANTHROPIC_API_KEY=\[redacted\]$/);
    expect(JSON.stringify(events)).not.toMatch(/synthetic-secret|sk-ant-test-value/);
    expect(JSON.stringify(events)).toContain("[redacted]");
  });

  it("settles an interrupt locally when the control request times out", async () => {
    const scenario = replay("interrupt-no-ack", {
      controlIds: ["synthetic-initialize", "synthetic-interrupt"],
      interruptRequestTimeoutMs: 50,
    });
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(
      session,
      1,
      async (event) => {
        if (event.type === "request.opened") {
          await expect(session.interrupt()).rejects.toMatchObject({
            failure: {
              class: "transport_error",
              message: "Claude control request timed out: interrupt",
            },
          });
        }
      },
      true,
    );
    expect(events.filter((event) => event.type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId: "pending-approval-1", outcome: "cancelled" },
    ]);
    expect(items(events)).toContainEqual(
      expect.objectContaining({ id: "tool_pending", status: "interrupted" }),
    );
    expect(events.at(-1)).toMatchObject({
      type: "turn.terminal",
      status: "interrupted",
      sessionReusable: false,
    });
    await expect(scenario.send(session)).rejects.toMatchObject({ code: "conflict" });
    await session.close();
  });

  it("skips malformed stdout and future frame types without logging their contents", async () => {
    const scenario = replay("malformed-line");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1);
    expect(scenario.logger.debug).toHaveBeenCalledWith("Skipping malformed Claude stdout frame");
    expect(scenario.logger.debug).toHaveBeenCalledWith(
      "Skipping unrecognized or malformed Claude frame",
    );
    expect(JSON.stringify(scenario.logger.debug.mock.calls)).not.toContain("never log this frame");
    expect(items(events)).toContainEqual(
      expect.objectContaining({ type: "assistant_message", text: "pong" }),
    );
  });

  it("ends a running turn as interrupted when closed twice", async () => {
    const scenario = replay("close-mid-turn");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(
      session,
      1,
      (event) => {
        if (
          event.type === "item.updated" &&
          event.item.type === "assistant_message" &&
          event.item.streaming
        ) {
          const closing = session.close();
          expect(session.close()).toBe(closing);
          return closing;
        }
        return undefined;
      },
      true,
    );
    expect(events.at(-1)).toMatchObject({
      type: "turn.terminal",
      status: "interrupted",
      sessionReusable: false,
    });
    expect(items(events)).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        status: "interrupted",
        streaming: false,
      }),
    );
  });

  it("terminates the child when startup is aborted", async () => {
    const controller = new AbortController();
    const scenario = replay("abort-startup", { beforeWrite: () => controller.abort() });
    await expect(scenario.open({ signal: controller.signal })).rejects.toMatchObject({
      code: "provider",
      failure: { class: "transport_error", message: "Claude startup was aborted." },
    });
    const child = vi.mocked(scenario.deps.spawn).mock.results[0]?.value;
    expect(child).toBeDefined();
    await expect(child.exited).resolves.toBeDefined();
  });

  it("leaves a background agent alone when Stop was meant for a turn that has ended", async () => {
    const cli = new ScriptedClaude();
    let sequence = 0;
    const adapter = createClaudeAdapter(
      profile(),
      depsStub({ spawn: () => cli, newId: () => `control-${(sequence += 1)}` }),
    );
    const session = await adapter.open({ cwd: tmpdir(), model: { model: "haiku" }, mode: "ask" });
    const seen: string[] = [];
    const reading = (async () => {
      for await (const event of session.events) seen.push(event.type);
    })();
    await session.startTurn({ text: "start the agent", attachments: [] });
    cli.init();
    cli.startAgent("task-1", "agent-1");
    cli.endTurn("I started an agent.");
    await vi.waitFor(() => expect(seen).toContain("turn.terminal"));

    await session.interrupt({ turnOnly: true });
    expect(cli.controls("interrupt")).toHaveLength(0);
    await session.interrupt();
    expect(cli.controls("interrupt")).toHaveLength(1);
    await session.close();
    await reading;
  });

  it("keeps the CLI's private notes away from a session that must not have them", async () => {
    const environments: Array<Record<string, string | undefined>> = [];
    const adapter = createClaudeAdapter(
      profile(),
      depsStub({
        env: { LANG: "en_US" },
        spawn: ({ env }) => {
          environments.push(env);
          return new ScriptedClaude();
        },
      }),
    );
    const options = { cwd: tmpdir(), model: { model: "haiku" }, mode: "plan" } as const;
    for (const disableMemory of [true, undefined]) {
      await (await adapter.open({ ...options, disableMemory })).close();
    }

    const owners = { LANG: "en_US", CLAUDE_CODE_ENTRYPOINT: "chorus" };
    expect(environments).toEqual([{ ...owners, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }, owners]);
  });

  it("rejects a startup failure sent before initialization finishes", async () => {
    const scenario = replay("fail-startup");
    await expect(scenario.open()).rejects.toMatchObject({
      code: "provider",
      failure: { class: "validation_error", code: "resume_target_not_found" },
    });
    await expect(
      vi.mocked(scenario.deps.spawn).mock.results[0]?.value.exited,
    ).resolves.toBeDefined();
  });
});

describe("Claude failure classification", () => {
  it("fails a bad-model result even when the CLI uses a success envelope", async () => {
    const scenario = replay("error-bad-model", { model: "definitely-not-a-model" });
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1);
    expect(events.at(-1)).toMatchObject({
      type: "turn.terminal",
      status: "failed",
      sessionReusable: false,
      failure: { class: "validation_error", code: "model_not_found", retryable: false },
    });
  });

  it("maps the logged-out capture to an auth failure", async () => {
    const scenario = replay("error-not-logged-in");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1);
    expect(events.at(-1)).toMatchObject({
      type: "turn.terminal",
      status: "failed",
      sessionReusable: false,
      failure: { class: "auth", code: "no_credential", retryable: false },
    });
  });

  it("fails a turn when the native resume id is unknown", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    const scenario = replay("error-resume-unknown-session", {
      extraArgv: ["--permission-mode", "default", "--resume", id],
    });
    const session = await scenario.open({ resume: { nativeSessionId: id, fork: false } });
    await scenario.send(session);
    const events = await verifyEvents(session, 1);
    expect(events.at(-1)).toMatchObject({
      type: "turn.terminal",
      status: "failed",
      sessionReusable: false,
      failure: { class: "validation_error", code: "resume_target_not_found" },
    });
  });

  it("returns a retryable usage-limit failure with the reported reset time", async () => {
    const scenario = replay("usage-limit");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1);
    expect(events.at(-1)).toMatchObject({
      type: "turn.terminal",
      status: "failed",
      failure: {
        class: "usage_limit",
        retryable: true,
        resetsAt: new Date(1796659200 * 1000).toISOString(),
      },
    });
  });
});

describe("Claude passive probes", () => {
  it("reads quota without sending a prompt and retains model-specific quota", async () => {
    const scenario = replay("read-quota", {
      controlIds: ["probe-initialize", "probe-get_usage"],
      argsFor: () => PASSIVE_ARGS,
    });
    await expect(scenario.adapter.readQuota()).resolves.toMatchObject({
      source: "cli-call",
      readAt: NOW,
      windows: expect.arrayContaining([
        expect.objectContaining({
          id: "five_hour",
          usedPercent: 20,
          resetsAt: "2026-12-05T19:50:00.120Z",
        }),
        expect.objectContaining({ id: "seven_day", usedPercent: 82 }),
        expect.objectContaining({ id: "seven_day_fable", pool: "Fable", usedPercent: 3 }),
      ]),
    });
    expect(scenario.deps.spawn).toHaveBeenCalledTimes(1);
  });

  it("returns version, login status, and models from passive CLI commands", async () => {
    const scenario = replay("probe-initialize", { argsFor: () => PASSIVE_ARGS });
    const adapter = createClaudeAdapter(profile(), {
      ...scenario.deps,
      spawn: (options) => {
        if (options.args[0] === "--version") {
          expect(options.args).toEqual(["--version"]);
          return spawnCli({ ...options, ...nodeScript('console.log("2.1.337 (Claude Code)")') });
        }
        if (options.args[0] === "auth") {
          expect(options.args).toEqual(["auth", "status"]);
          return spawnCli({
            ...options,
            ...nodeScript(
              'console.log(JSON.stringify({ loggedIn: true, email: "hidden@example.invalid" }, null, 2))',
            ),
          });
        }
        return scenario.deps.spawn(options);
      },
    });
    const status = await adapter.probe();
    expect(status).toMatchObject({
      installed: true,
      version: "2.1.337",
      signedIn: "yes",
      checkedAt: NOW,
      warnings: [],
      models: expect.arrayContaining([
        expect.objectContaining({
          id: "haiku",
          efforts: ["low", "medium", "high", "xhigh", "max"],
        }),
      ]),
    });
    expect(JSON.stringify(status)).not.toContain("hidden@example.invalid");
  });

  it("reports a missing executable without starting any process", async () => {
    const scenario = replay("probe-initialize");
    const missing = profile({ binaryPath: join(scenario.deps.dataDir, "missing.exe") });
    const adapter = createClaudeAdapter(missing, scenario.deps);
    await expect(adapter.probe()).resolves.toMatchObject({
      installed: false,
      version: null,
      models: [],
    });
    await expect(adapter.readQuota()).resolves.toBeNull();
    expect(scenario.deps.spawn).not.toHaveBeenCalled();
  });

  it.each(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"])(
    "warns about %s billing without exposing the configured value",
    async (name) => {
      const scenario = replay("probe-initialize");
      const adapter = createClaudeAdapter(
        profile({ binaryPath: join(scenario.deps.dataDir, "missing.exe") }),
        {
          ...scenario.deps,
          env: { ...scenario.deps.env, [name]: "demo-private-value" },
        },
      );
      const status = await adapter.probe();
      expect(status.warnings).toEqual([
        name + " is set: Claude Code will bill that API key instead of your subscription.",
      ]);
      expect(JSON.stringify(status)).not.toContain("demo-private-value");
      expect(scenario.deps.spawn).not.toHaveBeenCalled();
    },
  );
});
