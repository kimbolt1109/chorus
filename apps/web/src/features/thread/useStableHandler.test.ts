import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useStableHandler } from "./useStableHandler";

afterEach(cleanup);

it("keeps one identity and runs the newest handler", () => {
  const first = vi.fn();
  const second = vi.fn();
  const view = renderHook((handler: (value: string) => void) => useStableHandler(handler), {
    initialProps: first,
  });
  const stable = view.result.current;
  view.rerender(second);

  expect(view.result.current).toBe(stable);
  stable("x");
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledWith("x");
});
