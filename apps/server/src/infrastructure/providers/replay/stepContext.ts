import type { AdapterEvent, Failure, PermissionMode } from "@chorus/core";

import type { ItemLedger } from "./itemLedger.js";
import type { RequestRegistry } from "./requestRegistry.js";
import type { Scheduler } from "./scheduler.js";

/** `continue` moves on, `stopped` means the turn was interrupted, `failed` ends it with a Failure. */
export type StepOutcome =
  { kind: "continue" } | { kind: "stopped" } | { kind: "failed"; failure: Failure };

/** Everything one scripted step may touch while a turn plays. */
export interface StepContext {
  readonly profileId: string;
  readonly signal: AbortSignal;
  readonly cwd: string;
  readonly mode: PermissionMode;
  readonly scheduler: Scheduler;
  readonly requests: RequestRegistry;
  /** Command texts and file paths the user allowed for the rest of the session. */
  readonly remembered: Set<string>;
  readonly ledger: ItemLedger;
  readonly emit: (event: AdapterEvent) => void;
  readonly newId: () => string;
  readonly clock: () => string;
}
