import type { Thread } from "@chorus/core";
import { useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Kbd } from "@/ui/controls/Kbd";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import { snoozePresets, wakeLabel } from "./threadSnooze";
import { useThreadUndo } from "./useThreadUndo";

export function ThreadSnoozeDialog({ thread, close }: { thread: Thread; close(): void }) {
  const { client } = useRpc();
  const toast = useToast();
  const undo = useThreadUndo();
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const presets = snoozePresets(Date.now());

  async function snooze(until: string | null) {
    if (busy) return;
    setBusy(true);
    const previousLifecycle = thread.lifecycle;
    const previousSnoozedUntil = thread.snoozedUntil;
    try {
      await client.call("threads.update", {
        threadId: thread.id,
        patch: { lifecycle: "snoozed", snoozedUntil: until },
      });
      close();
      undo.record({
        title: "Thread snoozed",
        message: wakeLabel(until),
        undo: () =>
          client.call("threads.update", {
            threadId: thread.id,
            patch: {
              lifecycle: previousLifecycle,
              snoozedUntil: previousLifecycle === "snoozed" ? previousSnoozedUntil : null,
            },
          }),
      });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not snooze thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  function snoozeCustom() {
    if (custom === "") return;
    const at = new Date(custom);
    if (Number.isNaN(at.getTime())) {
      toast({ kind: "warning", title: "Pick a wake time first" });
      return;
    }
    void snooze(at.toISOString());
  }

  return (
    <Dialog
      title="Snooze thread"
      description="Snoozed threads leave the active list and wake on their own, or when you send a message."
      onDismiss={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
            <Kbd keys="Esc" />
          </Button>
          <Button
            variant="primary"
            icon="clock"
            loading={busy}
            loadingLabel="Snoozing…"
            disabled={custom === ""}
            onClick={snoozeCustom}
          >
            Snooze until
          </Button>
        </>
      }
    >
      <div className="stack">
        {presets.map((preset) => (
          <Button
            key={preset.id}
            variant="secondary"
            block
            disabled={busy}
            onClick={() => void snooze(preset.until)}
          >
            {preset.label}
          </Button>
        ))}
        <Input
          label="Wake at"
          type="datetime-local"
          value={custom}
          disabled={busy}
          onChange={(event) => setCustom(event.target.value)}
        />
      </div>
    </Dialog>
  );
}
