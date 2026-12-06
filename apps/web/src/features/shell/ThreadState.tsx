import type { Thread } from "@chorus/core";

import { Icon } from "@/ui/icons/Icon";

import { relativeAge } from "./activityTime";

export function RunningIndicator({ label = "Running" }: { label?: string }) {
  return (
    <span className="eq" role="img" aria-label={label}>
      <i />
      <i />
      <i />
    </span>
  );
}

export function ThreadState({
  thread,
  now,
  verbose,
}: {
  thread: Thread;
  now: number;
  verbose?: boolean;
}) {
  switch (thread.status) {
    case "starting":
    case "running": {
      const label = thread.status === "starting" ? "Starting" : "Running";
      return (
        <span className="thread-state thread-state--running">
          <RunningIndicator label={label} />
          {verbose && <span aria-hidden="true">{label}</span>}
        </span>
      );
    }
    case "waiting":
      return (
        <span className="thread-state thread-state--waiting">
          <Icon name="alert-circle" />
          <span className={verbose ? undefined : "sr-only"}>Needs approval</span>
        </span>
      );
    case "error":
      return (
        <span className="thread-state thread-state--error">
          <Icon name="circle-x" />
          <span className={verbose ? undefined : "sr-only"}>Failed</span>
        </span>
      );
    case "stopped":
      return <span className="nav-item__meta">Stopped</span>;
    case "idle": {
      const age = relativeAge(thread.updatedAt, now);
      return (
        <span className="nav-item__meta">
          <span className={verbose ? undefined : "sr-only"}>Idle</span>
          {!verbose && age && (
            <time dateTime={thread.updatedAt}>
              <span aria-hidden="true">{age}</span>
              <span className="sr-only">, updated {age} ago</span>
            </time>
          )}
        </span>
      );
    }
  }
}
