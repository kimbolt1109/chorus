import { describe, expect, it, vi } from "vitest";

import { assertContract, items, replay, start, watch } from "./codexReplay.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

describe("Codex runtime requests", () => {
  it("offers nothing that outlasts a session whose folder is thrown away", async () => {
    const run = replay("04-command-approval");
    const session = await run.open({ mode: "ask", sessionGrantsOnly: true });
    const events = watch(session);
    await start(
      session,
      "Run exactly this shell command and then say done: echo hello > approved.txt",
    );
    const [opened] = await events.until("request.opened");
    expect(opened?.request).toMatchObject({ options: [{ id: "accept" }, { id: "cancel" }] });
    await session.respond(opened!.request.id, { type: "option", optionId: "accept" });
    await events.until("turn.terminal");
    await session.close();
    await run.assertExit([0]);
  });

  it("accepts command request id zero with the offered option and records the exit code", async () => {
    const run = replay("04-command-approval");
    const session = await run.open({ mode: "ask" });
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
      diff: expect.stringMatching(
        /^--- \/dev\/null\n\+\+\+ b\/.+hello\.txt\n@@ -0,0 \+1,1 @@\n\+hi\n$/,
      ),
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

  it("cancels a pending approval before emitting the interrupted terminal", async () => {
    const run = replay("07-interrupt-approval");
    const session = await run.open({ mode: "ask" });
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
});
