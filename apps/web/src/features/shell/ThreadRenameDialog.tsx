import type { Thread } from "@chorus/core";
import { useId, useState, type FormEvent } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Kbd } from "@/ui/controls/Kbd";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

export function ThreadRenameDialog({ thread, close }: { thread: Thread; close(): void }) {
  const { client } = useRpc();
  const toast = useToast();
  const [title, setTitle] = useState(thread.title);
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const trimmed = title.trim();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await client.call("threads.update", { threadId: thread.id, patch: { title: trimmed } });
      toast({ kind: "success", title: "Thread renamed" });
      close();
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not rename thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Rename thread"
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
            loading={busy}
            loadingLabel="Saving…"
            disabled={trimmed === ""}
          >
            Save title
          </Button>
        </>
      }
    >
      <form id={formId} className="stack" onSubmit={(event) => void save(event)}>
        <Input
          label="Title"
          required
          value={title}
          disabled={busy}
          onChange={(event) => setTitle(event.target.value)}
        />
      </form>
    </Dialog>
  );
}
