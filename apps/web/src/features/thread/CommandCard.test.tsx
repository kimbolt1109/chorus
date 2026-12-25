import { OUTPUT_TAIL_CHARS, type TurnItem } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { RpcContext } from "@/features/sync/useRpc";
import type { RpcClient, SubscriptionHandlers } from "@/lib/rpc/createRpcClient";

import { CommandCard } from "./CommandCard";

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
});
