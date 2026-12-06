import { FailureSchema, type Failure } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { makeStepRig } from "@tests/support/stepRig.js";

import { failTurn, usageLimitFailure } from "./failureSteps.js";

const RESETS_AT = "2026-12-06T17:00:00.000Z";

describe("usageLimitFailure", () => {
  it("is a retryable usage_limit failure that carries the reset time", () => {
    const failure = usageLimitFailure(RESETS_AT);

    expect(failure).toEqual({
      class: "usage_limit",
      message: `Usage limit reached on the replay account. It resets at ${RESETS_AT}.`,
      code: "replay_usage_limit",
      retryable: true,
      resetsAt: RESETS_AT,
    });
  });

  it("produces a failure the core schema accepts", () => {
    expect(FailureSchema.safeParse(usageLimitFailure(RESETS_AT)).success).toBe(true);
  });
});

describe("failTurn", () => {
  const FAILURE: Failure = {
    class: "provider_error",
    message: "Replay scripted failure.",
    code: "replay_scripted_failure",
    retryable: false,
  };

  it("shows the failure as a failed error item and ends the turn with it", () => {
    const rig = makeStepRig();

    const outcome = failTurn(rig.ctx, FAILURE);

    expect(outcome).toEqual({ kind: "failed", failure: FAILURE });
    expect(rig.snapshots()).toEqual([
      { type: "error", id: "item-1", status: "failed", failure: FAILURE },
    ]);
  });
});
