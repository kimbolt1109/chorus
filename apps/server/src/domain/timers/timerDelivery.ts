import { ValidationError, type TimerDelivery as DeliveryResult } from "@chorus/core";

import type { TeamServicePort } from "@/domain/teams/teamPorts.js";
import type { TerminalServicePort } from "@/domain/terminals/terminalPort.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import type { MessageDispatcherPort } from "./timerModel.js";

/**
 * A target handle names where a timer's text goes. Chorus's own targets are `<kind>:<id>`; a
 * handle of a Windows console starts with `universal:` (the composite terminal adapter's own
 * scheme); every other handle is an Orca terminal's, kept exactly as Orca gave it.
 */
const CHORUS_KINDS = ["thread", "team", "chorus_terminal"] as const;
const CONSOLE_HANDLE_PREFIX = "universal:";

export type DeliveryTarget =
  | { kind: "thread"; id: string }
  | { kind: "team"; id: string }
  | { kind: "chorus_terminal"; id: string }
  | { kind: "orca_terminal"; handle: string }
  | { kind: "console"; handle: string };

export function chorusTargetHandle(kind: (typeof CHORUS_KINDS)[number], id: string): string {
  return `${kind}:${id}`;
}

export function parseTargetHandle(handle: string): DeliveryTarget {
  if (handle.trim() === "") {
    throw new ValidationError("a timer target needs a handle");
  }
  for (const kind of CHORUS_KINDS) {
    const prefix = `${kind}:`;
    if (!handle.startsWith(prefix)) continue;
    const id = handle.slice(prefix.length);
    if (id === "") {
      throw new ValidationError(`timer target "${handle}" has no id after "${prefix}"`);
    }
    return { kind, id };
  }
  return handle.startsWith(CONSOLE_HANDLE_PREFIX)
    ? { kind: "console", handle }
    : { kind: "orca_terminal", handle };
}

export interface TimerDeliveryDeps {
  threads: Pick<ThreadServicePort, "send">;
  teams: Pick<TeamServicePort, "post">;
  terminals: Pick<TerminalServicePort, "input">;
  /** The composite terminal adapter: Orca terminals and other Windows consoles. */
  consoles: MessageDispatcherPort;
}

/**
 * Sends a timer's text to its targets. It also serves as the engine's dispatcher, so a timer that
 * fires and one sent now or retried go through the same routing.
 */
export class TimerDeliveryRouter implements MessageDispatcherPort {
  constructor(private readonly deps: TimerDeliveryDeps) {}

  async deliver(target: DeliveryTarget, message: string): Promise<void> {
    switch (target.kind) {
      case "thread":
        // A normal turn: it waits for a running turn to finish instead of cutting it off. Only who
        // may write can set a timer, so the words are the owner's own.
        await this.deps.threads.send(
          { threadId: target.id, text: message, attachments: [], delivery: "queue" },
          { fromOwner: true },
        );
        return;
      case "team":
        await this.deps.teams.post({ runId: target.id, to: "all", text: message });
        return;
      case "chorus_terminal":
        this.deps.terminals.input({ terminalId: target.id, data: `${message}\r` });
        return;
      case "orca_terminal":
      case "console":
        await this.deps.consoles.sendMessage(target.handle, message);
        return;
    }
  }

  async sendMessage(handle: string, message: string): Promise<void> {
    await this.deliver(parseTargetHandle(handle), message);
  }

  /** One result per target; one target failing never stops the others. */
  async deliverEach(handles: readonly string[], message: string): Promise<DeliveryResult[]> {
    return Promise.all(
      handles.map(async (handle): Promise<DeliveryResult> => {
        try {
          await this.sendMessage(handle, message);
          return { handle, status: "sent", error: null };
        } catch (error) {
          return {
            handle,
            status: "failed",
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }),
    );
  }
}

/** All sent is `sent`, some is `partial`, none is `failed`; the error lists every failed target. */
export function summarizeDeliveries(deliveries: readonly DeliveryResult[]): {
  state: "sent" | "partial" | "failed";
  error: string | null;
} {
  const sent = deliveries.filter((delivery) => delivery.status === "sent").length;
  const failures = deliveries.filter((delivery) => delivery.status === "failed");
  return {
    state: sent === deliveries.length ? "sent" : sent > 0 ? "partial" : "failed",
    error:
      failures.length === 0
        ? null
        : failures.map((f) => `${f.handle}: ${f.error ?? "unknown error"}`).join("; "),
  };
}

/** The results of a retry replace those of the same target; the others are kept as they were. */
export function mergeDeliveries(
  targets: readonly string[],
  prior: readonly DeliveryResult[],
  fresh: readonly DeliveryResult[],
): DeliveryResult[] {
  const freshByHandle = new Map(fresh.map((delivery) => [delivery.handle, delivery]));
  const priorByHandle = new Map(prior.map((delivery) => [delivery.handle, delivery]));
  return targets.flatMap((handle) => {
    const delivery = freshByHandle.get(handle) ?? priorByHandle.get(handle);
    return delivery === undefined ? [] : [delivery];
  });
}
