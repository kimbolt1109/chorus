import type { TeamPlan, TeamRun } from "@chorus/core";
import { useState } from "react";

import { Button } from "@/ui/controls/Button";
import { Icon } from "@/ui/icons/Icon";

/** The plan gate: approve, or reject with feedback that returns to the conductor. */
export function PlanGate({
  plan,
  busy,
  onApprove,
  onReject,
}: {
  plan: TeamPlan | null;
  busy: boolean;
  onApprove(): void;
  onReject(feedback: string): void;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [feedback, setFeedback] = useState("");
  const trimmed = feedback.trim();

  return (
    <div className="gate" role="region" aria-label="Plan approval">
      <div className="gate__main">
        <span className="gate__label">
          <Icon name="alert-triangle" />
          <strong>Plan needs your approval</strong>
          <span className="muted">
            {plan ? `${plan.tasks.length} tasks. Nothing runs until you approve.` : ""}
          </span>
        </span>
      </div>
      {rejecting ? (
        <form
          className="gate__feedback"
          onSubmit={(event) => {
            event.preventDefault();
            if (trimmed === "") return;
            onReject(trimmed);
          }}
        >
          <label className="sr-only" htmlFor="plan-feedback">
            What should change?
          </label>
          <input
            id="plan-feedback"
            className="input"
            placeholder="What should change in the plan?"
            value={feedback}
            autoFocus
            onChange={(event) => setFeedback(event.target.value)}
          />
          <Button type="submit" disabled={trimmed === "" || busy}>
            Send feedback
          </Button>
          <Button variant="ghost" onClick={() => setRejecting(false)}>
            Back
          </Button>
        </form>
      ) : (
        <div className="gate__actions">
          <Button variant="ghost" disabled={busy} onClick={() => setRejecting(true)}>
            Request changes
          </Button>
          <Button
            variant="primary"
            icon="check"
            disabled={busy || plan === null}
            aria-keyshortcuts="Control+Enter"
            onClick={onApprove}
          >
            Approve plan
          </Button>
        </div>
      )}
    </div>
  );
}

/** The final gate: the summary and checks are in, so merge, open a PR, or keep the branch. */
export function FinalGate({
  run,
  busy,
  outcome,
  onFinish,
  onFeedback,
}: {
  run: TeamRun;
  busy: boolean;
  outcome: { commit: string | null; url: string | null } | null;
  onFinish(action: "merge" | "pull_request" | "keep_branch"): void;
  onFeedback(text: string): void;
}) {
  const [draft, setDraft] = useState("");
  const [feedbacking, setFeedbacking] = useState(false);
  const trimmed = draft.trim();

  return (
    <div className="gate" role="region" aria-label="Final approval">
      {outcome?.url && (
        <div className="notice" role="status">
          <Icon name="circle-check" />
          <p>
            Pull request opened.{" "}
            <a href={outcome.url} target="_blank" rel="noopener noreferrer">
              View it
            </a>
          </p>
        </div>
      )}
      {outcome && outcome.url === null && outcome.commit && (
        <div className="notice" role="status">
          <Icon name="circle-check" />
          <p>
            Merged as <code>{outcome.commit.slice(0, 12)}</code>.
          </p>
        </div>
      )}
      <div className="gate__main">
        <span className="gate__label">
          <Icon name="circle-check" />
          <strong>Work is ready</strong>
          <span className="muted">Integration checks passed. Choose how to finish.</span>
        </span>
      </div>
      {feedbacking ? (
        <form
          className="gate__feedback"
          onSubmit={(event) => {
            event.preventDefault();
            if (trimmed === "") return;
            onFeedback(trimmed);
          }}
        >
          <label className="sr-only" htmlFor="final-feedback">
            What still needs work?
          </label>
          <input
            id="final-feedback"
            className="input"
            placeholder="What still needs work?"
            value={draft}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button type="submit" disabled={trimmed === "" || busy}>
            Send back to the team
          </Button>
          <Button variant="ghost" onClick={() => setFeedbacking(false)}>
            Back
          </Button>
        </form>
      ) : (
        <div className="gate__actions">
          <Button variant="ghost" disabled={busy} onClick={() => setFeedbacking(true)}>
            Request changes
          </Button>
          <Button variant="primary" icon="branch" disabled={busy} onClick={() => onFinish("merge")}>
            Merge into {run.baseBranch ?? "main"}
          </Button>
          <Button disabled={busy} onClick={() => onFinish("pull_request")}>
            Open pull request
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => onFinish("keep_branch")}>
            Keep branch
          </Button>
        </div>
      )}
    </div>
  );
}
