import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { KeyboardEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useShortcut } from "./useShortcut";

const decide = vi.fn();
const look = vi.fn();
let pass: (ms: number) => void;

function Page({
  writing,
  disabled = false,
  deciding = true,
}: {
  writing: boolean;
  disabled?: boolean;
  deciding?: boolean;
}) {
  useShortcut("A", decide, { decides: true, enabled: deciding });
  useShortcut("Mod+Enter", decide, { decides: true, enabled: deciding });
  useShortcut("L", look);
  return (
    <>
      {writing && <textarea aria-label="Note" disabled={disabled} />}
      <button>Elsewhere</button>
    </>
  );
}

const press = (key: string, more: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more });

/** As a keyboard sends it: the modifier is a key press of its own. */
const pressModEnter = () => {
  press("Control", { ctrlKey: true });
  press("Enter", { ctrlKey: true });
};

/** A page whose note field has the focus and then goes away. */
function loseTheField() {
  const { rerender } = render(<Page writing />);
  act(() => screen.getByLabelText("Note").focus());
  press("s");
  rerender(<Page writing={false} />);
  return rerender;
}

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  vi.useFakeTimers({ toFake: ["performance"] });
  pass = (ms) => void vi.advanceTimersByTime(ms);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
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

  it("is still part of a text that is typed slowly", () => {
    loseTheField();
    for (const key of "and an apple") {
      pass(1_200);
      press(key);
    }
    expect(decide).not.toHaveBeenCalled();
  });

  it.each([
    ["a letter", () => press("a")],
    ["Mod+Enter", pressModEnter],
  ])("is a decision when %s that did nothing is pressed again", (_, pressAgain) => {
    loseTheField();
    pass(1_000);
    pressAgain();
    expect(decide).not.toHaveBeenCalled();
    pass(1_500);
    pressAgain();
    expect(decide).toHaveBeenCalledOnce();
  });

  it("is a decision when the field went long before there was anything to decide", () => {
    const { rerender } = render(<Page writing deciding={false} />);
    const note = screen.getByLabelText("Note");
    act(() => note.focus());
    press("s");
    // Chromium reports the lost focus when it takes the field away; jsdom does not.
    fireEvent.focusOut(note);
    rerender(<Page writing={false} deciding={false} />);
    pass(300_000);
    rerender(<Page writing={false} />);
    pass(1_000);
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

describe("after a text was finished with the key that sends it", () => {
  function Form({ sent, value }: { sent: boolean; value: string }) {
    useShortcut("A", decide, { decides: true });
    useShortcut("Mod+Enter", decide, { decides: true });
    const send = (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === "Enter" && event.ctrlKey) event.preventDefault();
    };
    return sent ? null : (
      <>
        <input aria-label="Answer" defaultValue={value} />
        <textarea aria-label="Comment" defaultValue={value} onKeyDown={send} />
      </>
    );
  }

  function send(label: string, value: string, key: () => void) {
    const { rerender } = render(<Form sent={false} value={value} />);
    act(() => screen.getByLabelText(label).focus());
    key();
    rerender(<Form sent value={value} />);
    pass(600);
  }

  it.each([
    ["Enter in a one-line field", "Answer", () => press("Enter")],
    ["Mod+Enter in a text box", "Comment", pressModEnter],
  ])("the next key is a decision: %s", (_, label, key) => {
    send(label, "docs", key);
    press("a");
    expect(decide).toHaveBeenCalledOnce();
  });

  it("the same key again decides nothing", () => {
    send("Comment", "docs", pressModEnter);
    pressModEnter();
    expect(decide).not.toHaveBeenCalled();
  });

  it("a new line in a text box finishes nothing", () => {
    send("Comment", "docs", () => press("Enter"));
    press("a");
    expect(decide).not.toHaveBeenCalled();
  });

  it("a box that was emptied for the next message still counts as written in", () => {
    send("Comment", "", pressModEnter);
    press("a");
    expect(decide).not.toHaveBeenCalled();
  });
});
