import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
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

interface PendingUndo {
  token: number;
  undo(): Promise<unknown> | void;
  dismissToast(): void;
}

interface ThreadUndoValue {
  /** Shows a toast with an Undo button and keeps `undo` available for five seconds. */
  record(action: ThreadUndoAction): void;
}

const ThreadUndoContext = createContext<ThreadUndoValue | null>(null);

export function ThreadUndoProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const nextToken = useRef(0);
  const pendingRef = useRef<PendingUndo | null>(null);
  const [hasPending, setHasPending] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const forget = useCallback((dismissPreviousToast = false) => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const current = pendingRef.current;
    pendingRef.current = null;
    setHasPending(false);
    if (dismissPreviousToast && current !== null) current.dismissToast();
  }, []);

  const runUndo = useCallback(
    (expectedToken?: number) => {
      const current = pendingRef.current;
      if (current === null) return;
      if (expectedToken !== undefined && current.token !== expectedToken) return;
      forget(true);
      void Promise.resolve(current.undo()).catch((error: unknown) =>
        toast({
          kind: "danger",
          title: "Could not undo",
          message: error instanceof Error ? error.message : "Try again.",
        }),
      );
    },
    [forget, toast],
  );

  const undoLast = useCallback(() => runUndo(), [runUndo]);

  const record = useCallback(
    (action: ThreadUndoAction) => {
      forget(true);
      const token = ++nextToken.current;
      let dismissToast = (): void => undefined;
      dismissToast = toast({
        title: action.title,
        message: action.message,
        actions: createElement(Button, { variant: "ghost", onClick: () => runUndo(token) }, "Undo"),
      });
      pendingRef.current = { token, undo: action.undo, dismissToast };
      setHasPending(true);
      timer.current = setTimeout(() => {
        if (pendingRef.current?.token === token) forget(false);
      }, UNDO_WINDOW_MS);
    },
    [forget, runUndo, toast],
  );

  useEffect(() => () => forget(false), [forget]);
  useCommandShortcut("thread.undo", undoLast, { enabled: hasPending });

  const value = useMemo(() => ({ record }), [record]);
  return createElement(ThreadUndoContext, { value }, children);
}

export function useThreadUndo(): ThreadUndoValue {
  const value = useContext(ThreadUndoContext);
  if (value === null) throw new Error("A ThreadUndoProvider is required");
  return value;
}
