import type { TurnInput } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aRun } from "@tests/support/entities.js";

import { firstMessageOf, originMarks, repeatsInput, userMessage } from "./userMessages.js";

const INPUT: TurnInput = {
  text: "look at this",
  attachments: [
    { id: "a", kind: "image", name: "a.png", mime: "image/png", path: "C:/files/a.png", bytes: 1 },
  ],
};

describe("messages of the owner that are kept as items", () => {
  it("hold the words and the attachments", () => {
    expect(userMessage("steer-1", INPUT)).toMatchObject({
      id: "steer-1",
      type: "user_message",
      status: "completed",
      ...INPUT,
    });
  });

  it("keep who wrote them and the id their client gave them, where there is one", () => {
    const from = { fromOwner: true, clientMessageId: "m-1" };
    expect(userMessage("steer-1", INPUT, from)).toMatchObject(from);
    expect(originMarks({ fromOwner: false })).toEqual({});
    expect(originMarks(undefined)).toEqual({});
  });

  it("tell a turn's own input from what was said during the turn", () => {
    const run = aRun({ input: INPUT });
    expect(repeatsInput(run, firstMessageOf(run.id, INPUT))).toBe(true);
    expect(repeatsInput(run, userMessage("steer-1", { text: "no, that", attachments: [] }))).toBe(
      false,
    );
    // Codex sends the input back as an item of its own.
    expect(repeatsInput(run, userMessage("codex-1", INPUT))).toBe(true);
  });
});
