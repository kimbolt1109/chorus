import type { Thread } from "@chorus/core";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { navigate } from "@/features/routing/routes";
import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Input } from "@/ui/controls/Input";
import { Kbd } from "@/ui/controls/Kbd";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

export function ThreadActionsMenu({
  thread,
  onReuseWorktree,
}: {
  thread: Thread;
  onReuseWorktree(): void;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  const [modal, setModal] = useState<"rename" | "delete" | null>(null);
  const [titleDraft, setTitleDraft] = useState(thread.title);
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const renameFormId = useId();

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? []),
    ];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(current + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(current - 1 + items.length) % items.length]?.focus();
    }
  }

  async function togglePin() {
    setMenuOpen(false);
    const nextPinned = !thread.pinned;
    try {
      await client.call("threads.update", {
        threadId: thread.id,
        patch: { pinned: nextPinned },
      });
      toast({ kind: "success", title: nextPinned ? "Thread pinned" : "Thread unpinned" });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not update thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  async function forkThread() {
    setMenuOpen(false);
    try {
      const forked = await client.call("threads.fork", { threadId: thread.id });
      toast({
        kind: "success",
        title: "Thread forked",
        message: forked.title || "Untitled thread",
      });
      navigate("/t/" + encodeURIComponent(forked.id));
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not fork thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  async function archiveThread() {
    setMenuOpen(false);
    try {
      await client.call("threads.update", {
        threadId: thread.id,
        patch: { archived: true },
      });
      navigate("/");
      toast({
        kind: "info",
        title: "Thread archived",
        message: thread.title || "Untitled thread",
        actions: (
          <Button
            variant="ghost"
            onClick={() => {
              void client
                .call("threads.update", { threadId: thread.id, patch: { archived: false } })
                .then(() => {
                  toast({ kind: "success", title: "Thread restored" });
                  navigate("/t/" + encodeURIComponent(thread.id));
                })
                .catch((error: unknown) =>
                  toast({
                    kind: "danger",
                    title: "Could not restore thread",
                    message: error instanceof Error ? error.message : "Try again.",
                  }),
                );
            }}
          >
            Undo
          </Button>
        ),
      });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not archive thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  async function saveRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = titleDraft.trim();
    if (!next || busy) return;
    setBusy(true);
    try {
      await client.call("threads.update", { threadId: thread.id, patch: { title: next } });
      toast({ kind: "success", title: "Thread renamed" });
      setModal(null);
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

  async function confirmDelete() {
    if (busy) return;
    setBusy(true);
    try {
      await client.call("threads.delete", { threadId: thread.id });
      setModal(null);
      navigate("/");
      toast({ kind: "success", title: "Thread deleted" });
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
    <div className="action-menu" ref={wrapRef}>
      <IconButton
        ref={triggerRef}
        icon="more-horizontal"
        label="Thread actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        onClick={() => setMenuOpen((open) => !open)}
      />
      {menuOpen && (
        <div
          id={menuId}
          ref={menuRef}
          className="menu action-menu__pop"
          role="menu"
          aria-label="Thread actions"
          onKeyDown={onMenuKeyDown}
        >
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => {
              setTitleDraft(thread.title);
              setMenuOpen(false);
              setModal("rename");
            }}
          >
            <Icon name="pencil" size="sm" />
            <span>Rename</span>
          </button>
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => void togglePin()}
          >
            <Icon name="pin" size="sm" />
            <span>{thread.pinned ? "Unpin" : "Pin"}</span>
          </button>
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => void forkThread()}
          >
            <Icon name="git-fork" size="sm" />
            <span>Fork thread</span>
          </button>
          {thread.worktree !== null && thread.team === null && (
            <button
              type="button"
              className="menu__item"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onReuseWorktree();
              }}
            >
              <Icon name="plus" size="sm" />
              <span>New thread in this worktree</span>
            </button>
          )}
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => void archiveThread()}
          >
            <Icon name="archive" size="sm" />
            <span>Archive</span>
          </button>
          <div className="menu__sep" role="separator" />
          <button
            type="button"
            className="menu__item menu__item--danger"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              setModal("delete");
            }}
          >
            <Icon name="trash" size="sm" />
            <span>Delete thread</span>
          </button>
        </div>
      )}

      {modal === "rename" && (
        <Dialog
          title="Rename thread"
          onDismiss={() => setModal(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setModal(null)}>
                Cancel
                <Kbd keys="Esc" />
              </Button>
              <Button
                form={renameFormId}
                type="submit"
                variant="primary"
                loading={busy}
                loadingLabel="Saving…"
                disabled={titleDraft.trim() === ""}
              >
                Save title
              </Button>
            </>
          }
        >
          <form id={renameFormId} className="stack" onSubmit={(event) => void saveRename(event)}>
            <Input
              label="Title"
              required
              value={titleDraft}
              disabled={busy}
              onChange={(event) => setTitleDraft(event.target.value)}
            />
          </form>
        </Dialog>
      )}

      {modal === "delete" && (
        <Dialog
          title="Delete thread"
          description={`Permanently delete "${thread.title || "Untitled thread"}" and its transcript? This cannot be undone.`}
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
                loadingLabel="Deleting…"
                onClick={() => void confirmDelete()}
              >
                Delete thread
              </Button>
            </>
          }
        />
      )}
    </div>
  );
}
