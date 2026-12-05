import type { AdapterEvent, ItemStatus, TurnItem } from "@chorus/core";

const SETTLED: ReadonlySet<ItemStatus> = new Set([
  "completed",
  "failed",
  "declined",
  "interrupted",
]);

export interface ContractOptions {
  /** How many turns the scenario started; each must end with exactly one turn.terminal. */
  turns: number;
  /** Item ids allowed to stay unsettled at a terminal (background subagents that outlive a turn). */
  backgroundItemIds?: ReadonlySet<string>;
}

/**
 * Checks the ProviderSession contract (packages/core/src/provider/providerPort.ts) over the
 * events one session emitted. Returns human-readable violations; empty means the contract held.
 */
export function sessionContractViolations(
  events: readonly AdapterEvent[],
  options: ContractOptions,
): string[] {
  const violations: string[] = [];
  const background = options.backgroundItemIds ?? new Set<string>();
  let terminals = 0;
  let openRequests = new Set<string>();
  let latestItems = new Map<string, TurnItem>();

  events.forEach((event, index) => {
    switch (event.type) {
      case "turn.started":
        openRequests = new Set();
        latestItems = new Map();
        break;
      case "item.updated":
        latestItems.set(event.item.id, event.item);
        break;
      case "request.opened":
        openRequests.add(event.request.id);
        break;
      case "request.resolved":
        openRequests.delete(event.requestId);
        break;
      case "turn.terminal": {
        terminals += 1;
        for (const requestId of openRequests) {
          violations.push(`event ${index}: turn ended with request "${requestId}" still open`);
        }
        for (const item of latestItems.values()) {
          if (background.has(item.id)) continue;
          if (!SETTLED.has(item.status)) {
            violations.push(
              `event ${index}: turn ended with ${item.type} "${item.id}" still ${item.status}`,
            );
          }
          if ((item.type === "assistant_message" || item.type === "reasoning") && item.streaming) {
            violations.push(
              `event ${index}: turn ended with ${item.type} "${item.id}" still streaming`,
            );
          }
        }
        if (event.status === "failed" && event.failure === undefined) {
          violations.push(`event ${index}: failed turn.terminal has no failure`);
        }
        openRequests = new Set();
        latestItems = new Map();
        break;
      }
      default:
        break;
    }
  });

  if (terminals !== options.turns) {
    violations.push(`expected ${options.turns} turn.terminal event(s), saw ${terminals}`);
  }
  return violations;
}

/**
 * Reads a session's events until `stop` returns true for an event (inclusive) or the stream ends.
 * Rejects after `timeoutMs` so a hung adapter fails the test instead of hanging it.
 */
export async function collectEvents(
  events: AsyncIterable<AdapterEvent>,
  stop: (event: AdapterEvent, seen: readonly AdapterEvent[]) => boolean,
  timeoutMs: number,
): Promise<AdapterEvent[]> {
  const seen: AdapterEvent[] = [];
  const iterator = events[Symbol.asyncIterator]();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0)
      throw new Error(`timed out after ${timeoutMs} ms; last events: ${describeTail(seen)}`);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), remaining);
    });
    const next = await Promise.race([iterator.next(), timeout]);
    clearTimeout(timer);
    if (next === "timeout")
      throw new Error(`timed out after ${timeoutMs} ms; last events: ${describeTail(seen)}`);
    if (next.done === true) return seen;
    seen.push(next.value);
    if (stop(next.value, seen)) return seen;
  }
}

function describeTail(seen: readonly AdapterEvent[]): string {
  return seen
    .slice(-5)
    .map((event) => event.type)
    .join(", ");
}
