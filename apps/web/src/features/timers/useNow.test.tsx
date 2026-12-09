import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useNow } from "./useNow";

function Clock({ active = true }: { active?: boolean }) {
  return <output>{useNow(1_000, active)}</output>;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useNow", () => {
  it("re-reads the time every interval", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    render(<Clock />);
    expect(screen.getByRole("status").textContent).toBe("1000000");
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByRole("status").textContent).toBe("1003000");
  });

  it("clears its interval on unmount", () => {
    vi.useFakeTimers();
    const view = render(<Clock />);
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not tick while inactive", () => {
    vi.useFakeTimers();
    render(<Clock active={false} />);
    expect(vi.getTimerCount()).toBe(0);
  });
});
