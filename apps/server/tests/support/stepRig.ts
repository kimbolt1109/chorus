import { tmpdir } from "node:os";

import type { AdapterEvent, PermissionMode, TurnItem } from "@chorus/core";

import { ItemLedger } from "@/infrastructure/providers/replay/itemLedger.js";
import { RequestRegistry } from "@/infrastructure/providers/replay/requestRegistry.js";
import { createScheduler, type Scheduler } from "@/infrastructure/providers/replay/scheduler.js";
import type { StepContext } from "@/infrastructure/providers/replay/stepContext.js";

export const STEP_RIG_NOW = "2026-12-06T12:00:00.000Z";

export interface StepRigOptions {
  cwd?: string;
  mode?: PermissionMode;
  /** Defaults to an instant scheduler (no step delay, normal speed). */
  scheduler?: Scheduler;
  /** Abort it to interrupt the step under test. */
  controller?: AbortController;
  /** Called with each event right after it is recorded, e.g. to interrupt at a precise moment. */
  onEvent?: (event: AdapterEvent) => void;
}

export interface StepRig {
  ctx: StepContext;
  controller: AbortController;
  events: AdapterEvent[];
  /** Every item snapshot the step published, in order. */
  snapshots(): TurnItem[];
}

/** A step context that records what a scripted step emits, with ids `item-1`, `item-2`, ... */
export function makeStepRig(options: StepRigOptions = {}): StepRig {
  const controller = options.controller ?? new AbortController();
  const events: AdapterEvent[] = [];
  const emit = (event: AdapterEvent): void => {
    events.push(event);
    options.onEvent?.(event);
  };
  let next = 0;
  const ctx: StepContext = {
    profileId: "replay",
    signal: controller.signal,
    cwd: options.cwd ?? tmpdir(),
    mode: options.mode ?? "auto",
    scheduler: options.scheduler ?? createScheduler({ stepDelayMs: 0, speedFactor: 1 }),
    requests: new RequestRegistry(emit),
    remembered: new Set(),
    ledger: new ItemLedger(emit),
    emit,
    newId: () => {
      next += 1;
      return `item-${next}`;
    },
    clock: () => STEP_RIG_NOW,
  };
  return {
    ctx,
    controller,
    events,
    snapshots: () => events.flatMap((event) => (event.type === "item.updated" ? [event.item] : [])),
  };
}
