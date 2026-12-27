import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useShortcut } from "./useShortcut";

const decide = vi.fn();
const look = vi.fn();
let pass: (ms: number) => void;

function Page({ writing, disabled = false }: { writing: boolean; disabled?: boolean }) {
  useShortcut("A", decide, { decides: true });
  useShortcut("L", look);
  return (
    <>
      {writing && <textarea aria-label="Note" disabled={disabled} />}
      <button>Elsewhere</button>
    </>
  );
}

const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });

/** A page whose note field has the focus and then goes away. */
function loseTheField() {
  const { rerender } = render(<Page writing />);
  act(() => screen.getByLabelText("Note").focus());
  press("s");
  rerender(<Page writing={false} />);
  return rerender;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
  pass = (ms) => void vi.advanceTimersByTime(ms);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("a key meant for a text field that has just gone", () => {
  it("decides nothing for as long as the owner goes on typing", () => {
    loseTheField();
    for (const key of "stand and") {
      pass(300);
      press(key);
    }
    expect(decide).not.toHaveBeenCalled();
    pass(2_500);
    press("a");
    expect(decide).toHaveBeenCalledOnce();
  });

  it("still reaches a shortcut that decides nothing", () => {
    loseTheField();
    press("l");
    expect(look).toHaveBeenCalledOnce();
  });

  it("is a decision again after a click or once the focus is somewhere else", () => {
    loseTheField();
    fireEvent.pointerDown(document.body);
    press("a");
    expect(decide).toHaveBeenCalledTimes(1);
    cleanup();

    loseTheField();
    act(() => screen.getByRole("button").focus());
    press("a");
    expect(decide).toHaveBeenCalledTimes(2);
  });

  it("decides nothing when the field was switched off instead of taken away", () => {
    const { rerender } = render(<Page writing />);
    act(() => screen.getByLabelText("Note").focus());
    press("s");
    rerender(<Page writing disabled />);
    pass(300);
    fireEvent.keyDown(document.body, { key: "a" });
    expect(decide).not.toHaveBeenCalled();
  });

  it("is an ordinary shortcut where nobody was writing", () => {
    render(<Page writing={false} />);
    press("a");
    expect(decide).toHaveBeenCalledOnce();
  });
});
