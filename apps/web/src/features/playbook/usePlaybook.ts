import type { LessonAction, PlaybookMode, PlaybookSnapshot, RpcParams } from "@chorus/core";
import { useCallback, useEffect, useRef, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { useToast } from "@/ui/overlays/useToast";

import { PLAYBOOK_POLL_MS } from "./playbookModel";

export interface PlaybookPage {
  snapshot: PlaybookSnapshot | null;
  /** Set when the last read failed; `snapshot` keeps the previous good reading. */
  error: string | null;
  /** True while a change is on its way, so a button cannot send it twice. */
  busy: boolean;
  refresh(): Promise<void>;
  /** Each resolves true when the server accepted the change. */
  decide(lessonId: string, action: LessonAction): Promise<boolean>;
  save(params: RpcParams<"playbook.save">): Promise<boolean>;
  learn(runId: string): Promise<boolean>;
  setMode(mode: PlaybookMode): Promise<boolean>;
}

/** Reads the playbook when the page opens and every few seconds while the document is visible. */
export function usePlaybook(): PlaybookPage {
  const { client } = useRpc();
  const connection = useConnectionState();
  const { updatePreferences } = usePreferences();
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<PlaybookSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const reading = await client.call("playbook.get", {});
      if (mine !== latest.current) return;
      setSnapshot(reading);
      setError(null);
    } catch (failure) {
      if (mine !== latest.current) return;
      setError(failure instanceof Error ? failure.message : "Could not read the playbook.");
    }
  }, [client]);

  useEffect(() => {
    if (connection !== "open") return;
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, PLAYBOOK_POLL_MS);
    const onVisibility = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      latest.current += 1;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [connection, refresh]);

  const change = useCallback(
    async (problem: string, work: () => Promise<unknown>) => {
      setBusy(true);
      try {
        await work();
        await refresh();
        return true;
      } catch (failure) {
        toast({
          kind: "danger",
          title: problem,
          message: failure instanceof Error ? failure.message : "Try again.",
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [refresh, toast],
  );

  return {
    snapshot,
    error,
    busy,
    refresh,
    decide: (lessonId, action) =>
      change("Could not change the lesson", () =>
        client.call("playbook.decide", { lessonId, action }),
      ),
    save: (params) =>
      change("Could not save the lesson", () => client.call("playbook.save", params)),
    learn: (runId) =>
      change("Could not learn from the run", () => client.call("playbook.reflect", { runId })),
    setMode: (playbookMode) =>
      change("Could not change how Uriel learns", () => updatePreferences({ playbookMode })),
  };
}
