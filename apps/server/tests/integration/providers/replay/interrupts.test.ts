import { afterEach, describe, expect, it } from "vitest";

import { ConflictError } from "@chorus/core";

import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { sessionContractViolations } from "@tests/support/sessionContract.js";

import {
  closeAndDrain,
  latestItems,
  openHarness,
  removeWorkspaces,
  requestsOpened,
} from "./replayHarness.js";

afterEach(() => {
  removeWorkspaces();
});

const LONG_WORDS = Array.from({ length: 60 }, (_, index) => `word${index}`).join(" ");

const LONG_REPLY: ReplayScenario = {
  id: "long",
  title: "Long reply",
  match: "^long$",
  steps: [
    { type: "text", text: LONG_WORDS },
    { type: "text", text: "this must never be written" },
  ],
};

const COMMAND: ReplayScenario = {
  id: "command",
  title: "Command",
  match: "^command$",
  steps: [{ type: "command", command: "pnpm test", output: "ok\n", exitCode: 0 }],
};

describe("interrupting and closing a turn", () => {
  it("interrupts streamed text and settles the message as interrupted", async () => {
    const harness = await openHarness({
      adapter: { stepDelayMs: 30, scenarios: [LONG_REPLY] },
    });
    await harness.session.startTurn({ text: "long", attachments: [] });
    await harness.tap.waitForEvent(
      (event) =>
        event.type === "item.updated" &&
        event.item.type === "assistant_message" &&
        event.item.text !== "",
    );
    await harness.session.interrupt();
    await closeAndDrain(harness);

    expect(harness.tap.terminals()).toEqual([
      { type: "turn.terminal", status: "interrupted", sessionReusable: true },
    ]);
    const message = latestItems(harness.tap.events).find(
      (item) => item.type === "assistant_message",
    );
    expect(message).toMatchObject({ status: "interrupted", streaming: false });
    expect(
      latestItems(harness.tap.events).some(
        (item) => item.type === "assistant_message" && item.text.includes("never"),
      ),
    ).toBe(false);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("cancels an approval that is pending when the turn is interrupted", async () => {
    const harness = await openHarness({ mode: "ask", adapter: { scenarios: [COMMAND] } });
    await harness.session.startTurn({ text: "command", attachments: [] });
    const opened = await harness.tap.waitForEvent((event) => event.type === "request.opened");
    if (opened.type !== "request.opened") throw new Error("expected request.opened");
    const requestId = opened.request.id;

    await harness.session.interrupt();
    await expect(
      harness.session.respond(requestId, { type: "option", optionId: "allow_once" }),
    ).rejects.toMatchObject({ code: "validation" });
    await closeAndDrain(harness);

    expect(harness.tap.events.filter((event) => event.type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId, outcome: "cancelled" },
    ]);
    expect(latestItems(harness.tap.events).find((item) => item.type === "command")).toMatchObject({
      status: "interrupted",
    });
    expect(harness.tap.terminals()).toEqual([
      { type: "turn.terminal", status: "interrupted", sessionReusable: true },
    ]);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("refuses steering once the turn is being interrupted and never plays the reply", async () => {
    const harness = await openHarness({
      adapter: { stepDelayMs: 30, scenarios: [LONG_REPLY] },
    });
    await harness.session.startTurn({ text: "long", attachments: [] });
    await harness.tap.waitForEvent(
      (event) =>
        event.type === "item.updated" &&
        event.item.type === "assistant_message" &&
        event.item.text !== "",
    );

    const interrupting = harness.session.interrupt();
    const caught: unknown = await harness.session.steer({ text: "too late", attachments: [] }).then(
      () => null,
      (error: unknown) => error,
    );

    expect(caught).toBeInstanceOf(ConflictError);
    expect(caught).toMatchObject({
      code: "conflict",
      message: "turn is being interrupted",
    });
    await interrupting;
    await closeAndDrain(harness);

    expect(
      latestItems(harness.tap.events).some(
        (item) => item.type === "assistant_message" && item.text.includes("too late"),
      ),
    ).toBe(false);
    expect(harness.tap.terminals()).toEqual([
      { type: "turn.terminal", status: "interrupted", sessionReusable: true },
    ]);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("settles a running turn as interrupted and ends the event stream on close", async () => {
    const harness = await openHarness({
      adapter: { stepDelayMs: 30, scenarios: [LONG_REPLY] },
    });
    await harness.session.startTurn({ text: "long", attachments: [] });
    await harness.tap.waitForEvent((event) => event.type === "item.updated");
    await closeAndDrain(harness);
    await harness.tap.finished;

    const kinds = harness.tap.events.map((event) => event.type);
    expect(kinds.slice(-3)).toEqual(["item.updated", "turn.terminal", "session.updated"]);
    expect(harness.tap.terminals()).toHaveLength(1);
    expect(harness.tap.terminals()[0]).toMatchObject({ status: "interrupted" });
    expect(requestsOpened(harness.tap.events)).toEqual([]);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("treats a second close as a no-op and refuses turns afterwards", async () => {
    const harness = await openHarness({});
    await Promise.all([harness.session.close(), harness.session.close()]);
    await closeAndDrain(harness);
    await harness.tap.finished;

    await expect(
      harness.session.startTurn({ text: "hello", attachments: [] }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(harness.tap.events.filter((event) => event.type === "session.updated")).toEqual([
      expect.objectContaining({ status: "ready" }),
      expect.objectContaining({ status: "stopped" }),
    ]);
  });

  it("does nothing when interrupted while idle", async () => {
    const harness = await openHarness({});
    await harness.session.interrupt();
    await closeAndDrain(harness);
    await harness.tap.finished;

    expect(harness.tap.terminals()).toEqual([]);
  });
});

const QUESTION_THEN_TEXT: ReplayScenario = {
  id: "question-then-text",
  title: "Question then text",
  match: "^question$",
  steps: [
    {
      type: "question",
      title: "Where should it go?",
      questions: [
        {
          id: "where",
          prompt: "Pick a target",
          choices: ["docs", "src"],
          multiSelect: false,
          allowFreeText: false,
        },
      ],
    },
    { type: "text", text: "continued after the question" },
  ],
};

describe("closing a turn while a request is open", () => {
  it("cancels a pending approval and settles its command when close is called", async () => {
    const harness = await openHarness({ mode: "ask", adapter: { scenarios: [COMMAND] } });
    await harness.session.startTurn({ text: "command", attachments: [] });
    const opened = await harness.tap.waitForEvent((event) => event.type === "request.opened");
    if (opened.type !== "request.opened") throw new Error("expected request.opened");

    await closeAndDrain(harness);

    expect(harness.tap.events.filter((event) => event.type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId: opened.request.id, outcome: "cancelled" },
    ]);
    expect(latestItems(harness.tap.events).find((item) => item.type === "command")).toMatchObject({
      status: "interrupted",
    });
    expect(harness.tap.terminals()).toEqual([
      { type: "turn.terminal", status: "interrupted", sessionReusable: true },
    ]);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("cancels a pending question, settles its marker and never plays the steps after it", async () => {
    const harness = await openHarness({
      mode: "ask",
      adapter: { scenarios: [QUESTION_THEN_TEXT] },
    });
    await harness.session.startTurn({ text: "question", attachments: [] });
    const opened = await harness.tap.waitForEvent((event) => event.type === "request.opened");
    if (opened.type !== "request.opened") throw new Error("expected request.opened");

    await closeAndDrain(harness);

    expect(harness.tap.events.filter((event) => event.type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId: opened.request.id, outcome: "cancelled" },
    ]);
    expect(latestItems(harness.tap.events).find((item) => item.type === "request")).toMatchObject({
      status: "interrupted",
    });
    expect(
      latestItems(harness.tap.events).some(
        (item) => item.type === "assistant_message" && item.text.includes("continued"),
      ),
    ).toBe(false);
    expect(harness.tap.terminals()).toEqual([
      { type: "turn.terminal", status: "interrupted", sessionReusable: true },
    ]);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });
});
