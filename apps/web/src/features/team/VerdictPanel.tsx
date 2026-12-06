import type { ProviderEntry, ReviewVerdict, TeamTask } from "@chorus/core";
import { useState, type CSSProperties } from "react";

import { Link } from "@/features/routing/Link";
import { Badge } from "@/ui/display/Badge";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";

import { latestReview } from "./board";

/** Reviewer verdicts section displayed below the task board, matching Studio's Reviews panel. */
export function VerdictPanel({
  tasks,
  providers,
  passScore,
  maxReviewRounds,
}: {
  tasks: readonly TeamTask[];
  providers: readonly ProviderEntry[];
  passScore: number;
  maxReviewRounds: number;
}) {
  const reviewedTasks = tasks.filter((task) => task.verdicts.length > 0);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (reviewedTasks.length === 0) return null;

  const priorityTask =
    reviewedTasks.find(
      (task) =>
        task.status === "in_review" ||
        task.status === "reviewed" ||
        task.status === "escalated" ||
        task.status === "failed",
    ) ?? reviewedTasks.at(-1);

  const activeTask =
    (selectedId !== null ? reviewedTasks.find((task) => task.id === selectedId) : undefined) ??
    priorityTask;

  if (activeTask === undefined) return null;

  const latest = latestReview(activeTask);

  return (
    <section className="reviews-section" aria-labelledby="team-reviews-heading">
      <div className="section-head">
        <h3 id="team-reviews-heading">Reviews</h3>
        <span className="faint">
          {activeTask.planned.id} {activeTask.planned.title}
          {latest.round !== null ? `, round ${latest.round} of ${maxReviewRounds}` : ""}
        </span>
        <span className="spacer" />
        <span className="faint">
          Pass needs <span className="num">{passScore}</span> from every reviewer
        </span>
      </div>

      {reviewedTasks.length > 1 && (
        <div className="reviews-picker" role="group" aria-label="Reviewed tasks">
          {reviewedTasks.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="btn btn--ghost reviews-picker__btn"
              aria-pressed={entry.id === activeTask.id}
              onClick={() => setSelectedId(entry.id)}
            >
              <span className="mono">{entry.planned.id}</span>
              <span>{entry.planned.title}</span>
            </button>
          ))}
        </div>
      )}

      <VerdictCards verdicts={latest.verdicts} providers={providers} passScore={passScore} />
    </section>
  );
}

/** Grid of individual reviewer verdict cards, reusable in VerdictPanel and TaskDialog. */
export function VerdictCards({
  verdicts,
  providers,
  passScore,
  singleColumn = false,
}: {
  verdicts: readonly ReviewVerdict[];
  providers: readonly ProviderEntry[];
  passScore: number;
  singleColumn?: boolean;
}) {
  return (
    <div className={singleColumn ? "verdicts verdicts--stack" : "verdicts"}>
      {verdicts.map((verdict) => {
        const provider = providers.find((entry) => entry.profile.id === verdict.reviewer.profileId);
        const passed = verdict.decision === "pass";
        const scorePassed = verdict.score >= passScore;
        const reviewerLabel = provider?.profile.label ?? verdict.reviewer.profileId;

        return (
          <article
            className="verdict"
            data-decision={verdict.decision}
            key={verdict.id}
            aria-label={`Verdict from ${reviewerLabel}: ${passed ? "Pass" : "Fail"}, ${verdict.score} out of 100`}
          >
            <div className="verdict__head">
              {provider ? (
                <ProviderBadge
                  {...badgeForProfile(provider.profile)}
                  model={verdict.reviewer.model}
                />
              ) : (
                <ProviderBadge
                  provider="acp"
                  label={verdict.reviewer.profileId}
                  model={verdict.reviewer.model}
                />
              )}
              <span className="spacer" />
              <span className="faint num">Round {verdict.round}</span>
              <Badge variant={passed ? "success" : "danger"}>
                <Icon name={passed ? "check" : "x"} size="sm" />
                {passed ? "Pass" : "Fail"}
              </Badge>
            </div>

            <div className="verdict__body">
              <div className="score">
                <span className="score__num num">{verdict.score}</span>
                <span className="score__of">/ 100</span>
                <div
                  className="scorebar"
                  role="meter"
                  aria-label={`${reviewerLabel} review score, pass threshold ${passScore}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={verdict.score}
                  data-pass={scorePassed}
                  style={
                    {
                      "--v": Math.min(100, Math.max(0, verdict.score)),
                      "--pass": `${Math.min(100, Math.max(0, passScore))}%`,
                    } as CSSProperties
                  }
                >
                  <span className="scorebar__fill" style={{ width: `${verdict.score}%` }} />
                  <span
                    className="scorebar__threshold"
                    style={{ left: `${passScore}%` }}
                    title={`Pass threshold: ${passScore}`}
                    aria-hidden="true"
                  />
                </div>
              </div>

              <p className="verdict__summary">{verdict.summary}</p>

              {verdict.issues.length > 0 && (
                <ul className="issues">
                  {verdict.issues.map((issue, index) => (
                    <li className="issue" key={`${issue.severity}-${issue.file ?? ""}-${index}`}>
                      <Badge variant={severityVariant(issue.severity)}>{issue.severity}</Badge>
                      <span className="issue__desc">{issue.description}</span>
                      {issue.file && (
                        <span className="issue__loc mono">
                          {issue.file}
                          {issue.line !== undefined ? `:${issue.line}` : ""}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {verdict.threadId && (
                <div className="verdict__foot">
                  <Link href={`/t/${encodeURIComponent(verdict.threadId)}`}>
                    Inspect review thread
                  </Link>
                </div>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}

function severityVariant(
  severity: ReviewVerdict["issues"][number]["severity"],
): "danger" | "warning" | "outline" | undefined {
  if (severity === "blocker") return "danger";
  if (severity === "major") return "warning";
  if (severity === "minor") return "outline";
  return undefined;
}
