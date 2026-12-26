import type { Thread } from "@chorus/core";
import { useState } from "react";

import { navigate, parseRoute } from "@/features/routing/routes";
import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

export function ThreadDeleteDialog({ thread, close }: { thread: Thread; close(): void }) {
  const { client } = useRpc();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const title = thread.title || "Untitled thread";

  async function confirmDelete() {
    if (busy) return;
    setBusy(true);
    const viewingDeletedThread = (() => {
      const current = parseRoute(location.pathname, location.search);
      return current.name === "thread" && current.threadId === thread.id;
    })();
    try {
      const { keptWorktree } = await client.call("threads.delete", { threadId: thread.id });
      close();
      if (viewingDeletedThread) navigate("/");
      toast(
        keptWorktree === undefined
          ? { kind: "success", title: "Thread deleted" }
          : {
              kind: "warning",
              title: "Thread deleted, but its worktree was kept",
              message: `${keptWorktree.reason} ${keptWorktree.path}`,
            },
      );
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not delete thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Delete thread"
      description={`Permanently delete "${title}" and its transcript? This cannot be undone.`}
      onDismiss={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
            <Kbd keys="Esc" />
          </Button>
          <Button
            variant="danger-solid"
            icon="trash"
            loading={busy}
            loadingLabel="Deleting…"
            onClick={() => void confirmDelete()}
          >
            Delete thread
          </Button>
        </>
      }
    >
      {thread.worktree !== null && thread.team === null && (
        <div className="notice notice--warning">
          <p>
            Its worktree is deleted too, with the ignored files in it, such as .env, which are in no
            commit. The branch "{thread.worktree.branch}" stays. The worktree is kept if it has
            uncommitted changes or something else uses it:{" "}
            <span className="mono dialog__path">{thread.worktree.path}</span>
          </p>
        </div>
      )}
    </Dialog>
  );
}
