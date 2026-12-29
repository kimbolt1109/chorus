import type { TaskCheck } from "@chorus/core";

import { Badge } from "@/ui/display/Badge";
import { CodeBlock } from "@/ui/display/CodeBlock";
import { Icon } from "@/ui/icons/Icon";

/** Uriel's own check before each review round: a real result beside the builder's own report. */
export function TaskCheckNote({ checks }: { checks: readonly TaskCheck[] }) {
  const latest = checks.at(-1);
  if (latest === undefined) return null;
  const failed = checks.filter((check) => !check.passed).at(-1);
  return (
    <div className="stack">
      <h4>Check before review</h4>
      <ul className="task-checks" aria-label="Checks before review">
        {checks.map((check) => (
          <li key={check.round}>
            <span className="faint">Round {check.round}</span>
            <Badge variant={check.passed ? "success" : "danger"}>
              <Icon name={check.passed ? "check" : "x"} size="sm" />
              {check.passed ? "Passed" : "Failed"}
            </Badge>
          </li>
        ))}
      </ul>
      {failed !== undefined && (
        <details>
          <summary>
            What failed in round {failed.round} (<span className="mono">{failed.command}</span>)
          </summary>
          <CodeBlock code={failed.tail} />
        </details>
      )}
    </div>
  );
}
