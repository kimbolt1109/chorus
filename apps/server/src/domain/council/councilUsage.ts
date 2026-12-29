import type { CouncilUsage } from "@chorus/core";

import type { CouncilTurnRunner } from "./councilPorts.js";

/**
 * Wraps a turn runner so that what each turn spent is recorded as it comes in: a total written at
 * the end would be lost by a restart in the middle.
 */
export function recordingUsage(
  inner: CouncilTurnRunner,
  record: (spent: CouncilUsage) => void,
): CouncilTurnRunner {
  return {
    canResume: (model) => inner.canResume?.(model) === true,
    async runTurn(request) {
      const result = await inner.runTurn(request);
      const spent = {
        inputTokens: countOf(result.inputTokens),
        outputTokens: countOf(result.outputTokens),
      };
      if (spent.inputTokens > 0 || spent.outputTokens > 0) record(spent);
      return result;
    },
  };
}

function countOf(tokens: number): number {
  return Number.isFinite(tokens) ? Math.max(0, tokens) : 0;
}
