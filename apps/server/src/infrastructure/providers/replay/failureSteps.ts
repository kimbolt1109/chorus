import type { Failure } from "@chorus/core";

import type { StepContext, StepOutcome } from "./stepContext.js";

/** The failure a `usage_limit` step ends its turn with; the reset time is always known here. */
export function usageLimitFailure(resetsAt: string): Failure {
  return {
    class: "usage_limit",
    message: `Usage limit reached on the replay account. It resets at ${resetsAt}.`,
    code: "replay_usage_limit",
    retryable: true,
    resetsAt,
  };
}

/** Shows the failure as an error item, then ends the turn with it. */
export function failTurn(ctx: StepContext, failure: Failure): StepOutcome {
  ctx.ledger.publish({ type: "error", id: ctx.newId(), status: "failed", failure });
  return { kind: "failed", failure };
}
