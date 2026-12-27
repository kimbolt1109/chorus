import type { ProviderEntry, Thread } from "@chorus/core";
import { useState } from "react";

import type { Route } from "@/features/routing/routes";

import { relativeAge } from "./activityTime";
import { reorderIds } from "./sidebarSections";
import {
  SidebarThreadRow,
  type ThreadListVariant,
  type ThreadRowHandlers,
} from "./SidebarThreadRow";
import { useStableHandlers } from "./useStableHandlers";

/** The one-click action beside each row of a list, such as Wake. */
export interface ThreadQuickAction {
  label: string;
  onSelect(thread: Thread): void;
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
  quickAction?: ThreadQuickAction;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const currentId = route.name === "thread" ? route.threadId : undefined;

  function endDrag() {
    setDragging(null);
    setOver(null);
  }

  const handlers = useStableHandlers<ThreadRowHandlers>({
    startDrag(thread, event) {
      setDragging(thread.id);
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", thread.id);
    },
    dragOver(thread, event) {
      if (dragging === null || dragging === thread.id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setOver(thread.id);
    },
    drop(thread, event) {
      event.preventDefault();
      endDrag();
      if (dragging === null) return;
      const order = threads.map((entry) => entry.id);
      const next = reorderIds(order, dragging, thread.id);
      if (next.join() !== order.join()) onReorder(next);
    },
    endDrag,
    reuseWorktree: onReuseWorktree,
    quickAction: (thread) => quickAction?.onSelect(thread),
  });

  if (threads.length === 0) {
    return empty === undefined ? null : <p className="sidebar__empty">{empty}</p>;
  }

  return (
    <>
      {threads.map((thread) => (
        <SidebarThreadRow
          key={thread.id}
          thread={thread}
          profile={providers.get(thread.profileId)?.profile}
          variant={variant}
          age={
            variant === "active" && thread.status === "idle"
              ? relativeAge(thread.updatedAt, now)
              : undefined
          }
          current={currentId === thread.id}
          over={over === thread.id}
          dragging={dragging === thread.id}
          quickLabel={quickAction?.label}
          handlers={handlers}
        />
      ))}
    </>
  );
}
