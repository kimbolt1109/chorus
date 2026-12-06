import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useShortcut } from "./useShortcut";

afterEach(cleanup);

it("ignores local shortcuts inside text inputs and still handles registered global keys", () => {
  const local = vi.fn();
  const global = vi.fn();
  function Shortcuts() {
    useShortcut("Mod+B", local);
    useShortcut("Mod+K", global, { global: true });
    return (
      <>
        <input aria-label="Editor" />
        <button>Outside editor</button>
      </>
    );
  }
  render(<Shortcuts />);
  const input = screen.getByRole("textbox");
  fireEvent.keyDown(input, { key: "b", ctrlKey: true });
  fireEvent.keyDown(input, { key: "k", ctrlKey: true });
  expect(local).not.toHaveBeenCalled();
  expect(global).toHaveBeenCalledOnce();
  fireEvent.keyDown(screen.getByRole("button"), { key: "b", ctrlKey: true });
  expect(local).toHaveBeenCalledOnce();
});
