import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AdapterEvent } from "@chorus/core";

import { runFileChange } from "./commandSteps.js";
import { ItemLedger } from "./itemLedger.js";
import { RequestRegistry } from "./requestRegistry.js";
import { createScheduler } from "./scheduler.js";
import type { StepContext } from "./stepContext.js";

const NOW = "2026-12-06T12:00:00.000Z";
const ESCAPE_NAME = "replay-plan-escape-probe.txt";

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "replay-command-steps-"));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
  rmSync(join(dirname(cwd), ESCAPE_NAME), { force: true });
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
    profileId: "replay",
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

  it("declines a path that escapes the workspace in plan mode instead of failing it", async () => {
    const events: AdapterEvent[] = [];
    const ctx = contextWith(new AbortController().signal, events, "plan");

    const outcome = await runFileChange(ctx, {
      type: "file_change",
      path: `../${ESCAPE_NAME}`,
      content: "escaped\n",
    });

    expect(outcome).toEqual({ kind: "continue" });
    expect(events).toEqual([
      {
        type: "item.updated",
        item: { type: "file_change", id: "item-1", status: "declined", changes: [] },
      },
      {
        type: "item.updated",
        item: {
          type: "notice",
          id: "item-2",
          status: "completed",
          level: "info",
          text: `Plan mode declined the file change: ../${ESCAPE_NAME}`,
        },
      },
    ]);
    expect(existsSync(join(dirname(cwd), ESCAPE_NAME))).toBe(false);
  });

  it("declines a file change inside the workspace in plan mode before checking the path", async () => {
    writeFileSync(join(cwd, "existing.txt"), "old\n");
    const events: AdapterEvent[] = [];
    const ctx = contextWith(new AbortController().signal, events, "plan");

    await runFileChange(ctx, { type: "file_change", path: "existing.txt", content: "new\n" });
    await runFileChange(ctx, { type: "file_change", path: "fresh.txt", content: "new\n" });

    const declined = events.flatMap((event) =>
      event.type === "item.updated" && event.item.type === "file_change"
        ? [[event.item.status, event.item.changes]]
        : [],
    );
    expect(declined).toEqual([
      ["declined", []],
      ["declined", []],
    ]);
    expect(readFileSync(join(cwd, "existing.txt"), "utf8")).toBe("old\n");
    expect(existsSync(join(cwd, "fresh.txt"))).toBe(false);
  });

  it("declines in plan mode without touching the filesystem even when cwd does not exist", async () => {
    const events: AdapterEvent[] = [];
    const ctx = {
      ...contextWith(new AbortController().signal, events, "plan"),
      cwd: join(cwd, "missing-workspace"),
    };

    const outcome = await runFileChange(ctx, {
      type: "file_change",
      path: "note.txt",
      content: "never\n",
    });

    expect(outcome).toEqual({ kind: "continue" });
    expect(events[0]).toEqual({
      type: "item.updated",
      item: { type: "file_change", id: "item-1", status: "declined", changes: [] },
    });
  });

  it("still fails a path that escapes the workspace when the mode allows writing", async () => {
    const events: AdapterEvent[] = [];
    const ctx = contextWith(new AbortController().signal, events, "auto");

    await runFileChange(ctx, {
      type: "file_change",
      path: `../${ESCAPE_NAME}`,
      content: "escaped\n",
    });

    expect(events[0]).toEqual({
      type: "item.updated",
      item: { type: "file_change", id: "item-1", status: "failed", changes: [] },
    });
    expect(existsSync(join(dirname(cwd), ESCAPE_NAME))).toBe(false);
  });
});
