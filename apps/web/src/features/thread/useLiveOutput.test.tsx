import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { RpcContext } from "@/features/sync/useRpc";
import type { RpcClient, SubscriptionHandlers } from "@/lib/rpc/createRpcClient";

import { useLiveOutput } from "./useLiveOutput";

afterEach(cleanup);

describe("useLiveOutput", () => {
  it("listens only while the item runs, and keeps the text afterwards", () => {
    let output: SubscriptionHandlers["output"];
    let subscriptions = 0;
    const client = {
      subscribe: (_topic: unknown, handlers: SubscriptionHandlers) => {
        subscriptions += 1;
        output = handlers.output;
        return () => (subscriptions -= 1);
      },
    } as unknown as RpcClient;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <RpcContext.Provider value={{ client, stores: {} as never }}>{children}</RpcContext.Provider>
    );
    const view = renderHook((running: boolean) => useLiveOutput("t1", "i1", running), {
      wrapper,
      initialProps: true,
    });
    expect(view.result.current).toBeNull();

    act(() => output?.("replace", "one "));
    act(() => output?.("append", "two"));
    view.rerender(false);

    expect(view.result.current).toBe("one two");
    expect(subscriptions).toBe(0);
  });
});
