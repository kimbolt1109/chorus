import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Dialog } from "@/ui/overlays/Dialog";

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

it("neither runs nor swallows the native keystroke while its when clause is false", () => {
  const handler = vi.fn();
  let allowed = false;
  function Shortcuts() {
    useShortcut("Mod+F", handler, { when: () => allowed });
    return <button>Workspace</button>;
  }
  render(<Shortcuts />);
  const button = screen.getByRole("button");

  const notCancelled = fireEvent.keyDown(button, { key: "f", ctrlKey: true });
  expect(notCancelled).toBe(true);
  expect(handler).not.toHaveBeenCalled();

  allowed = true;
  const cancelled = !fireEvent.keyDown(button, { key: "f", ctrlKey: true });
  expect(cancelled).toBe(true);
  expect(handler).toHaveBeenCalledOnce();
});

it("lets an earlier binding handle the key when the latest binding's when clause is false", () => {
  const first = vi.fn();
  const second = vi.fn();
  function Shortcuts() {
    useShortcut("Mod+F", first);
    useShortcut("Mod+F", second, { when: () => false });
    return <button>Workspace</button>;
  }
  render(<Shortcuts />);
  fireEvent.keyDown(screen.getByRole("button"), { key: "f", ctrlKey: true });
  expect(second).not.toHaveBeenCalled();
  expect(first).toHaveBeenCalledOnce();
});

it("fires inside an open modal dialog only when the shortcut sets allowInModal", () => {
  const blocked = vi.fn();
  const allowed = vi.fn();
  function Shortcuts() {
    useShortcut("Mod+B", blocked);
    useShortcut("Mod+J", allowed, { allowInModal: true });
    return (
      <dialog open>
        <button>Cancel</button>
      </dialog>
    );
  }
  render(<Shortcuts />);
  const button = screen.getByRole("button", { name: "Cancel" });
  fireEvent.keyDown(button, { key: "b", ctrlKey: true });
  fireEvent.keyDown(button, { key: "j", ctrlKey: true });
  expect(blocked).not.toHaveBeenCalled();
  expect(allowed).toHaveBeenCalledOnce();
});

it("blocks a global shortcut in an open modal dialog when allowInModal is false", () => {
  const fallback = vi.fn();
  const blocked = vi.fn();
  function Shortcuts() {
    useShortcut("Mod+K", fallback, { global: true });
    useShortcut("Mod+U", blocked, { global: true, allowInModal: false });
    return (
      <dialog open>
        <button>Cancel</button>
      </dialog>
    );
  }
  render(<Shortcuts />);
  const button = screen.getByRole("button", { name: "Cancel" });
  const notCancelled = fireEvent.keyDown(button, { key: "u", ctrlKey: true });
  fireEvent.keyDown(button, { key: "k", ctrlKey: true });
  expect(blocked).not.toHaveBeenCalled();
  expect(notCancelled).toBe(true);
  expect(fallback).toHaveBeenCalledOnce();
});

const LETTERS = Array.from({ length: 26 }, (_, index) => String.fromCharCode(65 + index));
const DIGITS = Array.from({ length: 10 }, (_, index) => String(index));
const SHIFTED_DIGITS = ")!@#$%^&*(";
const PUNCTUATION = [
  ["Comma", ","],
  ["Period", "."],
  ["BracketLeft", "["],
  ["BracketRight", "]"],
  ["Slash", "/"],
  ["Backslash", "\\"],
  ["Semicolon", ";"],
  ["Quote", "'"],
  ["Minus", "-"],
  ["Equal", "="],
  ["Backquote", "`"],
] as const;

function Bind({ combo, onRun }: { combo: string; onRun(combo: string): void }) {
  useShortcut(combo, () => onRun(combo));
  return null;
}

it("matches every letter, digit and punctuation key by its physical code on a non-Latin layout", () => {
  const ran: string[] = [];
  const cases = [
    ...LETTERS.map((letter) => ({ combo: `Mod+${letter}`, code: `Key${letter}`, shift: false })),
    ...DIGITS.map((digit) => ({ combo: `Mod+${digit}`, code: `Digit${digit}`, shift: false })),
    ...PUNCTUATION.map(([code, key]) => ({ combo: `Mod+${key}`, code, shift: false })),
  ];
  render(
    <>
      {cases.map(({ combo }) => (
        <Bind key={combo} combo={combo} onRun={(value) => ran.push(value)} />
      ))}
      <button>Workspace</button>
    </>,
  );
  const button = screen.getByRole("button");
  for (const { combo, code } of cases) {
    fireEvent.keyDown(button, { key: "\u3153", code, ctrlKey: true });
    expect(ran.at(-1)).toBe(combo);
  }
  expect(ran).toHaveLength(cases.length);
});

it("matches Mod+Shift+Digit0-9 by the physical digit even though Shift prints a symbol", () => {
  const ran: string[] = [];
  render(
    <>
      {DIGITS.map((digit) => (
        <Bind key={digit} combo={`Mod+Shift+${digit}`} onRun={(value) => ran.push(value)} />
      ))}
      <button>Workspace</button>
    </>,
  );
  const button = screen.getByRole("button");
  DIGITS.forEach((digit, index) => {
    fireEvent.keyDown(button, {
      key: SHIFTED_DIGITS.charAt(index),
      code: `Digit${digit}`,
      ctrlKey: true,
      shiftKey: true,
    });
    expect(ran.at(-1)).toBe(`Mod+Shift+${digit}`);
  });
  expect(ran).toHaveLength(DIGITS.length);
});

it("fires a global shortcut once from inside the real Dialog, and never a non-global one", () => {
  const global = vi.fn();
  const local = vi.fn();
  function Workspace() {
    useShortcut("Mod+K", global, { global: true });
    useShortcut("Mod+B", local);
    return (
      <Dialog title="Rename thread" onDismiss={() => undefined}>
        <button>Save</button>
      </Dialog>
    );
  }
  render(<Workspace />);
  const button = screen.getByRole("button", { name: "Save" });
  fireEvent.keyDown(button, { key: "k", ctrlKey: true });
  expect(global).toHaveBeenCalledOnce();
  const notCancelled = fireEvent.keyDown(button, { key: "b", ctrlKey: true });
  expect(local).not.toHaveBeenCalled();
  expect(notCancelled).toBe(true);
});

it("lets a non-global shortcut with allowInModal fire from the real Dialog", () => {
  const handler = vi.fn();
  function Workspace() {
    useShortcut("Mod+J", handler, { allowInModal: true });
    return (
      <Dialog title="Rename thread" onDismiss={() => undefined}>
        <button>Save</button>
      </Dialog>
    );
  }
  render(<Workspace />);
  fireEvent.keyDown(screen.getByRole("button", { name: "Save" }), { key: "j", ctrlKey: true });
  expect(handler).toHaveBeenCalledOnce();
});

it("does not let Escape in the real Dialog reach a non-global Escape shortcut behind it", () => {
  const dismiss = vi.fn();
  const behind = vi.fn();
  function Workspace() {
    useShortcut("Esc", behind);
    return (
      <Dialog title="Rename thread" onDismiss={dismiss}>
        <button>Save</button>
      </Dialog>
    );
  }
  render(<Workspace />);
  fireEvent.keyDown(screen.getByRole("button", { name: "Save" }), { key: "Escape" });
  expect(dismiss).toHaveBeenCalledOnce();
  expect(behind).not.toHaveBeenCalled();
});
