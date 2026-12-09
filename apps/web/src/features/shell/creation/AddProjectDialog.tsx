import { useEffect, useRef, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { Input } from "@/ui/controls/Input";
import { useToast } from "@/ui/overlays/useToast";

import { CreationDialog } from "./CreationDialog";
import { FolderBrowsePanel } from "./FolderBrowsePanel";
import { FolderCombobox } from "./FolderCombobox";
import { folderNameOf, isAddedFolder, typedFolder } from "./folderPickerModel";

export function AddProjectDialog({ close }: { close(): void }) {
  const { client } = useRpc();
  const { data: shell } = useShell();
  const toast = useToast();
  const folderInput = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [browsing, setBrowsing] = useState(false);

  const folder = typedFolder(text);
  const added = folder !== null && isAddedFolder(folder, shell?.projects ?? []);
  const folderName = folder === null ? "" : folderNameOf(folder);

  function changeFolder(next: string): void {
    setText(next);
    if (!nameEdited) setName(folderNameOf(typedFolder(next) ?? ""));
  }

  function takeBrowsed(path: string): void {
    changeFolder(path);
    setBrowsing(false);
  }

  // Back from the browse panel, the box that holds the choice takes the keyboard again.
  const wasBrowsing = useRef(false);
  useEffect(() => {
    if (browsing) wasBrowsing.current = true;
    else if (wasBrowsing.current) {
      wasBrowsing.current = false;
      folderInput.current?.focus();
    }
  }, [browsing]);

  async function addProject() {
    if (folder === null) throw new Error("Choose a folder first.");
    // `~` means this computer's home folder; only the folder service can say where that is.
    const path = folder.startsWith("~")
      ? ((await client.call("folders.browse", { path: folder, limit: 1 })).path ?? folder)
      : folder;
    return client.call("projects.add", { path, name: name.trim() || undefined });
  }

  return (
    <CreationDialog
      title="Add project"
      submitLabel="Add project"
      pendingLabel="Adding project…"
      canSubmit={folder !== null && !added}
      create={addProject}
      onCreated={(project) =>
        toast({ kind: "success", title: "Project added", message: project.name })
      }
      close={close}
    >
      {browsing ? (
        <FolderBrowsePanel
          start={folder}
          projects={shell?.projects ?? []}
          onUse={takeBrowsed}
          onBack={() => setBrowsing(false)}
        />
      ) : (
        <>
          <FolderCombobox
            inputRef={folderInput}
            value={text}
            onChange={changeFolder}
            onBrowse={() => setBrowsing(true)}
            error={added ? "This folder is already a project. Pick another one." : undefined}
          />
          <Input
            label="Name"
            placeholder={folderName === "" ? "Optional" : folderName}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setNameEdited(event.target.value !== "");
            }}
          />
        </>
      )}
    </CreationDialog>
  );
}
