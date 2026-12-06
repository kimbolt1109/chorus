import type { TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { makeStepRig } from "@tests/support/stepRig.js";

import { runSubagent, streamMessage } from "./streamingSteps.js";

const SENTENCE = "one two three four five six seven eight";

function messageText(item: TurnItem): string | null {
  return item.type === "assistant_message" || item.type === "reasoning" ? item.text : null;
}

function isStreaming(item: TurnItem): boolean | null {
  return item.type === "assistant_message" || item.type === "reasoning" ? item.streaming : null;
}

describe("streamMessage", () => {
  it("grows one running snapshot per piece and ends with a final non-streaming snapshot", async () => {
    const rig = makeStepRig();

    const outcome = await streamMessage(rig.ctx, "assistant_message", SENTENCE);

    expect(outcome).toEqual({ kind: "continue" });
    const snapshots = rig.snapshots();
    expect(snapshots.length).toBeGreaterThan(2);
    expect(new Set(snapshots.map((item) => item.id))).toEqual(new Set(["item-1"]));
    expect(snapshots.map((item) => item.type)).toEqual(snapshots.map(() => "assistant_message"));
    const texts = snapshots.map((item) => messageText(item) ?? "");
    expect(texts[0]).toBe("");
    for (let index = 1; index < texts.length; index += 1) {
      expect(texts[index]?.startsWith(texts[index - 1] ?? "")).toBe(true);
      expect(texts[index]?.length).toBeGreaterThan(texts[index - 1]?.length ?? 0);
    }
    const running = snapshots.slice(0, -1);
    expect(running.map((item) => item.status)).toEqual(running.map(() => "running"));
    expect(running.map(isStreaming)).toEqual(running.map(() => true));
    expect(snapshots.at(-1)).toEqual({
      id: "item-1",
      type: "assistant_message",
      status: "completed",
      text: SENTENCE,
      streaming: false,
    });
  });

  it("streams a reasoning item when asked for reasoning", async () => {
    const rig = makeStepRig();

    await streamMessage(rig.ctx, "reasoning", SENTENCE);

    const snapshots = rig.snapshots();
    expect(snapshots.map((item) => item.type)).toEqual(snapshots.map(() => "reasoning"));
    expect(snapshots.at(-1)).toEqual({
      id: "item-1",
      type: "reasoning",
      status: "completed",
      text: SENTENCE,
      streaming: false,
    });
  });

  it("completes an empty message straight away with no text", async () => {
    const rig = makeStepRig();

    const outcome = await streamMessage(rig.ctx, "assistant_message", "");

    expect(outcome).toEqual({ kind: "continue" });
    expect(rig.snapshots()).toEqual([
      { id: "item-1", type: "assistant_message", status: "running", text: "", streaming: true },
      { id: "item-1", type: "assistant_message", status: "completed", text: "", streaming: false },
    ]);
  });

  it("points every snapshot at its parent item when one is given", async () => {
    const rig = makeStepRig();

    await streamMessage(rig.ctx, "assistant_message", SENTENCE, "parent-9");

    const snapshots = rig.snapshots();
    expect(snapshots.map((item) => item.parentItemId)).toEqual(snapshots.map(() => "parent-9"));
  });

  it("stops without a final snapshot when it is interrupted mid-stream", async () => {
    const rig = makeStepRig({
      onEvent: (event) => {
        if (event.type === "item.updated" && messageText(event.item)) rig.controller.abort();
      },
    });

    const outcome = await streamMessage(rig.ctx, "assistant_message", SENTENCE);

    expect(outcome).toEqual({ kind: "stopped" });
    const snapshots = rig.snapshots();
    expect(snapshots.some((item) => item.status === "completed")).toBe(false);
    const last = snapshots.at(-1);
    expect(last).toMatchObject({ status: "running", streaming: true });
    expect(last === undefined ? null : messageText(last)).not.toBe(SENTENCE);
  });
});

describe("runSubagent", () => {
  const STEP = {
    type: "subagent",
    name: "reviewer",
    description: "Reads the change",
    text: "Nothing blocking found.",
  } as const;

  it("streams the reply nested under a subagent that completes with the reply as its summary", async () => {
    const rig = makeStepRig();

    const outcome = await runSubagent(rig.ctx, STEP);

    expect(outcome).toEqual({ kind: "continue" });
    const snapshots = rig.snapshots();
    expect(snapshots[0]).toEqual({
      type: "subagent",
      id: "item-1",
      status: "running",
      name: "reviewer",
      description: "Reads the change",
    });
    const nested = snapshots.filter((item) => item.type === "assistant_message");
    expect(nested.length).toBeGreaterThan(1);
    expect(nested.map((item) => item.parentItemId)).toEqual(nested.map(() => "item-1"));
    expect(nested.at(-1)).toMatchObject({ status: "completed", text: STEP.text, streaming: false });
    expect(snapshots.at(-1)).toEqual({
      type: "subagent",
      id: "item-1",
      status: "completed",
      name: "reviewer",
      description: "Reads the change",
      summary: STEP.text,
    });
  });

  it("leaves the subagent running and reports the stop when interrupted during its reply", async () => {
    const rig = makeStepRig({
      onEvent: (event) => {
        if (event.type === "item.updated" && messageText(event.item)) rig.controller.abort();
      },
    });

    const outcome = await runSubagent(rig.ctx, STEP);

    expect(outcome).toEqual({ kind: "stopped" });
    const subagents = rig.snapshots().filter((item) => item.type === "subagent");
    expect(subagents.map((item) => item.status)).toEqual(["running"]);
  });
});
