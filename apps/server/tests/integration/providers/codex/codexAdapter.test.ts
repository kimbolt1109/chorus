import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  assertContract,
  CWD,
  input,
  items,
  NOW,
  replay,
  start,
  THREAD,
  watch,
} from "./codexReplay.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

describe("Codex app-server replay", () => {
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

  it("titles a viewed image with its path inside the session's folder", async () => {
    const run = replay("view-image");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await session.close();
    expect(items(await events.done)).toContainEqual(
      expect.objectContaining({ type: "tool_call", title: join("docs", "shot.png") }),
    );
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
          path: join(CWD, "test.png"),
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
});
