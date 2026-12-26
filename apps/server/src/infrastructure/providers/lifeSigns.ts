import type { AdapterEvent } from "@chorus/core";

const INTERVAL_MS = 10_000;

/**
 * Reports that a CLI is busy with something it has nothing to show for yet, such as hidden thinking
 * or asking its model again. Note only what a stuck CLI would not send: never a ping.
 */
export class LifeSigns {
  private lastMs = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly emit: (event: AdapterEvent) => void,
    private readonly clock: () => string,
  ) {}

  note(): void {
    const nowMs = Date.parse(this.clock());
    if (nowMs - this.lastMs < INTERVAL_MS) return;
    this.lastMs = nowMs;
    this.emit({ type: "alive" });
  }
}
