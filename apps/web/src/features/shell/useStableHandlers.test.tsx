import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useStableHandlers } from "./useStableHandlers";

afterEach(cleanup);

it("keeps the functions it gives out, while each calls the newest one passed in", () => {
  const first = vi.fn();
  const second = vi.fn();
  const { result, rerender } = renderHook(
    ({ open }: { open(id: string): void }) => useStableHandlers({ open }),
    { initialProps: { open: first } },
  );
  const given = result.current;
  act(() => given.open("a"));
  rerender({ open: second });

  expect(result.current).toBe(given);
  act(() => given.open("b"));
  expect(first.mock.calls).toEqual([["a"]]);
  expect(second.mock.calls).toEqual([["b"]]);
});
