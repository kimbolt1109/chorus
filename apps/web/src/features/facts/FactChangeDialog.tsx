import type { ProjectFactChange, ProjectFactProposal } from "@chorus/core";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { DiffView } from "@/ui/display/Diff";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import { useFactChange } from "./useFactChange";
import "./Facts.css";

/** Shows one change of the project's instruction file and writes it when the owner confirms. */
export function FactChangeDialog({
  projectId,
  start,
  onDone,
  onWritten,
}: {
  projectId: string;
  start: ProjectFactChange;
  onDone(): void;
  /** The file has changed. This can come after the owner has closed the dialog. */
  onWritten?(): void;
}) {
  const toast = useToast();
  const textId = useId();
  const [change, setChange] = useState(start);
  const {
    proposal,
    lastProposal,
    isAsking,
    problem,
    hasFileChanged,
    canConfirm,
    isWriting,
    confirm,
  } = useFactChange(projectId, change);
  const isAdding = change.type === "add";
  const shown = proposal ?? (isAsking ? lastProposal : null);
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  async function write() {
    const file = await confirm();
    if (file === null) return;
    toast({
      kind: "success",
      title: isAdding ? `Added to ${file}` : `Removed from ${file}`,
      message: "New agent sessions read the file. A worktree gets the change after you commit it.",
    });
    onWritten?.();
    if (isOpen.current) onDone();
  }

  return (
    <Dialog
      title={isAdding ? "Remember this" : "Remove this fact"}
      description={
        isAdding
          ? "One line that every agent of this project reads. Keep it short, and say what holds."
          : "Agents that start from now on no longer read it."
      }
      onDismiss={onDone}
      footer={
        <>
          <Button variant="ghost" onClick={onDone}>
            Cancel
            <Kbd keys="Esc" />
          </Button>
          <Button
            variant={isAdding ? "primary" : "danger-solid"}
            loading={isWriting}
            loadingLabel="Writing…"
            disabled={!canConfirm}
            onClick={() => void write()}
          >
            {confirmLabel(isAdding, lastProposal)}
          </Button>
        </>
      }
    >
      <div className="fact-change">
        {change.type === "add" && (
          <div className="field">
            <label className="field__label" htmlFor={textId}>
              Fact
            </label>
            <textarea
              id={textId}
              className="input fact-change__text"
              rows={3}
              value={change.text}
              disabled={isWriting}
              onChange={(event) => setChange({ type: "add", text: event.target.value })}
            />
          </div>
        )}
        {hasFileChanged && (
          <p className="fact-change__note" role="status">
            The file changed after you looked, so nothing was written. Check the change again.
          </p>
        )}
        {problem !== null && (
          <p className="fact-change__problem" role="alert">
            <Icon name="alert-circle" size="sm" />
            {problem}
          </p>
        )}
        {shown !== null && (
          <figure className="fact-change__shown" aria-busy={proposal === null}>
            <figcaption>{placeOf(shown)}</figcaption>
            <DiffView diff={diffOf(shown)} wrap />
          </figure>
        )}
        {shown?.note != null && <p className="fact-change__note">{shown.note}</p>}
      </div>
    </Dialog>
  );
}

function confirmLabel(isAdding: boolean, proposal: ProjectFactProposal | null): string {
  const file = proposal?.file ?? "the file";
  if (!isAdding) return `Remove from ${file}`;
  return proposal?.fileExists === false ? `Make ${file}` : `Add to ${file}`;
}

function placeOf({ file, fileExists, firstLine, lines }: ProjectFactProposal): string {
  if (!fileExists) return `${file}, a new file`;
  return `${file}, line ${firstLine + lines.findIndex(({ kind }) => kind !== "same")}`;
}

function diffOf({ firstLine, lines }: ProjectFactProposal): string {
  const before = lines.filter(({ kind }) => kind !== "added").length;
  const after = lines.filter(({ kind }) => kind !== "removed").length;
  const sign = { same: " ", added: "+", removed: "-" };
  return [
    `@@ -${firstLine},${before} +${firstLine},${after} @@`,
    ...lines.map(({ kind, text }) => sign[kind] + text),
  ].join("\n");
}
