import type { Reflection } from "@chorus/core";

import { Link } from "@/features/routing/Link";
import { relativeAge } from "@/features/shell/activityTime";
import { Button } from "@/ui/controls/Button";
import { Spinner } from "@/ui/display/Spinner";

/** The runs Uriel looked at, what each one taught, and what the look cost. */
export function ReflectionList({
  reflections,
  now,
  busy,
  onLearn,
}: {
  reflections: readonly Reflection[];
  now: number;
  busy: boolean;
  onLearn(runId: string): void;
}) {
  return (
    <ul className="playbook-list">
      {reflections.map((entry) => (
        <li className="playbook-look" key={entry.id}>
          <div className="playbook-look__head">
            <Link className="playbook-look__goal" href={`/team/${encodeURIComponent(entry.runId)}`}>
              {entry.goal}
            </Link>
            <span className="playbook-lesson__meta">{relativeAge(entry.at, now)} ago</span>
          </div>
          {entry.status === "running" ? (
            <p className="playbook-look__note">
              <Spinner /> Looking for a lesson…
            </p>
          ) : (
            <p className="playbook-look__note">{entry.note}</p>
          )}
          <p className="playbook-lesson__meta">{outcome(entry)}</p>
          {entry.status === "failed" && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => onLearn(entry.runId)}
              aria-label={`Try again: ${entry.goal}`}
            >
              Try again
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function outcome(entry: Reflection): string {
  if (entry.status === "running") return entry.model.model;
  if (entry.status === "failed") return "Did not finish";
  const count = entry.lessonIds.length;
  const lessons = count === 0 ? "No lesson" : count === 1 ? "1 lesson" : `${count} lessons`;
  const tokens = (entry.inputTokens + entry.outputTokens).toLocaleString("en-US");
  return `${lessons} · ${tokens} tokens · ${entry.model.model}`;
}
