import type { Thread } from "@chorus/core";
import { useId, useState, type FormEvent } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Kbd } from "@/ui/controls/Kbd";
import { Switch } from "@/ui/controls/Switch";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

export function PromoteScratchDialog({ thread, close }: { thread: Thread; close(): void }) {
  const { client } = useRpc();
  const toast = useToast();
  const [name, setName] = useState(thread.title.trim());
  const [initGit, setInitGit] = useState(true);
  const [busy, setBusy] = useState(false);
  const formId = useId();

  async function promote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const result = await client.call("threads.promoteScratch", {
        threadId: thread.id,
        ...(name.trim() === "" ? {} : { name: name.trim() }),
        initGit,
      });
      toast({
        kind: "success",
        title: "Thread turned into a project",
        message: result.project.name,
      });
      close();
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not turn this thread into a project",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Turn into project"
      description={
        thread.scratchDir ?? "This scratch thread keeps its transcript and becomes a project."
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
            loadingLabel="Promoting…"
          >
            Turn into project
          </Button>
        </>
      }
    >
      <form id={formId} className="stack" onSubmit={(event) => void promote(event)}>
        <Input
          label="Project name"
          required
          value={name}
          disabled={busy}
          placeholder={thread.title.trim() || "Scratch project"}
          onChange={(event) => setName(event.target.value)}
        />
        <Switch
          label="Initialize Git repository"
          description="Run git init in the scratch folder so changes can be committed."
          checked={initGit}
          onChange={setInitGit}
        />
      </form>
    </Dialog>
  );
}
