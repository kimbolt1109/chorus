import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RpcClient } from "@/lib/rpc/createRpcClient";

import { RpcProvider } from "./RpcProvider";
import { useWriteAccess } from "./useWriteAccess";

let isHidden = false;
Object.defineProperty(document, "hidden", { configurable: true, get: () => isHidden });

afterEach(() => {
  cleanup();
  isHidden = false;
});

function show(hidden: boolean): void {
  isHidden = hidden;
  document.dispatchEvent(new Event("visibilitychange"));
}

function mount(first: { isNeeded: boolean; moment?: unknown }) {
  const server = { mayWrite: true };
  const call = vi.fn(async () => ({ filesystemWrite: server.mayWrite }));
  const client = {
    state: "open",
    onStateChange: () => () => undefined,
    call,
  } as unknown as RpcClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <RpcProvider client={client}>{children}</RpcProvider>
  );
  const hook = renderHook(({ isNeeded, moment }) => useWriteAccess(isNeeded, moment), {
    initialProps: first,
    wrapper,
  });
  return { ...hook, server, call };
}

describe("useWriteAccess", () => {
  it("says no until the server has said yes, and asks nothing where it is not needed", async () => {
    const { result } = mount({ isNeeded: true });
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));

    const other = mount({ isNeeded: false });
    expect(other.result.current).toBe(false);
    expect(other.call).not.toHaveBeenCalled();
  });

  it("asks again when the owner comes back to the page", async () => {
    const { result, server, call } = mount({ isNeeded: true });
    await waitFor(() => expect(result.current).toBe(true));
    server.mayWrite = false;
    act(() => show(true));
    expect(call).toHaveBeenCalledTimes(1);
    act(() => show(false));
    await waitFor(() => expect(result.current).toBe(false));
  });

  it("asks again at a moment the caller names, and keeps the answer until the next one", async () => {
    const { result, rerender, server, call } = mount({ isNeeded: true, moment: null });
    await waitFor(() => expect(result.current).toBe(true));
    server.mayWrite = false;
    rerender({ isNeeded: true, moment: "a dialog" });
    expect(result.current).toBe(true);
    await waitFor(() => expect(result.current).toBe(false));
    expect(call).toHaveBeenCalledTimes(2);
  });
});
