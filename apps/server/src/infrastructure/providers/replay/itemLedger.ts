import type { AdapterEvent, ItemStatus, TurnItem } from "@chorus/core";

const SETTLED: ReadonlySet<ItemStatus> = new Set<ItemStatus>([
  "completed",
  "failed",
  "declined",
  "interrupted",
]);

export function isSettled(item: TurnItem): boolean {
  return SETTLED.has(item.status);
}

/** Final snapshot of an unsettled item: streaming text stops, the status records how it ended. */
export function settleItem(item: TurnItem, status: "interrupted" | "failed"): TurnItem {
  const settled: TurnItem = { ...item, status };
  if (settled.type === "assistant_message" || settled.type === "reasoning") {
    return { ...settled, streaming: false };
  }
  return settled;
}

/** Keeps the latest snapshot of every item in a turn and emits each update as item.updated. */
export class ItemLedger {
  private readonly latest = new Map<string, TurnItem>();
  private readonly emit: (event: AdapterEvent) => void;

  constructor(emit: (event: AdapterEvent) => void) {
    this.emit = emit;
  }

  publish(item: TurnItem): void {
    this.latest.set(item.id, item);
    this.emit({ type: "item.updated", item });
  }

  settleOpen(status: "interrupted" | "failed"): void {
    for (const item of [...this.latest.values()]) {
      if (!isSettled(item)) this.publish(settleItem(item, status));
    }
  }
}
