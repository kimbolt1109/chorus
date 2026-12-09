import type { ProviderEntry, Thread } from "@chorus/core";
import { useState, type DragEvent } from "react";

import { Link } from "@/features/routing/Link";
import type { Route } from "@/features/routing/routes";
import { Button } from "@/ui/controls/Button";
import { Icon } from "@/ui/icons/Icon";

import { reorderIds } from "./sidebarSections";
import { ThreadActionsMenu } from "./ThreadActionsMenu";
import { ThreadState } from "./ThreadState";
import { wakeLabel, wakeTitle } from "./threadSnooze";
import { GroupVoice, Voice } from "./Voice";

export type ThreadListVariant = "active" | "snoozed" | "settled";

export interface ThreadQuickAction {
  label: string;
  onSelect(): void;
}

export function SidebarThreads({
  threads,
  variant,
  route,
  providers,
  now,
  empty,
  onReorder,
  onReuseWorktree,
  quickAction,
}: {
  threads: readonly Thread[];
  variant: ThreadListVariant;
  route: Route;
  providers: ReadonlyMap<string, ProviderEntry>;
  now: number;
  empty?: string;
  onReorder(threadIds: string[]): void;
  onReuseWorktree(thread: Thread): void;
  quickAction?(thread: Thread): ThreadQuickAction | null;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const currentId = route.name === "thread" ? route.threadId : undefined;
  const order = threads.map((thread) => thread.id);

  if (threads.length === 0) {
    return empty === undefined ? null : <p className="sidebar__empty">{empty}</p>;
  }

  function startDrag(thread: Thread, event: DragEvent<HTMLAnchorElement>) {
    setDragging(thread.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", thread.id);
  }

  function dragOver(thread: Thread, event: DragEvent<HTMLAnchorElement>) {
    if (dragging === null || dragging === thread.id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setOver(thread.id);
  }

  function drop(thread: Thread, event: DragEvent<HTMLAnchorElement>) {
    event.preventDefault();
    const dragged = dragging;
    setDragging(null);
    setOver(null);
    if (dragged === null) return;
    const next = reorderIds(order, dragged, thread.id);
    if (next.join() !== order.join()) onReorder(next);
  }

  function endDrag() {
    setDragging(null);
    setOver(null);
  }

  return (
    <>
      {threads.map((thread) => {
        const profile = providers.get(thread.profileId)?.profile;
        const title = thread.title || "Untitled thread";
        const action = quickAction?.(thread) ?? null;
        return (
          <div
            key={thread.id}
            className="nav-item-row"
            data-thread-id={thread.id}
            data-over={over === thread.id || undefined}
            data-dragging={dragging === thread.id || undefined}
            data-quick={action !== null || undefined}
          >
            <Link
              className="nav-item nav-item--thread"
              href={"/t/" + encodeURIComponent(thread.id)}
              aria-current={currentId === thread.id ? "page" : undefined}
              draggable={variant === "active"}
              onDragStart={(event) => startDrag(thread, event)}
              onDragOver={(event) => dragOver(thread, event)}
              onDrop={(event) => drop(thread, event)}
              onDragEnd={endDrag}
            >
              {profile ? <Voice profile={profile} /> : <GroupVoice icon="thread" />}
              <span className="nav-item__main" title={title}>
                {title}
              </span>
              <span className="nav-item__tail">
                {variant === "active" && thread.pinned && (
                  <Icon name="pin" size="sm" className="nav-item__pin" />
                )}
                {variant === "active" && <ThreadState thread={thread} now={now} />}
                {variant === "snoozed" && (
                  <span className="nav-item__meta" title={wakeTitle(thread.snoozedUntil)}>
                    {wakeLabel(thread.snoozedUntil)}
                  </span>
                )}
              </span>
            </Link>
            {action !== null && (
              <Button variant="ghost" className="thread-row__quick" onClick={action.onSelect}>
                {action.label}
              </Button>
            )}
            <ThreadActionsMenu
              thread={thread}
              label={"Thread options: " + title}
              triggerClassName="thread-row__actions"
              onReuseWorktree={() => onReuseWorktree(thread)}
            />
          </div>
        );
      })}
    </>
  );
}
