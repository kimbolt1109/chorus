import { describe, expect, it, vi } from "vitest";

import { items, replay, verifyEvents } from "./replaySession.js";

vi.setConfig({ testTimeout: 20_000 });

describe("Claude approvals and questions", () => {
  it("allows a write once and produces the file addition diff", async () => {
    const scenario = replay("approval-allowed", { controlIds: ["init-1"] });
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1, async (event) => {
      if (event.type !== "request.opened") return;
      expect(event.request).toMatchObject({
        kind: "approval",
        subject: "file_change",
        options: expect.arrayContaining([
          { id: "allow_always", kind: "allow_always", label: "Allow edits for this session" },
        ]),
      });
      await expect(session.respond("unknown", { type: "decline" })).rejects.toMatchObject({
        code: "validation",
      });
      await session.respond(event.request.id, { type: "option", optionId: "allow_once" });
      await expect(session.respond(event.request.id, { type: "decline" })).rejects.toMatchObject({
        code: "validation",
      });
    });
    expect(items(events)).toContainEqual(
      expect.objectContaining({
        type: "file_change",
        status: "completed",
        changes: [
          expect.objectContaining({ kind: "add", diff: expect.stringContaining("+hello") }),
        ],
      }),
    );
    expect(events.filter((event) => event.type === "request.resolved")).toMatchObject([
      { outcome: "answered" },
    ]);
  });

  it("reports the last assistant call's context and the full turn's token totals from the approval capture", async () => {
    const scenario = replay("approval-allowed", { controlIds: ["init-1"] });
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1, (event) =>
      event.type === "request.opened"
        ? session.respond(event.request.id, { type: "option", optionId: "allow_once" })
        : undefined,
    );
    const tokens = {
      inputTokens: 11152,
      outputTokens: 459,
      cachedInputTokens: 6607,
      contextTokens: 5242,
      contextWindow: 1_000_000,
    };
    expect(events).toContainEqual({ type: "tokens.updated", tokens });
    expect(events.at(-1)).toMatchObject({ type: "turn.terminal", tokens });
  });

  it("denies a write and marks the requested file change declined", async () => {
    const scenario = replay("approval-denied", { controlIds: ["init-1"] });
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1, (event) => {
      if (event.type === "request.opened")
        return session.respond(event.request.id, {
          type: "option",
          optionId: "reject_once",
          note: "Denied by the Chorus capture harness.",
        });
      return undefined;
    });
    expect(items(events)).toContainEqual(
      expect.objectContaining({ type: "file_change", status: "declined" }),
    );
    expect(events.filter((event) => event.type === "request.resolved")).toMatchObject([
      { outcome: "answered" },
    ]);
    expect(items(events)).toContainEqual(
      expect.objectContaining({ type: "assistant_message", text: "denied", status: "completed" }),
    );
  });

  it("passes suggested permission rules back for an always-allow decision", async () => {
    const scenario = replay("allow-always");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1, (event) => {
      if (event.type === "request.opened") {
        expect(event.request).toMatchObject({
          options: expect.arrayContaining([
            {
              id: "allow_always",
              kind: "allow_always",
              label: "Always allow Bash(node --version) in this project",
            },
          ]),
        });
        return session.respond(event.request.id, { type: "option", optionId: "allow_always" });
      }
      return undefined;
    });
    expect(items(events)).toContainEqual(
      expect.objectContaining({ type: "command", status: "completed" }),
    );
  });

  it("sends answer choices under the native question keys", async () => {
    const scenario = replay("answer-question");
    const session = await scenario.open();
    await scenario.send(session);
    const events = await verifyEvents(session, 1, (event) => {
      if (event.type !== "request.opened") return;
      expect(event.request).toMatchObject({
        kind: "question",
        questions: [
          { id: "Which color?", choices: ["Blue", "Red"], multiSelect: false },
          { id: "Which toppings?", choices: ["Olives", "Basil"], multiSelect: true },
        ],
      });
      return session.respond(event.request.id, {
        type: "answers",
        answers: { "Which color?": "Blue", "Which toppings?": "Olives, Basil" },
      });
    });
    expect(events.filter((event) => event.type === "request.resolved")).toMatchObject([
      { outcome: "answered" },
    ]);
  });
});
