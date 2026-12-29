import { OUTPUT_TAIL_CHARS, type AdapterEvent, type TurnItem } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import { itemStreams, LiveOutputHub, outputKey } from "@/domain/streams/liveOutput.js";
import { StreamHub } from "@/domain/streams/streamHub.js";
import { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import { ParagraphBuffer, type StreamingMode } from "@/domain/threads/paragraphBuffer.js";
import {
  applyAdapterEvent,
  createActiveTurn,
  persistFlushedItem,
  settleActiveTurn,
  type ActiveTurn,
  type TurnEventContext,
} from "@/domain/threads/threadTurnEvents.js";
import { endAgentWork } from "@/domain/threads/unattendedTurns.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import { CodexItems } from "@/infrastructure/providers/codex/codexItems.js";
import { createStepClock } from "@tests/support/backends.js";
import { aRun, aThread } from "@tests/support/entities.js";
import { recordingLogger } from "@tests/support/loggers.js";

const DELTAS = 1_000;
const CHUNK = "thinking about the next step of the plan ";
/** Longer than what a live stream keeps. */
const VERY_LONG = 300_000;

/** Streamed deltas through the Codex adapter's items and the turn's event handling into SQLite. */
describe("streamed messages, reasoning and command output", () => {
  let store: Store;
  let liveOutput: LiveOutputHub;
  let context: TurnEventContext;
  let active: ActiveTurn;
  let items: CodexItems;
  let threadId: string;
  let mode: StreamingMode;

  beforeEach(() => {
    vi.useFakeTimers();
    mode = "paragraph";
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
        getMode: () => mode,
        onFlush: (runId, item) => persistFlushedItem(unitOfWork, threadId, runId, item),
        live: itemStreams(liveOutput, threadId),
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
  function follow(itemId: string) {
    let text = "";
    let received = 0;
    let ended = false;
    liveOutput.subscribe(outputKey(threadId, itemId), {
      write: (mode, chunk) => {
        text = mode === "replace" ? chunk : text + chunk;
        received += chunk.length;
      },
      end: () => {
        ended = true;
      },
    });
    return { text: () => text, received: () => received, ended: () => ended };
  }

  function stream(method: string, itemId: string, delta = CHUNK): void {
    for (let index = 0; index < DELTAS; index += 1) {
      items.update(method, { itemId, delta });
      vi.advanceTimersByTime(50);
    }
  }

  const startMessage = () =>
    items.update("item/started", { item: { id: "m1", type: "agentMessage" } });
  const endMessage = (text: string) =>
    items.update("item/completed", { item: { id: "m1", type: "agentMessage", text } });
  const charsWritten = (versions: readonly TurnItem[]) =>
    // Each saved version is written twice: the item row and the event.
    versions.reduce((sum, item) => sum + 2 * ("text" in item ? item.text.length : 0), 0);

  it("writes a message of 1,000 deltas in less than 5 times the final text", () => {
    const sentence = "A sentence of the reply.\n\n";
    const final = sentence.repeat(DELTAS + 1);
    startMessage();
    items.update("item/agentMessage/delta", { itemId: "m1", delta: sentence });
    const first = follow("m1");
    stream("item/agentMessage/delta", "m1", sentence);
    const late = follow("m1");
    expect(late.text()).toBe(final);
    expect(first.text()).toBe(final);
    expect(first.received()).toBe(final.length);
    endMessage(final);

    const versions = saved("m1");
    // The copies made every 30 seconds count too: they bound what a killed server can lose.
    expect(charsWritten(versions)).toBeLessThan(5 * final.length);
    expect(versions.at(-1)).toMatchObject({ status: "completed", text: final, streaming: false });
    expect(store.listItems([active.runId])[0]?.item).toEqual(versions.at(-1));
    expect(late.ended()).toBe(true);
  });

  it("keeps the newest text of a message when the turn is interrupted", () => {
    startMessage();
    stream("item/agentMessage/delta", "m1");
    const live = follow("m1");

    settleActiveTurn(context, active, { status: "interrupted", failure: null, tokens: null });

    expect(store.listItems([active.runId])[0]?.item).toMatchObject({
      status: "interrupted",
      streaming: false,
      text: CHUNK.repeat(DELTAS),
    });
    expect(live.ended()).toBe(true);
  });

  it("saves the whole of a message that is longer than its live stream keeps", () => {
    startMessage();
    const delta = "x".repeat(VERY_LONG / DELTAS - 1) + "\n";
    stream("item/agentMessage/delta", "m1", delta);
    const final = delta.repeat(DELTAS);
    expect(follow("m1").text()).toBe(final.slice(-OUTPUT_TAIL_CHARS));

    endMessage(final);

    expect(saved("m1").at(-1)).toMatchObject({ text: final, streaming: false });
  });

  it("neither saves nor streams a message before its end when replies come whole", () => {
    mode = "turn";
    startMessage();
    stream("item/agentMessage/delta", "m1", "A sentence of the reply.\n\n");
    expect(saved("m1")).toEqual([]);
    expect(liveOutput.isOpen(outputKey(threadId, "m1"))).toBe(false);

    endMessage("The reply.");
    expect(saved("m1")).toHaveLength(1);
  });

  it("goes on streaming what background agents write after the turn has ended", () => {
    const nested = (text: string): TurnItem => ({
      id: "a1",
      type: "assistant_message",
      status: "running",
      parentItemId: "agent",
      text,
      streaming: true,
    });
    applyAdapterEvent(context, active, { type: "item.updated", item: nested("One.\n\n") });
    const live = follow("a1");
    settleActiveTurn(context, active, {
      status: "completed",
      failure: null,
      tokens: null,
      keepRequests: true,
    });

    context.paragraphBuffer.push(active.runId, nested("One.\n\nTwo.\n\n"));
    expect(live.text()).toBe("One.\n\nTwo.\n\n");

    endAgentWork(context, new Set([active.runId]));
    expect(live.ended()).toBe(true);
    expect(store.listItems([active.runId])[0]?.item).toMatchObject({
      status: "interrupted",
      text: "One.\n\nTwo.\n\n",
    });
  });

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

  it("does not store the words of a turn again with every token count", () => {
    const asked = "a pasted log line\n".repeat(10_000);
    const run = store.getRun(active.runId)!;
    store.transaction((tx) => tx.putRun({ ...run, input: { text: asked, attachments: [] } }));

    for (let count = 1; count <= 100; count += 1) {
      const tokens = { inputTokens: count, outputTokens: 1 };
      applyAdapterEvent(context, active, { type: "tokens.updated", tokens });
    }

    const { events } = store.readEvents(`thread:${threadId}`, 0, {
      maxEvents: 100_000,
      maxBytes: Number.MAX_SAFE_INTEGER,
    });
    expect(JSON.stringify(events).length).toBeLessThan(asked.length);
    // Kept with the run all the same, for a server that is killed, and shown with the thread.
    expect(store.getRun(active.runId)?.tokens?.inputTokens).toBe(100);
    expect(events.at(-1)?.payload).toMatchObject({
      type: "thread.upserted",
      thread: { tokens: { inputTokens: 100 } },
    });
  });
});
