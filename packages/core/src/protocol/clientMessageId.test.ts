import { describe, expect, it } from "vitest";

import { TurnItemSchema } from "../provider/turnItems.js";
import { RunSchema } from "../thread/threadModel.js";
import { RpcMethods } from "./rpc.js";

const SEND = { threadId: "t", text: "hello", attachments: [], delivery: "queue" };

describe("the id a client gives a message", () => {
  const { params } = RpcMethods["threads.send"];

  it("may be left out, as older clients do", () => {
    expect(params.parse(SEND)).toEqual(SEND);
  });

  it("has between 1 and 100 characters", () => {
    const withId = (clientMessageId: string) => params.safeParse({ ...SEND, clientMessageId });
    expect(withId("m-1").success).toBe(true);
    expect(withId("x".repeat(100)).success).toBe(true);
    expect(withId("").success).toBe(false);
    expect(withId("x".repeat(101)).success).toBe(false);
  });

  it("is kept with the run the message began, or with the message that joined one", () => {
    const run = {
      id: "r",
      threadId: "t",
      ordinal: 1,
      status: "queued",
      input: { text: "hello", attachments: [] },
      model: { model: "opus" },
      mode: "ask",
      checkpointRef: null,
      failure: null,
      tokens: null,
      queuedAt: "2026-12-27T00:00:00.000Z",
      startedAt: null,
      endedAt: null,
    };
    const message = {
      id: "i",
      type: "user_message",
      status: "completed",
      text: "hello",
      attachments: [],
    };
    for (const id of [{}, { clientMessageId: "m-1" }]) {
      expect(RunSchema.parse({ ...run, ...id })).toEqual({ ...run, ...id });
      expect(TurnItemSchema.parse({ ...message, ...id })).toEqual({ ...message, ...id });
    }
  });
});
