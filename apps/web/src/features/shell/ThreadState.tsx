import type { Thread } from "@chorus/core";

import { DotCharacter } from "@/ui/display/DotCharacter";

import { relativeAge } from "./activityTime";

/** The Uriel mark at 16 px, speaking while an agent works (LEDGER: the mark moves only then). */
export function SpeakingMark({ label }: { label: string }) {
  return <DotCharacter sprite="uriel" state="speaking" size={16} label={label} />;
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
          <SpeakingMark label={label} />
          {verbose && <span aria-hidden="true">{label}</span>}
        </span>
      );
    }
    case "waiting":
      return (
        <span className="thread-state thread-state--waiting">
          <span className="rail-dot" aria-hidden="true" />
          <span className={verbose ? undefined : "sr-only"}>Needs approval</span>
        </span>
      );
    case "error":
      return (
        <span className="thread-state thread-state--error">
          <span className="rail-dot rail-dot--danger" aria-hidden="true" />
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
