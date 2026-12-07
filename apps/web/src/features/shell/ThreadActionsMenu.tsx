import type { Thread } from "@chorus/core";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { navigate, parseRoute } from "@/features/routing/routes";
import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { isOwnKeyEvent } from "@/lib/keyboard";
import { IconButton } from "@/ui/controls/IconButton";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { MoveThreadDialog } from "./MoveThreadDialog";
import { PromoteScratchDialog } from "./PromoteScratchDialog";
import { ThreadDeleteDialog } from "./ThreadDeleteDialog";
import { ThreadRenameDialog } from "./ThreadRenameDialog";
import { ThreadSnoozeDialog } from "./ThreadSnoozeDialog";
import { useThreadUndo } from "./useThreadUndo";

type Modal = "rename" | "delete" | "snooze" | "promote" | "move";

export function ThreadActionsMenu({
  thread,
  onReuseWorktree,
  label = "Thread actions",
  menuLabel = "Thread actions",
  triggerClassName,
}: {
  thread: Thread;
  onReuseWorktree(): void;
  label?: string;
  menuLabel?: string;
  triggerClassName?: string;
}) {
  const { client } = useRpc();
  const { data: shell } = useShell();
  const toast = useToast();
  const undo = useThreadUndo();
  const [menuOpen, setMenuOpen] = useState(false);
  const [modal, setModal] = useState<Modal | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const title = thread.title || "Untitled thread";
  const scratch = thread.scratch === true;
  const snoozed = thread.lifecycle === "snoozed";
  const settled = thread.lifecycle === "settled";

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
    if (!isOwnKeyEvent(event)) return;
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role^=menuitem]") ?? []),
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

  async function unpin() {
    setMenuOpen(false);
    try {
      await client.call("threads.update", { threadId: thread.id, patch: { pinned: false } });
      undo.record({
        title: "Thread unpinned",
        message: title,
        undo: () => client.call("threads.update", { threadId: thread.id, patch: { pinned: true } }),
      });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not update thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  async function pin() {
    setMenuOpen(false);
    try {
      await client.call("threads.update", { threadId: thread.id, patch: { pinned: true } });
      toast({ kind: "success", title: "Thread pinned" });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not update thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  async function settle() {
    setMenuOpen(false);
    const previousLifecycle = thread.lifecycle;
    const previousSnoozedUntil = thread.snoozedUntil;
    try {
      await client.call("threads.update", { threadId: thread.id, patch: { lifecycle: "settled" } });
      undo.record({
        title: "Thread settled",
        message: title,
        undo: () =>
          client.call("threads.update", {
            threadId: thread.id,
            patch: {
              lifecycle: previousLifecycle,
              ...(previousLifecycle === "snoozed" ? { snoozedUntil: previousSnoozedUntil } : {}),
            },
          }),
      });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not settle thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  async function reopen() {
    setMenuOpen(false);
    try {
      await client.call("threads.update", { threadId: thread.id, patch: { lifecycle: "active" } });
      toast({ kind: "success", title: "Thread reopened" });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not reopen thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  async function wake() {
    setMenuOpen(false);
    try {
      await client.call("threads.update", {
        threadId: thread.id,
        patch: { lifecycle: "active", snoozedUntil: null },
      });
      toast({ kind: "success", title: "Thread woken" });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not wake thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  async function toggleAutoSettle() {
    setMenuOpen(false);
    const next = thread.autoSettle === "never" ? "default" : "never";
    try {
      await client.call("threads.update", { threadId: thread.id, patch: { autoSettle: next } });
      toast({
        kind: "success",
        title: next === "never" ? "Auto-settle disabled" : "Auto-settle enabled",
      });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not update auto-settle",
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
    const viewingArchivedThread = (() => {
      const current = parseRoute(location.pathname, location.search);
      return current.name === "thread" && current.threadId === thread.id;
    })();
    try {
      await client.call("threads.update", { threadId: thread.id, patch: { archived: true } });
      if (viewingArchivedThread) navigate("/");
      undo.record({
        title: "Thread archived",
        message: title,
        undo: async () => {
          await client.call("threads.update", { threadId: thread.id, patch: { archived: false } });
          toast({ kind: "success", title: "Thread restored" });
          if (viewingArchivedThread) navigate("/t/" + encodeURIComponent(thread.id));
        },
      });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not archive thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  return (
    <div className="action-menu" ref={wrapRef}>
      <IconButton
        ref={triggerRef}
        icon="more-horizontal"
        label={label}
        className={triggerClassName}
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
          aria-label={menuLabel}
          onKeyDown={onMenuKeyDown}
        >
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => {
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
            onClick={() => void (thread.pinned ? unpin() : pin())}
          >
            <Icon name="pin" size="sm" />
            <span>{thread.pinned ? "Unpin" : "Pin"}</span>
          </button>
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => void (settled ? reopen() : settle())}
          >
            <Icon name={settled ? "rotate-ccw" : "archive"} size="sm" />
            <span>{settled ? "Reopen" : "Settle"}</span>
          </button>
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              if (snoozed) void wake();
              else setModal("snooze");
            }}
          >
            <Icon name="clock" size="sm" />
            <span>{snoozed ? "Wake now" : "Snooze…"}</span>
          </button>
          <button
            type="button"
            className="menu__item"
            role="menuitemcheckbox"
            aria-checked={thread.autoSettle === "never"}
            onClick={() => void toggleAutoSettle()}
          >
            <Icon name="check" size="sm" />
            <span>Auto-settle: Never</span>
          </button>
          <div className="menu__sep" role="separator" />
          {scratch && (
            <button
              type="button"
              className="menu__item"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                setModal("promote");
              }}
            >
              <Icon name="folder" size="sm" />
              <span>Turn into project…</span>
            </button>
          )}
          {thread.team === null && (
            <button
              type="button"
              className="menu__item"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                setModal("move");
              }}
            >
              <Icon name="corner-down-right" size="sm" />
              <span>Move to project…</span>
            </button>
          )}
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
            onClick={() => void forkThread()}
          >
            <Icon name="git-fork" size="sm" />
            <span>Fork thread</span>
          </button>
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

      {modal === "rename" && <ThreadRenameDialog thread={thread} close={() => setModal(null)} />}
      {modal === "snooze" && <ThreadSnoozeDialog thread={thread} close={() => setModal(null)} />}
      {modal === "promote" && <PromoteScratchDialog thread={thread} close={() => setModal(null)} />}
      {modal === "move" && (
        <MoveThreadDialog
          thread={thread}
          projects={shell?.projects ?? []}
          close={() => setModal(null)}
        />
      )}
      {modal === "delete" && <ThreadDeleteDialog thread={thread} close={() => setModal(null)} />}
    </div>
  );
}
