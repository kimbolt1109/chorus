import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { items, replay, verifyEvents } from "./replaySession.js";

vi.setConfig({ testTimeout: 20_000 });

describe("Claude turns", () => {
  it("streams a plain turn using one message id and reports tokens in the terminal", async () => {
    const scenario = replay("plain-question");
    const session = await scenario.open();
    expect(session.nativeSessionId()).toBeNull();
    await scenario.send(session);
    const events = await verifyEvents(session, 1);
    const messages = items(events).filter((item) => item.type === "assistant_message");
    expect(messages).toContainEqual(expect.objectContaining({ text: "pong", streaming: true }));
    expect(messages.at(-1)).toMatchObject({ text: "pong", streaming: false, status: "completed" });
    expect(new Set(messages.map(({ id }) => id)).size).toBe(1);
    const tokens = events.find((event) => event.type === "tokens.updated")?.tokens;
    expect(tokens).toMatchObject({ contextWindow: 1_000_000, outputTokens: expect.any(Number) });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "turn.terminal", status: "completed", tokens }),
    );
    expect(session.nativeSessionId()).toBe("f211337e-c8df-45cb-ae1e-7df9d3872fef");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "session.updated",
        nativeSessionId: session.nativeSessionId(),
        cliVersion: "2.1.337",
      }),
    );
  });

  it("maps a Bash result to the running command's output preview and exit code", async () => {
    const scenario = replay("command-output");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1);
    expect(items(events).filter((item) => item.type === "command")).toMatchObject([
      { id: "tool_command", status: "running", command: "node --version" },
      { id: "tool_command", status: "completed", exitCode: 0, outputPreview: "v24.17.0\n" },
    ]);
  });

  it("titles a file read with its path inside the session's folder", async () => {
    const scenario = replay("read-file");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1);
    const reads = items(events).filter((item) => item.type === "tool_call");
    expect(reads.at(-1)).toMatchObject({
      status: "completed",
      title: `${join("docs", "notes.md")} lines 1-20`,
    });
  });

  it("reads the exit code from a failed Bash tool result with no numeric exit metadata", async () => {
    const scenario = replay("command-exit-code");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1);
    expect(
      items(events)
        .filter((item) => item.type === "command")
        .at(-1),
    ).toMatchObject({
      id: "tool_command",
      status: "failed",
      exitCode: 17,
      outputPreview: "Exit code 17\ninterface Login { password: string; }",
    });
  });

  it("publishes the quota report in the stream as percentages", async () => {
    const scenario = replay("plain-question");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1);
    expect(events.find((event) => event.type === "quota.updated")).toMatchObject({
      usage: {
        source: "live-event",
        windows: expect.arrayContaining([
          expect.objectContaining({ id: "five_hour", usedPercent: 20 }),
          expect.objectContaining({ id: "seven_day", usedPercent: 82 }),
        ]),
      },
    });
  });

  it("resumes the same native session and maps the CLI's permission denial", async () => {
    const id = "49cde240-72a3-42ff-9865-50edcd3a87d9";
    const scenario = replay("resume-session-no-prompt-tool", {
      extraArgv: ["--permission-mode", "default", "--resume", id],
    });
    const session = await scenario.open({ resume: { nativeSessionId: id, fork: false } });
    await scenario.send(session);
    let terminals = 0;
    const events = await verifyEvents(session, 2, (event) => {
      if (event.type === "turn.terminal" && ++terminals === 1) return scenario.send(session, 1);
      return undefined;
    });
    expect(session.nativeSessionId()).toBe(id);
    expect(items(events)).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        text: "allowed.txt",
        status: "completed",
      }),
    );
    expect(items(events)).toContainEqual(
      expect.objectContaining({ type: "file_change", status: "declined" }),
    );
  });

  it("forks the parent session and starts the new session at the selected effort", async () => {
    const parent = "49cde240-72a3-42ff-9865-50edcd3a87d9";
    const scenario = replay("fork-session-effort-no-replay", {
      extraArgv: [
        "--effort",
        "low",
        "--permission-mode",
        "default",
        "--resume",
        parent,
        "--fork-session",
      ],
    });
    const session = await scenario.open({
      model: { model: "haiku", effort: "low" },
      resume: { nativeSessionId: parent, fork: true },
    });
    await scenario.send(session);
    const events = await verifyEvents(session, 1, (event) => {
      if (event.type === "request.opened")
        return session.respond(event.request.id, { type: "option", optionId: "allow_once" });
      return undefined;
    });
    expect(session.nativeSessionId()).toBeTruthy();
    expect(session.nativeSessionId()).not.toBe(parent);
    expect(items(events)).toContainEqual(
      expect.objectContaining({ type: "assistant_message", text: "forked", status: "completed" }),
    );
  });

  it("maps a background subagent, forwarded text, and its wake-up turn", async () => {
    const scenario = replay("subagent-agent-tool");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 2);
    expect(events.filter((event) => event.type === "background.updated")).toEqual([
      { type: "background.updated", pendingCount: 1 },
      { type: "background.updated", pendingCount: 0 },
    ]);
    const started = events.filter((event) => event.type === "turn.started");
    expect(started.map((event) => event.unprompted ?? false)).toEqual([false, true]);
    const agent = items(events).find(
      (item) => item.type === "subagent" && item.status === "completed" && item.summary === "pong",
    );
    expect(agent).toBeDefined();
    expect(items(events)).toContainEqual(
      expect.objectContaining({ type: "assistant_message", parentItemId: agent?.id, text: "pong" }),
    );
    expect(items(events)).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        text: "subagent said pong",
        status: "completed",
      }),
    );
    expect(events.filter((event) => event.type === "turn.started")).toHaveLength(2);
  });

  it("starts and completes a distinct run on the captured background init without another prompt", async () => {
    const scenario = replay("subagent-agent-tool");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 2);
    expect(
      events.filter((event) => event.type === "turn.started" || event.type === "turn.terminal"),
    ).toMatchObject([
      { type: "turn.started", nativeTurnId: undefined },
      { type: "turn.terminal", status: "completed" },
      { type: "turn.started", nativeTurnId: "c65f9c02-8571-4333-a474-db802b1a3acd" },
      { type: "turn.terminal", status: "completed" },
    ]);
  });

  it("reports captured subagent usage in turn totals and main-loop context in both turns", async () => {
    const scenario = replay("subagent-agent-tool");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 2);
    const tokens = [
      {
        inputTokens: 17005,
        outputTokens: 410,
        cachedInputTokens: 5843,
        contextTokens: 6289,
        contextWindow: 1_000_000,
      },
      {
        inputTokens: 6872,
        outputTokens: 8,
        cachedInputTokens: 6287,
        contextTokens: 6872,
        contextWindow: 1_000_000,
      },
    ];
    expect(
      events.filter((event) => event.type === "tokens.updated").map((event) => event.tokens),
    ).toEqual(tokens);
    expect(
      events.filter((event) => event.type === "turn.terminal").map((event) => event.tokens),
    ).toEqual(tokens);
  });

  it("uses the captured control requests for mode and model switching", async () => {
    const scenario = replay("switch-model-mode", {
      controlIds: [
        "probe-initialize",
        "probe-set_permission_mode:acceptEdits",
        "probe-set_model:sonnet",
        "probe-apply_flag_settings",
      ],
    });
    const session = await scenario.open();
    expect(session.capabilities).toMatchObject({
      supportsModeSwitch: true,
      supportsModelSwitch: true,
      supportsSteer: false,
    });
    await expect(session.setMode("full")).rejects.toMatchObject({
      code: "conflict",
      message: "full access needs a session started in full access; reopen it",
    });
    await session.setMode("edits");
    await session.setModel({ model: "sonnet", effort: "low" });
    await expect(session.steer({ text: "Extra prompt", attachments: [] })).rejects.toMatchObject({
      code: "unsupported",
    });
    await session.close();
    await verifyEvents(session, 0, undefined, true);
  });

  it("defers a requested model and effort change until the next turn", async () => {
    const scenario = replay("deferred-model-switch", {
      controlIds: ["synthetic-initialize", "synthetic-set-model", "synthetic-effort"],
    });
    const session = await scenario.open();
    await scenario.send(session);
    let finished = 0;
    const events = await verifyEvents(session, 2, async (event) => {
      if (event.type === "request.opened") {
        await session.setModel({ model: "sonnet", effort: "high" });
        await session.respond(event.request.id, { type: "option", optionId: "allow_once" });
      }
      if (event.type === "turn.terminal" && ++finished === 1) await scenario.send(session, 1);
    });
    expect(scenario.logger.warn).toHaveBeenCalledWith(
      "Claude CLI is outside the researched 2.1 version series",
      { version: "2.2.0" },
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "session.updated",
        model: "claude-sonnet-5-5",
        status: "running",
      }),
    );
  });
});
