import type { Timer, TimerDraft, TimerTarget } from "@chorus/core";
import { useCallback, useEffect, useRef, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";
import { useToast } from "@/ui/overlays/useToast";

/** How often the list and the targets are read again while a timers screen is open. */
export const REFRESH_INTERVAL_MS = 15_000;

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : "Try again.";
}

export interface TimersApi {
  /** Null until the first read finishes. */
  timers: Timer[] | null;
  /** Null until the first read finishes; stays on the last good list if a later read fails. */
  targets: TimerTarget[] | null;
  /** Why the list could not be read, or null. */
  error: string | null;
  /** The timer id (or "create" / "sendNow" / "cancelAll") that an action is working on. */
  busy: string | null;
  refresh(): Promise<void>;
  create(draft: TimerDraft): Promise<Timer | null>;
  sendNow(message: string, targets: readonly string[]): Promise<Timer | null>;
  /** Sends a scheduled timer's message now and cancels the schedule. */
  sendScheduledNow(timer: Timer): Promise<Timer | null>;
  retry(timer: Timer): Promise<Timer | null>;
  cancel(timer: Timer): Promise<Timer | null>;
  cancelAll(): Promise<number | null>;
  focusTarget(handle: string): Promise<void>;
}

/**
 * The owner's timers and what they can be sent to. Reads when the connection opens, again every
 * 15 seconds, and after each action; the interval is cleared on unmount.
 */
export function useTimers(): TimersApi {
  const { client } = useRpc();
  const connection = useConnectionState();
  const toast = useToast();
  const [timers, setTimers] = useState<Timer[] | null>(null);
  const [targets, setTargets] = useState<TimerTarget[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const mounted = useRef(true);
  const reads = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const read = ++reads.current;
    const [list, found] = await Promise.allSettled([
      client.call("timers.list", {}),
      client.call("timers.targets", {}),
    ]);
    if (!mounted.current || read !== reads.current) return;
    if (list.status === "fulfilled") {
      setTimers(list.value.timers);
      setError(null);
    } else {
      setError(reasonOf(list.reason));
    }
    if (found.status === "fulfilled") setTargets(found.value.targets);
  }, [client]);

  useEffect(() => {
    if (connection !== "open") return;
    void refresh();
    const interval = setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [connection, refresh]);

  const act = useCallback(
    async <T>(key: string, failure: string, task: () => Promise<T>): Promise<T | null> => {
      setBusy(key);
      try {
        const result = await task();
        await refresh();
        return result;
      } catch (reason: unknown) {
        toast({ kind: "danger", title: failure, message: reasonOf(reason) });
        await refresh();
        return null;
      } finally {
        if (mounted.current) setBusy(null);
      }
    },
    [refresh, toast],
  );

  return {
    timers,
    targets,
    error,
    busy,
    refresh,
    create: (draft) =>
      act("create", "Could not set the timer", () => client.call("timers.create", draft)),
    sendNow: (message, to) =>
      act("sendNow", "Could not send the message", () =>
        client.call("timers.sendNow", { message, targets: [...to] }),
      ),
    sendScheduledNow: (timer) =>
      act(timer.id, "Could not send the message", async () => {
        const sent = await client.call("timers.sendNow", {
          message: timer.message,
          targets: timer.targets,
        });
        await client.call("timers.cancel", { id: timer.id });
        return sent;
      }),
    retry: (timer) =>
      act(timer.id, "Could not retry the timer", () =>
        client.call("timers.retry", { id: timer.id }),
      ),
    cancel: (timer) =>
      act(timer.id, "Could not cancel the timer", () =>
        client.call("timers.cancel", { id: timer.id }),
      ),
    cancelAll: async () => {
      const result = await act("cancelAll", "Could not cancel the timers", () =>
        client.call("timers.cancelAll", {}),
      );
      return result === null ? null : result.cancelled;
    },
    focusTarget: async (handle) => {
      try {
        await client.call("timers.focusTarget", { handle });
      } catch (reason: unknown) {
        toast({
          kind: "danger",
          title: "Could not bring it to the front",
          message: reasonOf(reason),
        });
      }
    },
  };
}
