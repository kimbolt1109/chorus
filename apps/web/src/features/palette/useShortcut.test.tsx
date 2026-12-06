import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useShortcut } from "./useShortcut";

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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

it.each([
  ["Mod+K", "KeyK", "ㅏ", false],
  ["Mod+K", "KeyK", "Process", false],
  ["Mod+N", "KeyN", "ㅜ", false],
  ["Mod+,", "Comma", "、", false],
  ["Mod+B", "KeyB", "ㅠ", false],
  ["Mod+Shift+D", "KeyD", "ㅇ", true],
] as const)(
  "uses the physical key for %s when the layout reports %s",
  (combo, code, key, shiftKey) => {
    const handler = vi.fn();
    function Shortcuts() {
      useShortcut(combo, handler);
      return <button>Workspace</button>;
    }
    render(<Shortcuts />);
    fireEvent.keyDown(screen.getByRole("button"), { key, code, ctrlKey: true, shiftKey });
    expect(handler).toHaveBeenCalledOnce();
  },
);

it.each([
  ["MacIntel", { metaKey: true }, { ctrlKey: true }],
  ["Win32", { ctrlKey: true }, { metaKey: true }],
] as const)("uses only the platform modifier on %s", (platform, active, inactive) => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  const handler = vi.fn();
  function Shortcuts() {
    useShortcut("Mod+K", handler);
    return <button>Workspace</button>;
  }
  render(<Shortcuts />);
  const button = screen.getByRole("button");
  fireEvent.keyDown(button, { key: "k", ...inactive });
  expect(handler).not.toHaveBeenCalled();
  fireEvent.keyDown(button, { key: "k", ...active });
  expect(handler).toHaveBeenCalledOnce();
});

it("blocks non-global shortcuts on modal buttons while keeping a registered global shortcut", () => {
  const local = vi.fn();
  const global = vi.fn();
  function Shortcuts() {
    useShortcut("Mod+B", local);
    useShortcut("Mod+K", global, { global: true });
    return (
      <dialog open>
        <button>Cancel</button>
      </dialog>
    );
  }
  render(<Shortcuts />);
  const button = screen.getByRole("button", { name: "Cancel" });
  fireEvent.keyDown(button, { key: "b", ctrlKey: true });
  fireEvent.keyDown(button, { key: "k", ctrlKey: true });
  expect(local).not.toHaveBeenCalled();
  expect(global).toHaveBeenCalledOnce();
});
