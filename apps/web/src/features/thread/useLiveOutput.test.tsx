import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcContext } from "@/features/sync/useRpc";
import type { RpcClient, SubscriptionHandlers } from "@/lib/rpc/createRpcClient";

import { useLiveOutput } from "./useLiveOutput";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** An output stream a test can feed by hand, with a clock it moves by hand. */
function liveRig() {
  vi.useFakeTimers();
  let output: SubscriptionHandlers["output"];
  const client = {
    subscribe: (_topic: unknown, handlers: SubscriptionHandlers) => {
      output = handlers.output;
      return () => undefined;
    },
  } as unknown as RpcClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <RpcContext.Provider value={{ client, stores: {} as never }}>{children}</RpcContext.Provider>
  );
  let renders = 0;
  const view = renderHook(
    (running: boolean) => {
      renders += 1;
      return useLiveOutput("t1", "i1", running);
    },
    { wrapper, initialProps: true },
  );
  return {
    view,
    send: (mode: "replace" | "append", text: string) => act(() => output?.(mode, text)),
    pass: (ms: number) => act(() => vi.advanceTimersByTime(ms)),
    renders: () => renders,
  };
}

describe("useLiveOutput", () => {
  it("draws a burst of chunks once and loses none of them", () => {
    const rig = liveRig();
    const before = rig.renders();
    const lines = Array.from({ length: 100 }, (_, index) => `line ${index}\n`);
    for (const line of lines) rig.send("append", line);
    expect(rig.renders()).toBe(before);

    rig.pass(100);

    expect(rig.renders()).toBe(before + 1);
    expect(rig.view.result.current).toBe(lines.join(""));
  });

  it("draws again for the chunks of the next tenth of a second", () => {
    const rig = liveRig();
    rig.send("append", "one ");
    rig.pass(100);
    rig.send("append", "two ");
    rig.pass(99);
    expect(rig.view.result.current).toBe("one ");
    rig.pass(1);
    expect(rig.view.result.current).toBe("one two ");
  });

  it("starts over when the stream replaces its text", () => {
    const rig = liveRig();
    rig.send("append", "old");
    rig.send("replace", "new");
    rig.pass(100);
    expect(rig.view.result.current).toBe("new");
  });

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
