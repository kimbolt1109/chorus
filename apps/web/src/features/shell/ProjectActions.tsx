import type { PermissionMode, Project } from "@chorus/core";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { ProjectFactsDialog } from "@/features/facts/ProjectFactsDialog";
import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Input } from "@/ui/controls/Input";
import { Kbd } from "@/ui/controls/Kbd";
import { Select } from "@/ui/controls/Select";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

export function ProjectActions({
  project,
  describedBy,
}: {
  project: Project;
  describedBy?: string;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  const [modal, setModal] = useState<"edit" | "facts" | "remove" | null>(null);
  const [name, setName] = useState(project.name);
  const [checkCommand, setCheckCommand] = useState(project.checkCommand ?? "");
  const [defaultMode, setDefaultMode] = useState<PermissionMode>(project.defaultMode);
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const formId = useId();

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await client.call("projects.update", {
        projectId: project.id,
        patch: {
          name: name.trim(),
          checkCommand: checkCommand.trim() || null,
          defaultMode,
        },
      });
      toast({ kind: "success", title: "Project updated" });
      setModal(null);
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not update project",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function confirmRemove() {
    if (busy) return;
    setBusy(true);
    try {
      await client.call("projects.remove", { projectId: project.id });
      toast({ kind: "success", title: "Project removed", message: project.name });
      setModal(null);
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not remove project",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="project-actions" ref={wrapRef}>
      <IconButton
        icon="more-horizontal"
        label="Project options"
        className="project-actions__trigger"
        aria-describedby={describedBy}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        onClick={() => setMenuOpen((open) => !open)}
      />
      {menuOpen && (
        <div
          id={menuId}
          className="menu action-menu__pop"
          role="menu"
          aria-label={`Actions for ${project.name}`}
        >
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => {
              setName(project.name);
              setCheckCommand(project.checkCommand ?? "");
              setDefaultMode(project.defaultMode);
              setMenuOpen(false);
              setModal("edit");
            }}
          >
            <Icon name="pencil" size="sm" />
            <span>Edit project</span>
          </button>
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              setModal("facts");
            }}
          >
            <Icon name="pin" size="sm" />
            <span>Project facts</span>
          </button>
          <button
            type="button"
            className="menu__item menu__item--danger"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              setModal("remove");
            }}
          >
            <Icon name="trash" size="sm" />
            <span>Remove project</span>
          </button>
        </div>
      )}

      {modal === "edit" && (
        <Dialog
          title="Edit project"
          description={project.path}
          onDismiss={() => setModal(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setModal(null)}>
                Cancel
                <Kbd keys="Esc" />
              </Button>
              <Button
                form={formId}
                type="submit"
                variant="primary"
                loading={busy}
                loadingLabel="Saving…"
                disabled={name.trim() === ""}
              >
                Save project
              </Button>
            </>
          }
        >
          <form id={formId} className="stack" onSubmit={(event) => void saveEdit(event)}>
            <Input
              label="Name"
              required
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
            <Input
              label="Check command"
              mono
              placeholder="pnpm test"
              help="Command run to verify changes during team integration."
              value={checkCommand}
              disabled={busy}
              onChange={(event) => setCheckCommand(event.target.value)}
            />
            <Select
              label="Default permission mode"
              value={defaultMode}
              disabled={busy}
              onChange={(event) => setDefaultMode(event.target.value as PermissionMode)}
            >
              <option value="plan">Plan (read-only)</option>
              <option value="ask">Ask before changes</option>
              <option value="edits">Allow edits, ask for commands</option>
              <option value="auto">Automatic</option>
              <option value="full">Full autonomy</option>
            </Select>
          </form>
        </Dialog>
      )}

      {modal === "facts" && (
        <ProjectFactsDialog project={project} onDismiss={() => setModal(null)} />
      )}

      {modal === "remove" && (
        <Dialog
          title="Remove project"
          description={`Remove "${project.name}" from Uriel? Files on disk at ${project.path} will not be deleted.`}
          onDismiss={() => setModal(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setModal(null)}>
                Cancel
                <Kbd keys="Esc" />
              </Button>
              <Button
                variant="danger-solid"
                icon="trash"
                loading={busy}
                loadingLabel="Removing…"
                onClick={() => void confirmRemove()}
              >
                Remove project
              </Button>
            </>
          }
        />
      )}
    </div>
  );
}
