import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from "react";

import { useCommandShortcut } from "@/features/palette/useCommandShortcut";
import { Button } from "@/ui/controls/Button";
import { useToast } from "@/ui/overlays/useToast";

/** How long an action stays undoable, in milliseconds. */
export const UNDO_WINDOW_MS = 5_000;

export interface ThreadUndoAction {
  title: string;
  message?: string;
  undo(): Promise<unknown> | void;
}

interface ThreadUndoValue {
  /** Shows a toast with an Undo button and keeps `undo` available for five seconds. */
  record(action: ThreadUndoAction): void;
}

const ThreadUndoContext = createContext<ThreadUndoValue | null>(null);

export function ThreadUndoProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const pending = useRef<(() => Promise<unknown> | void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const forget = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
  }, []);

  const undoLast = useCallback(() => {
    const undo = pending.current;
    if (undo === null) return;
    forget();
    void Promise.resolve(undo()).catch((error: unknown) =>
      toast({
        kind: "danger",
        title: "Could not undo",
        message: error instanceof Error ? error.message : "Try again.",
      }),
    );
  }, [forget, toast]);

  const record = useCallback(
    (action: ThreadUndoAction) => {
      forget();
      pending.current = action.undo;
      timer.current = setTimeout(forget, UNDO_WINDOW_MS);
      toast({
        title: action.title,
        message: action.message,
        actions: createElement(Button, { variant: "ghost", onClick: undoLast }, "Undo"),
      });
    },
    [forget, toast, undoLast],
  );

  useEffect(() => forget, [forget]);
  useCommandShortcut("thread.undo", undoLast);

  return createElement(ThreadUndoContext, { value: { record } }, children);
}

export function useThreadUndo(): ThreadUndoValue {
  const value = useContext(ThreadUndoContext);
  if (value === null) throw new Error("A ThreadUndoProvider is required");
  return value;
}
