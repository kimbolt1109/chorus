import { OUTPUT_TAIL_CHARS, type TurnItem } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { RpcContext } from "@/features/sync/useRpc";
import type { RpcClient, SubscriptionHandlers } from "@/lib/rpc/createRpcClient";

import { CommandCard } from "./CommandCard";
import { FollowStreamContext } from "./useFollowStream";

afterEach(cleanup);

const running: Extract<TurnItem, { type: "command" }> = {
  id: "c1",
  type: "command",
  status: "running",
  command: "pnpm test",
  outputTruncated: false,
};

describe("CommandCard live output", () => {
  it("keeps only the newest output of a chatty command", () => {
    let output: SubscriptionHandlers["output"];
    const client = {
      subscribe: (_topic: unknown, handlers: SubscriptionHandlers) => {
        output = handlers.output;
        return () => undefined;
      },
    } as unknown as RpcClient;
    render(
      <RpcContext.Provider value={{ client, stores: {} as never }}>
        <CommandCard item={running} threadId="t1" />
      </RpcContext.Provider>,
    );
    act(() => output?.("append", "a".repeat(OUTPUT_TAIL_CHARS)));
    act(() => output?.("append", "END"));
    const text = screen.getByLabelText("Command output").textContent ?? "";
    expect(text).toHaveLength(OUTPUT_TAIL_CHARS);
    expect(text.endsWith("aEND")).toBe(true);
  });

  it("asks the transcript to keep following each time the live output grows", () => {
    let output: SubscriptionHandlers["output"];
    const client = {
      subscribe: (_topic: unknown, handlers: SubscriptionHandlers) => {
        output = handlers.output;
        return () => undefined;
      },
    } as unknown as RpcClient;
    const seen: (string | null | undefined)[] = [];
    const follow = () => seen.push(document.querySelector(".cmdcard__out")?.textContent);
    render(
      <RpcContext.Provider value={{ client, stores: {} as never }}>
        <FollowStreamContext.Provider value={follow}>
          <CommandCard item={running} threadId="t1" />
        </FollowStreamContext.Provider>
      </RpcContext.Provider>,
    );

    act(() => output?.("append", "one "));
    act(() => output?.("append", "two"));

    expect(seen).toEqual(["", "one ", "one two"]);
  });

  it("leaves the transcript alone for a command that has ended", () => {
    let calls = 0;
    render(
      <FollowStreamContext.Provider value={() => (calls += 1)}>
        <CommandCard item={{ ...running, status: "completed", outputPreview: "done" }} />
      </FollowStreamContext.Provider>,
    );

    expect(calls).toBe(0);
  });
});
