import type { AdapterEvent, ProviderSession, TurnInput } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import { createCodexAdapter } from "@/infrastructure/providers/codex/codexAdapter.js";

import { assertContract, CWD, NOW, replay, THREAD, watch } from "./codexReplay.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const input = (text: string): TurnInput => ({ text, attachments: [] });
const start = (session: ProviderSession, text = "test") => session.startTurn(input(text));

function items(events: readonly AdapterEvent[]) {
  return events.flatMap((event) => (event.type === "item.updated" ? [event.item] : []));
}

describe("Codex app-server replay", () => {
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
    assertContract([], 0);
    await run.assertExit([0, 0]);
  });

  it("streams assistant snapshots and per-turn tokens for the captured plain turn", async () => {
    const run = replay("02-plain-turn", { lean: false });
    const session = await run.open();
    const events = watch(session);
    expect(session.nativeSessionId()).toBe(THREAD);
    await start(session, "Reply with exactly the single word: pong");
    const [terminal] = await events.until("turn.terminal");
    await session.close();
    const seen = await events.done;
    expect(terminal).toMatchObject({
      status: "completed",
      sessionReusable: true,
      tokens: {
        inputTokens: 22034,
        cachedInputTokens: 11776,
        outputTokens: 5,
        contextWindow: 258400,
      },
    });
    expect(seen).toContainEqual(
      expect.objectContaining({
        type: "session.updated",
        status: "ready",
        cliVersion: "0.173.0",
        nativeSessionId: THREAD,
      }),
    );
    const messages = items(seen).filter((item) => item.type === "assistant_message");
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: "pong", streaming: true }),
        expect.objectContaining({ text: "pong", streaming: false }),
      ]),
    );
    expect(new Set(messages.map(({ id }) => id)).size).toBe(1);
    expect(items(seen).some((item) => item.type === "user_message")).toBe(false);
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("resumes the saved thread and measures the continuing turn rather than its history", async () => {
    const run = replay("03-resume");
    const session = await run.open({ resume: { nativeSessionId: THREAD, fork: false } });
    const events = watch(session);
    expect(session.nativeSessionId()).toBe(THREAD);
    await start(
      session,
      "Which single word did I ask you to reply with before? Answer with just that word.",
    );
    const [terminal] = await events.until("turn.terminal");
    await session.close();
    const seen = await events.done;
    expect(terminal).toMatchObject({
      status: "completed",
      tokens: { inputTokens: 28973, outputTokens: 5 },
    });
    expect(items(seen)).toContainEqual(
      expect.objectContaining({ type: "assistant_message", text: "pong", streaming: false }),
    );
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("forks the saved thread into a distinct native session", async () => {
    const run = replay("03-fork");
    const session = await run.open({ resume: { nativeSessionId: THREAD, fork: true } });
    const events = watch(session);
    expect(session.nativeSessionId()).toBe("01a246ee-627f-7fc3-ac7a-f38381585ae7");
    await session.close();
    assertContract(await events.done, 0);
    await run.assertExit([0]);
  });

  it("accepts command request id zero with the offered option and records the exit code", async () => {
    const run = replay("04-command-approval");
    const session = await run.open({ mode: "edits" });
    const events = watch(session);
    await start(
      session,
      "Run exactly this shell command and then say done: echo hello > approved.txt",
    );
    const [opened] = await events.until("request.opened");
    expect(opened?.request).toMatchObject({
      kind: "approval",
      subject: "command",
      detail: "echo hello > approved.txt",
      options: [
        { id: "accept", kind: "allow_once" },
        { kind: "allow_always" },
        { id: "cancel", kind: "reject_once" },
      ],
    });
    const id = opened!.request.id;
    await expect(
      session.respond("unknown", { type: "option", optionId: "accept" }),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      session.respond(id, { type: "option", optionId: "decline" }),
    ).rejects.toMatchObject({ code: "validation" });
    await session.respond(id, { type: "option", optionId: "accept" });
    await expect(session.respond(id, { type: "decline" })).rejects.toMatchObject({
      code: "validation",
    });
    await events.until("turn.terminal");
    await session.close();
    const seen = await events.done;
    expect(seen.filter(({ type }) => type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId: id, outcome: "answered" },
    ]);
    expect(items(seen)).toContainEqual(
      expect.objectContaining({
        type: "command",
        command: "echo hello > approved.txt",
        status: "completed",
        exitCode: 0,
      }),
    );
    expect(seen).toContainEqual(
      expect.objectContaining({
        type: "tokens.updated",
        tokens: expect.objectContaining({ inputTokens: 43034, outputTokens: 80 }),
      }),
    );
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("joins a file approval to its patch and keeps the turn alive after declining it", async () => {
    const run = replay("05-file-decline");
    const session = await run.open({ mode: "ask" });
    const events = watch(session);
    await start(
      session,
      "Use the apply_patch tool to create a file named hello.txt containing the text hi. Do not use any other tool. If it is refused, just say refused.",
    );
    const [opened] = await events.until("request.opened");
    expect(opened?.request).toMatchObject({
      kind: "approval",
      subject: "file_change",
      detail: expect.stringContaining("hello.txt"),
      diff: "hi\n",
    });
    await session.respond(opened!.request.id, { type: "decline" });
    expect((await events.until("turn.terminal"))[0]?.status).toBe("completed");
    await session.close();
    const seen = await events.done;
    expect(items(seen)).toContainEqual(
      expect.objectContaining({
        type: "file_change",
        status: "declined",
        changes: [expect.objectContaining({ kind: "add", diff: "hi\n" })],
      }),
    );
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("interrupts native streaming and keeps the settled partial text", async () => {
    const run = replay("06-interrupt-streaming");
    const session = await run.open();
    const events = watch(session);
    await start(session, "Count from 1 to 400, one number per line. No tools, no commentary.");
    await events.until("item.updated", 2);
    await session.interrupt();
    expect((await events.until("turn.terminal"))[0]).toMatchObject({
      status: "interrupted",
      sessionReusable: true,
    });
    await session.close();
    const seen = await events.done;
    expect(items(seen)).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        text: expect.stringContaining("1"),
        streaming: false,
        status: "interrupted",
      }),
    );
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("cancels a pending approval before emitting the interrupted terminal", async () => {
    const run = replay("07-interrupt-approval");
    const session = await run.open({ mode: "edits" });
    const events = watch(session);
    await start(session, "Run exactly this shell command: echo x > never.txt");
    const [opened] = await events.until("request.opened");
    await session.interrupt();
    await events.until("turn.terminal");
    await expect(
      session.respond(opened!.request.id, { type: "option", optionId: "accept" }),
    ).rejects.toMatchObject({ code: "validation" });
    await session.close();
    const seen = await events.done;
    expect(seen.filter(({ type }) => type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId: opened!.request.id, outcome: "cancelled" },
    ]);
    expect(items(seen)).toContainEqual(
      expect.objectContaining({ type: "command", status: "interrupted" }),
    );
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("tolerates malformed stdout, unknown notifications and thread deletion", async () => {
    const run = replay("08-garbage-and-deletion");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    expect((await events.until("turn.terminal"))[0]?.status).toBe("completed");
    expect(session.nativeSessionId()).toBe(THREAD);
    await session.close();
    expect(run.logger.debug).toHaveBeenCalledWith("Ignoring malformed Codex frame");
    expect(run.logger.debug).toHaveBeenCalledWith(expect.any(String), { method: "future/unknown" });
    expect(JSON.stringify(run.logger.debug.mock.calls)).not.toContain("private-value");
    assertContract(await events.done, 1);
    await run.assertExit([0]);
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
    assertContract([], 0);
    await run.assertExit([0]);
  });

  it("settles an in-flight probe when the captured app-server exits", async () => {
    const run = replay("09-killed-discovery");
    const status = await run.adapter.probe();
    expect(status).toMatchObject({ installed: true, signedIn: "unknown", models: [] });
    expect(status.warnings).toContain("Codex did not return its model catalog.");
    assertContract([], 0);
    await run.assertExit([0, 143]);
  });

  it("fails a killed turn and rejects the in-flight steer with redacted stderr", async () => {
    const run = replay("09-killed-turn");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await expect(session.steer(input("continue"))).rejects.toMatchObject({
      code: "provider",
      failure: { class: "transport_error" },
    });
    const seen = await events.done;
    expect(seen).toContainEqual(
      expect.objectContaining({ type: "session.updated", status: "error" }),
    );
    expect(seen).toContainEqual(
      expect.objectContaining({
        type: "turn.terminal",
        status: "failed",
        sessionReusable: false,
        failure: expect.objectContaining({
          class: "transport_error",
          message: expect.stringContaining("fatal transport failure"),
        }),
      }),
    );
    expect(JSON.stringify(seen)).not.toContain("sensitive-stderr");
    await session.close();
    assertContract(seen, 1);
    await run.assertExit([143]);
  });

  it("sends every supported permission preset and new model settings on successive turns", async () => {
    const run = replay("10-mode-presets");
    const session = await run.open({ model: { model: "gpt-6-luna" } });
    const events = watch(session);
    expect(session.capabilities.permissionModes).toEqual(["plan", "ask", "edits", "full"]);
    await expect(session.setMode("auto")).rejects.toMatchObject({ code: "unsupported" });
    const modes = ["plan", "ask", "edits", "full"] as const;
    for (const [index, mode] of modes.entries()) {
      await session.setMode(mode);
      if (mode === "full") await session.setModel({ model: "gpt-6.2-sol", effort: "high" });
      await start(session, mode);
      await events.until("turn.terminal", index + 1);
    }
    await session.close();
    assertContract(await events.done, modes.length);
    await run.assertExit([0]);
  });

  it("returns a JSON-RPC error and a notice for a credential refresh", async () => {
    const run = replay("credential-refresh");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await session.close();
    const seen = await events.done;
    expect(items(seen)).toContainEqual(
      expect.objectContaining({
        type: "notice",
        text: expect.stringContaining("does not handle credentials"),
      }),
    );
    expect(seen.some(({ type }) => type === "request.opened")).toBe(false);
    expect(JSON.stringify(seen)).not.toContain("private-account-id");
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("forwards an explicit answer to Codex's user input request", async () => {
    const run = replay("user-question");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    const [opened] = await events.until("request.opened");
    expect(opened?.request).toMatchObject({
      kind: "question",
      title: "Pick a color",
      questions: [
        {
          id: "color",
          prompt: "Which color?",
          choices: ["Blue"],
          multiSelect: false,
          allowFreeText: false,
        },
      ],
    });
    await session.respond(opened!.request.id, { type: "answers", answers: { color: "Blue" } });
    await events.until("turn.terminal");
    await session.close();
    const seen = await events.done;
    expect(seen.filter(({ type }) => type === "request.resolved")).toHaveLength(1);
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("routes a permission grant through approval and declines MCP elicitation", async () => {
    const run = replay("permissions-and-mcp");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    const [opened] = await events.until("request.opened");
    expect(opened?.request).toMatchObject({ kind: "approval", subject: "other" });
    await session.respond(opened!.request.id, { type: "option", optionId: "accept" });
    await events.until("turn.terminal");
    await session.close();
    const seen = await events.done;
    expect(items(seen)).toContainEqual(
      expect.objectContaining({ type: "notice", text: expect.stringContaining("MCP elicitation") }),
    );
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("looks up the reset time on a usage-limit failure", async () => {
    const run = replay("usage-limit");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    expect((await events.until("turn.terminal"))[0]).toMatchObject({
      status: "failed",
      sessionReusable: true,
      failure: { class: "usage_limit", retryable: true, resetsAt: "2026-12-05T17:28:47.000Z" },
    });
    await session.close();
    assertContract(await events.done, 1);
    await run.assertExit([0]);
  });

  it("merges partial quota updates and skips model-specific windows", async () => {
    const run = replay("pushed-quota");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await session.close();
    const seen = await events.done;
    const updates = seen.filter((event) => event.type === "quota.updated");
    expect(updates).toHaveLength(2);
    expect(updates[1]?.usage).toMatchObject({
      profileId: "codex-test",
      source: "live-event",
      readAt: NOW,
      windows: [
        { id: "five_hour", usedPercent: 99, resetsAt: "2026-12-05T17:28:47.000Z" },
        { id: "weekly", usedPercent: 49 },
      ],
    });
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("sends an image with the turn and steers the native active turn", async () => {
    const run = replay("steer");
    const session = await run.open();
    const events = watch(session);
    await session.startTurn({
      text: "test",
      attachments: [
        {
          id: "image",
          kind: "image",
          name: "test.png",
          path: `${CWD}test.png`,
          bytes: 4,
          mime: "image/png",
        },
      ],
    });
    await events.until("item.updated");
    await session.steer(input("continue"));
    await events.until("turn.terminal");
    await session.close();
    assertContract(await events.done, 1);
    await run.assertExit([0]);
  });

  it("closes a running turn, ends its events and permits concurrent close calls", async () => {
    const run = replay("close-running-turn");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("item.updated");
    await Promise.all([session.close(), session.close()]);
    const seen = await events.done;
    expect(seen).toContainEqual(
      expect.objectContaining({
        type: "turn.terminal",
        status: "interrupted",
        sessionReusable: false,
      }),
    );
    expect(seen.at(-1)).toMatchObject({ type: "session.updated", status: "stopped" });
    assertContract(seen, 1);
    await run.assertExit([0]);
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
    assertContract([], 0);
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
    assertContract([], 0);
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
    assertContract([], 0);
    await run.assertExit([0]);
  });
});
