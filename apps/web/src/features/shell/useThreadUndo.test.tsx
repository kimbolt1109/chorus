import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { ThreadUndoProvider, UNDO_WINDOW_MS, useThreadUndo } from "./useThreadUndo";

type RecordAction = ReturnType<typeof useThreadUndo>["record"];

function mountUndo(): RecordAction {
  const recorder: { record?: RecordAction } = {};
  function Probe() {
    const undo = useThreadUndo();
    useEffect(() => {
      recorder.record = undo.record;
    }, [undo.record]);
    return null;
  }
  render(
    <ToastProvider>
      <ThreadUndoProvider>
        <Probe />
      </ThreadUndoProvider>
    </ToastProvider>,
  );
  if (recorder.record === undefined) throw new Error("The undo provider did not render");
  return recorder.record;
}

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("thread undo", () => {
  it("shows an Undo toast and restores the action when it is clicked", async () => {
    const undo = vi.fn();
    const record = mountUndo();

    act(() => record({ title: "Thread settled", undo }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    await Promise.resolve();
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it("restores the most recent action from Mod+Z outside a text input", async () => {
    const undo = vi.fn();
    const record = mountUndo();

    act(() => record({ title: "Thread archived", undo }));
    act(() => {
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    });

    await Promise.resolve();
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it("forgets the action after five seconds", async () => {
    vi.useFakeTimers();
    const undo = vi.fn();
    const record = mountUndo();

    act(() => record({ title: "Thread snoozed", undo }));
    act(() => vi.advanceTimersByTime(UNDO_WINDOW_MS + 1));
    act(() => {
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    });

    await Promise.resolve();
    expect(undo).not.toHaveBeenCalled();
  });

  it("keeps only the most recent action undoable", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const record = mountUndo();

    act(() => record({ title: "Thread settled", undo: first }));
    act(() => record({ title: "Thread snoozed", undo: second }));
    act(() => {
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    });

    await Promise.resolve();
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });
});
