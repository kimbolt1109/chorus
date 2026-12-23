import type { LessonView } from "@chorus/core";

import { sidePercent } from "./playbookModel";

/** Both sides of a trial on one scale: how many tasks passed review the first time. */
export function TrialBars({ trial }: { trial: LessonView["trial"] }) {
  return (
    <div className="playbook-trial">
      <div className="playbook-trial__title">Passed review the first time</div>
      <Side label="With the lesson" side={trial.used} strong />
      <Side label="Without it" side={trial.heldBack} />
    </div>
  );
}

function Side({
  label,
  side,
  strong,
}: {
  label: string;
  side: { passed: number; total: number };
  strong?: boolean;
}) {
  const percent = sidePercent(side);
  return (
    <div className="playbook-side">
      <span className="playbook-side__label">{label}</span>
      <div
        className="playbook-track"
        role="meter"
        aria-label={`${label}: ${side.passed} of ${side.total} tasks`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div
          className={strong ? "playbook-fill playbook-fill--strong" : "playbook-fill"}
          style={{ width: `${percent}%` }}
        />
      </div>
      <span className="playbook-side__count">
        {side.total === 0 ? "none yet" : `${side.passed} of ${side.total}`}
      </span>
    </div>
  );
}
