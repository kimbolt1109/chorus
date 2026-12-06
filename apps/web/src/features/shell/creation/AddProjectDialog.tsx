import { useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Input } from "@/ui/controls/Input";
import { useToast } from "@/ui/overlays/useToast";

import { CreationDialog } from "./CreationDialog";

export function AddProjectDialog({ close }: { close(): void }) {
  const { client } = useRpc();
  const toast = useToast();
  const [path, setPath] = useState("");
  const [name, setName] = useState("");

  return (
    <CreationDialog
      title="Add project"
      submitLabel="Add project"
      pendingLabel="Adding project…"
      canSubmit={path.trim().length > 0}
      create={() =>
        client.call("projects.add", { path: path.trim(), name: name.trim() || undefined })
      }
      onCreated={(project) =>
        toast({ kind: "success", title: "Project added", message: project.name })
      }
      close={close}
    >
      <Input
        label="Project path"
        required
        mono
        value={path}
        onChange={(event) => setPath(event.target.value)}
      />
      <Input
        label="Name"
        placeholder="Optional"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
    </CreationDialog>
  );
}
