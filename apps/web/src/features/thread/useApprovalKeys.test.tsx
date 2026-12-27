import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useShortcut } from "@/features/palette/useShortcut";

import { useApprovalKeys } from "./useApprovalKeys";

const allowOnce = vi.fn();
const allowAlways = vi.fn();

/** An answer is being typed to a question; then the question is gone and an approval is open. */
function Dock({ asking }: { asking: boolean }) {
  // The app around the dock always has shortcuts of its own.
  useShortcut("F9", () => undefined);
  useApprovalKeys(!asking, { allowOnce, allowAlways, rejectOnce: null });
  return asking ? <input aria-label="Your answer" /> : <p>Run a command</p>;
}

const press = (key: string, more: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more });

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  vi.useFakeTimers({ toFake: ["performance"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  allowOnce.mockReset();
  allowAlways.mockReset();
});

it("does not answer an approval with the rest of an answer to a question that has gone", () => {
  const { rerender } = render(<Dock asking />);
  act(() => screen.getByLabelText("Your answer").focus());
  press("o");
  rerender(<Dock asking={false} />);
  for (const key of "nly the yellow") {
    vi.advanceTimersByTime(150);
    press(key);
  }
  expect(allowOnce).not.toHaveBeenCalled();

  press("y", { altKey: true });
  expect(allowOnce).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(2_500);
  press("y");
  expect(allowOnce).toHaveBeenCalledTimes(2);
});

it("does not take a letter written with Option on a Mac for an answer", () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  const { rerender } = render(<Dock asking />);
  act(() => screen.getByLabelText("Your answer").focus());
  press("m");
  rerender(<Dock asking={false} />);
  const ring = () => press("\u00e5", { code: "KeyA", altKey: true });
  for (const type of [() => press("o"), () => press("g"), ring]) {
    vi.advanceTimersByTime(300);
    type();
  }
  expect(allowAlways).not.toHaveBeenCalled();
  vi.advanceTimersByTime(2_500);
  ring();
  expect(allowAlways).toHaveBeenCalledOnce();
});

it("answers an approval that follows on an answer sent with Enter", () => {
  const { rerender } = render(<Dock asking />);
  const answer = screen.getByLabelText<HTMLInputElement>("Your answer");
  act(() => answer.focus());
  fireEvent.input(answer, { target: { value: "docs" } });
  press("s");
  press("Enter");
  rerender(<Dock asking={false} />);
  vi.advanceTimersByTime(900);
  press("y");
  expect(allowOnce).toHaveBeenCalledOnce();
});
