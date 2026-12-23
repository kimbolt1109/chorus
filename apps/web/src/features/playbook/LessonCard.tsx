import type { LessonAction, LessonView, PlaybookSnapshot } from "@chorus/core";

import { Button } from "@/ui/controls/Button";

import { audienceLabel, trialProgress, whereLabel } from "./playbookModel";
import { TrialBars } from "./TrialBars";

/** One lesson: the rule first, then why, how its trial is going, and what can be done with it. */
export function LessonCard({
  snapshot,
  view,
  busy,
  onDecide,
  onEdit,
}: {
  snapshot: PlaybookSnapshot;
  view: LessonView;
  busy: boolean;
  onDecide(action: LessonAction): void;
  onEdit(): void;
}) {
  const { lesson, trial } = view;
  const measured = trial.used.total + trial.heldBack.total > 0;
  return (
    <li className="playbook-lesson">
      <p className="playbook-lesson__rule">{lesson.rule}</p>
      <p className="playbook-lesson__meta">
        {whereLabel(view)} · {audienceLabel(lesson)}
      </p>
      {lesson.why !== "" && <p className="playbook-lesson__why">{lesson.why}</p>}
      {(lesson.status === "trial" || measured) && <TrialBars trial={trial} />}
      {lesson.status === "trial" && (
        <p className="playbook-lesson__meta">{trialProgress(snapshot, view)}</p>
      )}
      {lesson.decision !== null && lesson.status !== "trial" && (
        <p className="playbook-lesson__meta">{lesson.decision.reason}</p>
      )}
      <div className="playbook-lesson__actions">
        <LessonActions view={view} busy={busy} onDecide={onDecide} onEdit={onEdit} />
      </div>
    </li>
  );
}

function LessonActions({
  view,
  busy,
  onDecide,
  onEdit,
}: {
  view: LessonView;
  busy: boolean;
  onDecide(action: LessonAction): void;
  onEdit(): void;
}) {
  const { role, status, rule, results } = view.lesson;
  // Every card has the same buttons, so each one names its lesson for a screen reader.
  const action = (
    label: string,
    run: () => void,
    variant: "primary" | "secondary" | "ghost" = "ghost",
  ) => (
    <Button
      variant={variant}
      disabled={busy}
      onClick={run}
      aria-label={`${label}: ${rule}`}
      key={label}
    >
      {label}
    </Button>
  );
  const edit = action("Edit", onEdit);
  switch (status) {
    case "proposed":
      // One run makes one plan, so a planner lesson has nothing to be compared with.
      return role === "planner"
        ? [
            action("Use it", () => onDecide("use"), "primary"),
            action("Discard", () => onDecide("retire")),
          ]
        : [
            action("Try it", () => onDecide("try"), "primary"),
            action("Use it now", () => onDecide("use")),
            action("Discard", () => onDecide("retire")),
          ];
    case "trial":
      return [
        action("Use it now", () => onDecide("use"), "secondary"),
        action("Retire", () => onDecide("retire")),
        edit,
      ];
    case "in_use":
      return [
        action("Retire", () => onDecide("retire"), "secondary"),
        // A lesson that already won its trial needs no second one; the user's own has had none.
        ...(role === "builder" && results.length === 0
          ? [action("Put on trial", () => onDecide("try"))]
          : []),
        edit,
      ];
    case "retired":
      return [
        ...(role === "planner" ? [] : [action("Try it again", () => onDecide("try"), "secondary")]),
        action("Use it", () => onDecide("use")),
        action("Delete", () => onDecide("delete")),
      ];
  }
}
