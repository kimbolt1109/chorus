import type { OrchestrationTopologySnapshot } from "@chorus/core";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RpcProvider } from "@/features/sync/RpcProvider";
import type { RpcClient } from "@/lib/rpc/createRpcClient";

import { TOPOLOGY_POLL_MS } from "./layersModel";
import { useTopology } from "./useTopology";

function reading(activeCount: number): OrchestrationTopologySnapshot {
  return {
    enabled: true,
    layers: [{ layer: "chief", label: "Chief of Staff", healthy: true, activeCount, detail: "" }],
    activeHandoffs: [],
    connectedConnectors: [],
  };
}

function fakeClient(call: (method: string) => Promise<unknown>) {
  const client = {
    state: "open",
    onStateChange: () => () => undefined,
    subscribe: () => () => undefined,
    setToken: () => undefined,
    close: () => undefined,
    call,
  };
  return client as unknown as RpcClient;
}

let hidden = false;

function setHidden(next: boolean) {
  hidden = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

function mount(call: ReturnType<typeof vi.fn>) {
  const client = fakeClient(call as unknown as (method: string) => Promise<unknown>);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <RpcProvider client={client}>{children}</RpcProvider>
  );
  return renderHook(() => useTopology(), { wrapper });
}

const topologyCalls = (call: ReturnType<typeof vi.fn>) =>
  call.mock.calls.filter(([method]) => method === "orchestration.topology").length;

beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "hidden");
});

describe("useTopology", () => {
  it("reads when the page opens and every three seconds after", async () => {
    const call = vi.fn(async () => reading(1));
    const { result } = mount(call);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(topologyCalls(call)).toBe(1);
    expect(result.current.topology?.layers[0]?.activeCount).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOPOLOGY_POLL_MS);
    });
    expect(topologyCalls(call)).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOPOLOGY_POLL_MS * 2);
    });
    expect(topologyCalls(call)).toBe(4);
  });

  it("stops reading while the document is hidden and reads at once when it shows again", async () => {
    const call = vi.fn(async () => reading(1));
    mount(call);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(topologyCalls(call)).toBe(1);

    act(() => setHidden(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOPOLOGY_POLL_MS * 5);
    });
    expect(topologyCalls(call)).toBe(1);

    await act(async () => {
      setHidden(false);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(topologyCalls(call)).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOPOLOGY_POLL_MS);
    });
    expect(topologyCalls(call)).toBe(3);
  });

  it("does not start a timer when it mounts in a hidden document", async () => {
    hidden = true;
    const call = vi.fn(async () => reading(1));
    mount(call);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOPOLOGY_POLL_MS * 3);
    });
    expect(topologyCalls(call)).toBe(1);
  });

  it("reads again on demand, which is how the switch refreshes the page", async () => {
    let active = 1;
    const call = vi.fn(async () => reading(active));
    const { result } = mount(call);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    active = 7;
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.topology?.layers[0]?.activeCount).toBe(7);
  });

  it("keeps the last good reading and reports the error when a read fails", async () => {
    let fail = false;
    const call = vi.fn(async () => {
      if (fail) throw new Error("The server went away.");
      return reading(3);
    });
    const { result } = mount(call);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fail = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOPOLOGY_POLL_MS);
    });
    expect(result.current.error).toBe("The server went away.");
    expect(result.current.topology?.layers[0]?.activeCount).toBe(3);

    fail = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOPOLOGY_POLL_MS);
    });
    expect(result.current.error).toBeNull();
  });

  it("stops its timer when the page closes", async () => {
    const call = vi.fn(async () => reading(1));
    const { unmount } = mount(call);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOPOLOGY_POLL_MS * 4);
    });
    expect(topologyCalls(call)).toBe(1);
  });
});
