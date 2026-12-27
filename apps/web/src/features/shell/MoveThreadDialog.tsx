import type { Thread } from "@chorus/core";
import { useId, useState, type FormEvent } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { Select } from "@/ui/controls/Select";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

export function MoveThreadDialog({ thread, close }: { thread: Thread; close(): void }) {
  const { client } = useRpc();
  const toast = useToast();
  const { data: shell } = useShell();
  const targets = (shell?.projects ?? []).filter((project) => project.id !== thread.projectId);
  const [targetId, setTargetId] = useState(targets[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const formId = useId();

  async function move(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || targetId === "") return;
    setBusy(true);
    try {
      await client.call("threads.move", {
        threadId: thread.id,
        targetProjectId: targetId,
        keepWorktreeBranch: true,
      });
      toast({
        kind: "success",
        title: "Thread moved",
        message: targets.find((project) => project.id === targetId)?.name,
      });
      close();
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not move thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Move thread"
      description={
        thread.worktree === null
          ? "Pick the project that should own this thread."
          : "Uncommitted changes block the move until you commit or revert them."
      }
      onDismiss={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
            <Kbd keys="Esc" />
          </Button>
          <Button
            form={formId}
            type="submit"
            variant="primary"
            icon="folder"
            loading={busy}
            loadingLabel="Moving…"
            disabled={targetId === ""}
          >
            Move thread
          </Button>
        </>
      }
    >
      <form id={formId} className="stack" onSubmit={(event) => void move(event)}>
        {targets.length === 0 ? (
          <p className="field__help">Add another project before moving this thread.</p>
        ) : (
          <Select
            label="Target project"
            value={targetId}
            disabled={busy}
            onChange={(event) => setTargetId(event.target.value)}
          >
            {targets.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Select>
        )}
      </form>
    </Dialog>
  );
}
