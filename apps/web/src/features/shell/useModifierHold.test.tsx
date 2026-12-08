import { act, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useModifierHold } from "./useModifierHold";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useModifierHold", () => {
  it("reveals after Ctrl is held alone and hides again on release", () => {
    const { result } = renderHook(() => useModifierHold(300));
    fireEvent.keyDown(window, { key: "Control" });
    act(() => vi.advanceTimersByTime(299));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);

    fireEvent.keyUp(window, { key: "Control" });
    expect(result.current).toBe(false);
  });

  it("stays hidden when the modifier is part of a chord", () => {
    const { result } = renderHook(() => useModifierHold(300));
    fireEvent.keyDown(window, { key: "Meta" });
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current).toBe(false);
  });

  it("hides when the window loses focus mid-hold", () => {
    const { result } = renderHook(() => useModifierHold(300));
    fireEvent.keyDown(window, { key: "Control" });
    act(() => vi.advanceTimersByTime(300));
    expect(result.current).toBe(true);
    fireEvent.blur(window);
    expect(result.current).toBe(false);
  });
});
