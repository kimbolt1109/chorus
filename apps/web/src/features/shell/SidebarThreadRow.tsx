import type { ProviderProfile, Thread } from "@chorus/core";
import { memo, type DragEvent } from "react";

import { Link } from "@/features/routing/Link";
import { Button } from "@/ui/controls/Button";
import { Icon } from "@/ui/icons/Icon";

import { ThreadActionsMenu } from "./ThreadActionsMenu";
import { ThreadState } from "./ThreadState";
import { wakeLabel, wakeTitle } from "./threadSnooze";
import { GroupVoice, Voice } from "./Voice";

export type ThreadListVariant = "active" | "snoozed" | "settled";

/** What a row reports. They must be the same functions on every render, or no row is skipped. */
export interface ThreadRowHandlers {
  startDrag(thread: Thread, event: DragEvent<HTMLAnchorElement>): void;
  dragOver(thread: Thread, event: DragEvent<HTMLAnchorElement>): void;
  drop(thread: Thread, event: DragEvent<HTMLAnchorElement>): void;
  endDrag(): void;
  reuseWorktree(thread: Thread): void;
  quickAction(thread: Thread): void;
}

/** One thread in the sidebar, drawn again only when something it shows has changed. */
export const SidebarThreadRow = memo(function SidebarThreadRow({
  thread,
  profile,
  variant,
  age,
  current,
  over,
  dragging,
  quickLabel,
  handlers,
}: {
  thread: Thread;
  profile: ProviderProfile | undefined;
  variant: ThreadListVariant;
  /** The age as text, not the time: the clock ticks far more often than the text changes. */
  age: string | undefined;
  current: boolean;
  over: boolean;
  dragging: boolean;
  quickLabel: string | undefined;
  handlers: ThreadRowHandlers;
}) {
  const title = thread.title || "Untitled thread";
  return (
    <div
      className="nav-item-row"
      data-thread-id={thread.id}
      data-over={over || undefined}
      data-dragging={dragging || undefined}
      data-quick={quickLabel !== undefined || undefined}
    >
      <Link
        className="nav-item nav-item--thread"
        href={"/t/" + encodeURIComponent(thread.id)}
        aria-current={current ? "page" : undefined}
        draggable={variant === "active"}
        onDragStart={(event) => handlers.startDrag(thread, event)}
        onDragOver={(event) => handlers.dragOver(thread, event)}
        onDrop={(event) => handlers.drop(thread, event)}
        onDragEnd={handlers.endDrag}
      >
        {profile ? <Voice profile={profile} /> : <GroupVoice icon="thread" />}
        <span className="nav-item__main" title={title}>
          {title}
        </span>
        <span className="nav-item__tail">
          {variant === "active" && thread.pinned && (
            <Icon name="pin" size="sm" className="nav-item__pin" />
          )}
          {variant === "active" && <ThreadState thread={thread} age={age} />}
          {variant === "snoozed" && (
            <span className="nav-item__meta" title={wakeTitle(thread.snoozedUntil)}>
              {wakeLabel(thread.snoozedUntil)}
            </span>
          )}
        </span>
      </Link>
      {quickLabel !== undefined && (
        <Button
          variant="ghost"
          className="thread-row__quick"
          onClick={() => handlers.quickAction(thread)}
        >
          {quickLabel}
        </Button>
      )}
      <ThreadActionsMenu
        thread={thread}
        label={"Thread options: " + title}
        triggerClassName="thread-row__actions"
        onReuseWorktree={() => handlers.reuseWorktree(thread)}
      />
    </div>
  );
});
