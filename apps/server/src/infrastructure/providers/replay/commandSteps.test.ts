import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AdapterEvent } from "@chorus/core";

import { runFileChange } from "./commandSteps.js";
import { ItemLedger } from "./itemLedger.js";
import { RequestRegistry } from "./requestRegistry.js";
import { createScheduler } from "./scheduler.js";
import type { StepContext } from "./stepContext.js";

const NOW = "2026-12-06T12:00:00.000Z";

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "replay-command-steps-"));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

function contextWith(
  signal: AbortSignal,
  events: AdapterEvent[],
  mode: StepContext["mode"],
): StepContext {
  const emit = (event: AdapterEvent): void => {
    events.push(event);
  };
  let next = 0;
  return {
    signal,
    cwd,
    mode,
    scheduler: createScheduler({ stepDelayMs: 0, speedFactor: 1 }),
    requests: new RequestRegistry(emit),
    remembered: new Set(),
    ledger: new ItemLedger(emit),
    emit,
    newId: () => {
      next += 1;
      return `item-${next}`;
    },
    clock: () => NOW,
  };
}

/** Resolves once the step has opened an approval, yielding to the event loop between checks. */
async function untilRequestOpened(events: readonly AdapterEvent[]): Promise<void> {
  for (let turn = 0; turn < 1000; turn += 1) {
    if (events.some((event) => event.type === "request.opened")) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("the file change never opened an approval");
}

describe("runFileChange", () => {
  it("publishes nothing when interrupted while the workspace path is being checked", async () => {
    const controller = new AbortController();
    const events: AdapterEvent[] = [];
    const run = runFileChange(contextWith(controller.signal, events, "ask"), {
      type: "file_change",
      path: "new.txt",
      content: "x\n",
    });

    controller.abort();

    await expect(run).resolves.toEqual({ kind: "stopped" });
    expect(events).toEqual([]);
  });

  it("opens an approval in ask mode and writes the file once it is allowed", async () => {
    const events: AdapterEvent[] = [];
    const ctx = contextWith(new AbortController().signal, events, "ask");
    const run = runFileChange(ctx, { type: "file_change", path: "approved.txt", content: "ok\n" });

    await untilRequestOpened(events);
    const requestId = events.flatMap((event) =>
      event.type === "request.opened" ? [event.request.id] : [],
    )[0];
    if (requestId === undefined) throw new Error("expected an opened request");
    ctx.requests.respond(requestId, { type: "option", optionId: "allow_once" });

    await expect(run).resolves.toEqual({ kind: "continue" });
    expect(readFileSync(join(cwd, "approved.txt"), "utf8")).toBe("ok\n");
  });
});
