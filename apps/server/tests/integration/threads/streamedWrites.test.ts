import type { AdapterEvent, TurnItem } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import { LiveOutputHub, outputKey } from "@/domain/streams/liveOutput.js";
import { StreamHub } from "@/domain/streams/streamHub.js";
import { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import { ParagraphBuffer } from "@/domain/threads/paragraphBuffer.js";
import {
  applyAdapterEvent,
  createActiveTurn,
  persistFlushedItem,
  settleActiveTurn,
  type ActiveTurn,
  type TurnEventContext,
} from "@/domain/threads/threadTurnEvents.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import { CodexItems } from "@/infrastructure/providers/codex/codexItems.js";
import { createStepClock } from "@tests/support/backends.js";
import { aRun, aThread } from "@tests/support/entities.js";
import { recordingLogger } from "@tests/support/loggers.js";

const DELTAS = 1_000;
const CHUNK = "thinking about the next step of the plan ";

/** Streamed deltas through the Codex adapter's items and the turn's event handling into SQLite. */
describe("streamed reasoning and command output", () => {
  let store: Store;
  let liveOutput: LiveOutputHub;
  let context: TurnEventContext;
  let active: ActiveTurn;
  let items: CodexItems;
  let threadId: string;

  beforeEach(() => {
    vi.useFakeTimers();
    store = openSqliteStore({ path: ":memory:", clock: createStepClock() });
    const thread = aThread({ status: "running" });
    const run = aRun({ threadId: thread.id, status: "running" });
    threadId = thread.id;
    store.transaction((tx) => {
      tx.putThread(thread);
      tx.putRun(run);
    });
    const unitOfWork = new UnitOfWork(
      store,
      new StreamHub({ store, snapshot: () => null, limits: { maxEvents: 1, maxBytes: 1 } }),
    );
    liveOutput = new LiveOutputHub();
    context = {
      threadId,
      sessionProfileId: "codex",
      store,
      unitOfWork,
      liveOutput,
      providers: {
        getEntry: () => undefined,
        noteTurnSettled: () => undefined,
      } as unknown as TurnEventContext["providers"],
      paragraphBuffer: new ParagraphBuffer({
        getMode: () => "paragraph",
        onFlush: (runId, item) => persistFlushedItem(unitOfWork, threadId, runId, item),
      }),
      clock: createStepClock(),
      logger: recordingLogger().logger,
      getQueuedCount: () => 0,
    };
    active = createActiveTurn(run.id, thread.model, thread.mode);
    let ids = 0;
    items = new CodexItems(
      (event: AdapterEvent) => void applyAdapterEvent(context, active, event),
      () => `made-${(ids += 1)}`,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    store.close();
  });

  /** Every saved version of the item, as the event log recorded them. */
  function saved(itemId: string): TurnItem[] {
    const { events } = store.readEvents(`thread:${threadId}`, 0, {
      maxEvents: 100_000,
      maxBytes: Number.MAX_SAFE_INTEGER,
    });
    return events.flatMap(({ payload }) => {
      const event = payload as { type: string; item?: TurnItem };
      return event.type === "item.upserted" && event.item?.id === itemId ? [event.item] : [];
    });
  }

  /** The text a late subscriber and its following chunks add up to. */
  function follow(itemId: string): { text: () => string; ended: () => boolean } {
    let text = "";
    let ended = false;
    liveOutput.subscribe(outputKey(threadId, itemId), {
      write: (mode, chunk) => {
        text = mode === "replace" ? chunk : text + chunk;
      },
      end: () => {
        ended = true;
      },
    });
    return { text: () => text, ended: () => ended };
  }

  function stream(method: string, itemId: string): void {
    for (let index = 0; index < DELTAS; index += 1) {
      items.update(method, { itemId, delta: CHUNK });
      vi.advanceTimersByTime(50);
    }
  }

  it("writes 1,000 reasoning deltas in less than 3 times the final text", () => {
    items.update("item/started", { item: { id: "r1", type: "reasoning" } });
    const live = follow("r1");

    stream("item/reasoning/textDelta", "r1");
    const final = CHUNK.repeat(DELTAS);
    expect(live.text()).toBe(final);
    items.update("item/completed", { item: { id: "r1", type: "reasoning" } });

    const versions = saved("r1");
    const written = versions.reduce(
      (sum, item) => sum + (item.type === "reasoning" ? item.text.length : 0),
      0,
    );
    // Each saved version is written twice: the item row and the event.
    expect(written * 2).toBeLessThan(3 * final.length);
    expect(versions.at(-1)).toMatchObject({ status: "completed", text: final, streaming: false });
    expect(store.listItems([active.runId])[0]?.item).toEqual(versions.at(-1));
    expect(live.ended()).toBe(true);
  });

  it("keeps the newest reasoning text when the turn is interrupted", () => {
    items.update("item/started", { item: { id: "r1", type: "reasoning" } });
    stream("item/reasoning/textDelta", "r1");
    const live = follow("r1");

    settleActiveTurn(context, active, { status: "interrupted", failure: null, tokens: null });

    expect(store.listItems([active.runId])[0]?.item).toMatchObject({
      status: "interrupted",
      streaming: false,
      text: CHUNK.repeat(DELTAS),
    });
    expect(live.ended()).toBe(true);
  });

  it("saves a running command a handful of times while its output streams live", () => {
    items.update("item/started", {
      item: { id: "c1", type: "commandExecution", command: "pnpm test" },
    });
    const live = follow("c1");

    stream("item/commandExecution/outputDelta", "c1");
    const output = CHUNK.repeat(DELTAS);
    expect(live.text()).toBe(output);
    items.update("item/completed", {
      item: { id: "c1", type: "commandExecution", command: "pnpm test", exitCode: 0 },
    });

    const versions = saved("c1");
    expect(versions.length).toBeLessThan(10);
    expect(versions.at(-1)).toMatchObject({
      status: "completed",
      exitCode: 0,
      outputPreview: output.slice(-16_384),
      outputTruncated: true,
    });
    expect(live.ended()).toBe(true);
  });

  it("streams the preview of a command that reports no deltas", () => {
    const running = (outputPreview: string): AdapterEvent => ({
      type: "item.updated",
      item: {
        id: "acp-1",
        type: "command",
        status: "running",
        command: "ls",
        outputPreview,
        outputTruncated: false,
      },
    });
    applyAdapterEvent(context, active, running(""));
    const live = follow("acp-1");

    applyAdapterEvent(context, active, running("one\n"));
    applyAdapterEvent(context, active, running("one\ntwo\n"));
    expect(live.text()).toBe("one\ntwo\n");
    applyAdapterEvent(context, active, running("rewritten\n"));

    expect(live.text()).toBe("rewritten\n");
  });
});
