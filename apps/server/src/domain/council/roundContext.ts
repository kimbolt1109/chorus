import type { Council, CouncilEvent } from "@chorus/core";

import type { CouncilTurnRunner } from "./councilPorts.js";
import type { MutableTokenUsage } from "./councilTurns.js";

/** What one phase of a running council works with. */
export interface RoundContext {
  readonly councilId: string;
  readonly turnRunner: CouncilTurnRunner;
  readonly signal: AbortSignal;
  readonly usage: MutableTokenUsage;
  readonly isCancelled: () => boolean;
  readonly clock: () => string;
  readonly emit: (event: CouncilEvent) => void;
  readonly getCouncil: () => Council;
}
