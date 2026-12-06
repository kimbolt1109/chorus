import { afterEach, describe, expect, it } from "vitest";

import { sessionContractViolations } from "@tests/support/sessionContract.js";

import { closeAndDrain, latestItems, openHarness, removeWorkspaces } from "./replayHarness.js";

afterEach(() => {
  removeWorkspaces();
});

describe("failing turns", () => {
  it("ends a scripted fail step as a failed turn with its failure and an error item", async () => {
    const harness = await openHarness({ mode: "auto" });
    await harness.session.startTurn({ text: "fail", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    expect(harness.tap.terminals()).toEqual([
      expect.objectContaining({
        status: "failed",
        sessionReusable: true,
        failure: expect.objectContaining({
          class: "provider_error",
          code: "replay_scripted_failure",
          retryable: false,
        }),
      }),
    ]);
    expect(latestItems(harness.tap.events).find((item) => item.type === "error")).toMatchObject({
      status: "failed",
      failure: { class: "provider_error" },
    });
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("ends a usage-limit step as a retryable usage_limit failure with the reset time", async () => {
    const harness = await openHarness({});
    await harness.session.startTurn({ text: "usage limit", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    expect(harness.tap.terminals()).toEqual([
      expect.objectContaining({
        status: "failed",
        failure: expect.objectContaining({
          class: "usage_limit",
          retryable: true,
          resetsAt: "2026-12-06T17:00:00.000Z",
        }),
      }),
    ]);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("keeps the session usable after a failed turn", async () => {
    const harness = await openHarness({});
    await harness.session.startTurn({ text: "usage limit", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await harness.session.startTurn({ text: "hello", attachments: [] });
    await harness.tap.waitForTerminals(2);
    await closeAndDrain(harness);

    const statuses = harness.tap
      .terminals()
      .map((event) => (event.type === "turn.terminal" ? event.status : null));
    expect(statuses).toEqual(["failed", "completed"]);
    expect(sessionContractViolations(harness.tap.events, { turns: 2 })).toEqual([]);
  });
});
