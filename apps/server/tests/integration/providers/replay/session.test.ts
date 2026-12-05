import { afterEach, describe, expect, it } from "vitest";

import { sessionContractViolations } from "@tests/support/sessionContract.js";

import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";

import { closeAndDrain, latestItems, openHarness, removeWorkspaces } from "./replayHarness.js";

afterEach(() => {
  removeWorkspaces();
});

const PAUSED_REPLY: ReplayScenario = {
  id: "paused",
  title: "Paused reply",
  match: "^paused$",
  steps: [
    { type: "text", text: "first part of the answer goes here and keeps streaming for a while" },
    { type: "text", text: "second part" },
  ],
};

const SHORT_REPLY: ReplayScenario = {
  id: "custom-show",
  title: "Custom show",
  match: "show me everything",
  steps: [{ type: "text", text: "custom reply only" }],
};

const DELAY_ONLY: ReplayScenario = {
  id: "delay-only",
  title: "Delay only",
  match: "^pause$",
  steps: [{ type: "delay", ms: 50 }],
};

describe("steering, concurrency and models", () => {
  it("steers a running turn: the answer plays after the current steps", async () => {
    const harness = await openHarness({
      adapter: { stepDelayMs: 20, scenarios: [PAUSED_REPLY] },
    });
    await harness.session.startTurn({ text: "paused", attachments: [] });
    await harness.tap.waitForEvent(
      (event) =>
        event.type === "item.updated" &&
        event.item.type === "assistant_message" &&
        event.item.text !== "",
    );
    await harness.session.steer({ text: "also check the docs", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    const texts = latestItems(harness.tap.events).flatMap((item) =>
      item.type === "assistant_message" ? [item.text] : [],
    );
    expect(texts).toContain("second part");
    expect(texts).toContain("Noted, I will take this into account: also check the docs");
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("refuses to steer when no turn is running", async () => {
    const harness = await openHarness({});
    await expect(
      harness.session.steer({ text: "anyone there?", attachments: [] }),
    ).rejects.toMatchObject({ code: "conflict" });
    await closeAndDrain(harness);
  });

  it("refuses a second turn while one is running and accepts one after it ends", async () => {
    const harness = await openHarness({
      adapter: { stepDelayMs: 20, scenarios: [PAUSED_REPLY] },
    });
    await harness.session.startTurn({ text: "paused", attachments: [] });
    await expect(
      harness.session.startTurn({ text: "hello", attachments: [] }),
    ).rejects.toMatchObject({ code: "conflict" });

    await harness.session.interrupt();
    await harness.session.startTurn({ text: "hello", attachments: [] });
    await harness.tap.waitForTerminals(2);
    await closeAndDrain(harness);

    expect(harness.tap.terminals()).toEqual([
      expect.objectContaining({ status: "interrupted" }),
      expect.objectContaining({ status: "completed" }),
    ]);
    expect(sessionContractViolations(harness.tap.events, { turns: 2 })).toEqual([]);
  });

  it("rejects image attachments because the replay model accepts no images", async () => {
    const harness = await openHarness({});
    await expect(
      harness.session.startTurn({
        text: "look at this",
        attachments: [
          {
            id: "att-1",
            kind: "image",
            name: "shot.png",
            mime: "image/png",
            path: "/tmp/shot.png",
            bytes: 10,
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "unsupported" });
    await closeAndDrain(harness);
  });

  it("rejects a model the replay provider does not offer", async () => {
    const harness = await openHarness({});
    await expect(harness.session.setModel({ model: "gpt-unknown" })).rejects.toMatchObject({
      code: "validation",
    });
    await closeAndDrain(harness);
  });

  it("stretches delay steps by four for replay-slow", async () => {
    const harness = await openHarness({
      model: "replay-slow",
      adapter: { stepDelayMs: 1, scenarios: [DELAY_ONLY] },
    });
    const started = Date.now();
    await harness.session.startTurn({ text: "pause", attachments: [] });
    await harness.tap.waitForTerminals(1);
    const elapsed = Date.now() - started;
    await closeAndDrain(harness);

    expect(elapsed).toBeGreaterThanOrEqual(180);
  });

  it("tries custom scenarios before the built-in ones", async () => {
    const harness = await openHarness({ adapter: { scenarios: [SHORT_REPLY] } });
    await harness.session.startTurn({ text: "show me everything", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    const types = new Set(latestItems(harness.tap.events).map((item) => item.type));
    expect(types).toEqual(new Set(["assistant_message"]));
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });
});
