import type { ReclaimResult } from "@chorus/core";
import { useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import { RECLAIM_EVENTS_AFTER_DAYS, reclaimText } from "./reclaimText";

/** Counts what can go, and deletes it only once the owner has seen the counts and agreed. */
export function ReclaimButton({
  disabled = false,
  onReclaimed,
}: {
  disabled?: boolean;
  onReclaimed(): void;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const [found, setFound] = useState<ReclaimResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not reclaim space",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  const count = () =>
    run(async () => {
      setFound(
        await client.call("maintenance.reclaim", {
          dryRun: true,
          pruneEventsOlderThanDays: RECLAIM_EVENTS_AFTER_DAYS,
        }),
      );
    });

  const reclaim = () =>
    run(async () => {
      const result = await client.call("maintenance.reclaim", {
        dryRun: false,
        pruneEventsOlderThanDays: RECLAIM_EVENTS_AFTER_DAYS,
        deleteOldCheckpoints: true,
      });
      setFound(null);
      toast({ kind: "success", title: "Space reclaimed", message: reclaimText(result) });
      onReclaimed();
    });

  return (
    <>
      <Button
        variant="danger"
        icon="trash"
        disabled={disabled || busy}
        onClick={() => void count()}
      >
        Reclaim space
      </Button>
      {found !== null && (
        <Dialog
          title="Reclaim space"
          description={`${reclaimText(found)} Your chats stay. This cannot be undone.`}
          onDismiss={() => setFound(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setFound(null)}>
                Cancel
              </Button>
              <Button
                variant="danger-solid"
                icon="trash"
                loading={busy}
                loadingLabel="Reclaiming…"
                onClick={() => void reclaim()}
              >
                Delete and reclaim
              </Button>
            </>
          }
        />
      )}
    </>
  );
}
