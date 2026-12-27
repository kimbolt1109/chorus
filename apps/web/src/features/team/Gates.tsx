import {
  withoutOpenQuestions,
  type ProviderEntry,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";
import { useState, type ReactNode } from "react";

import { useShortcut } from "@/features/palette/useShortcut";
import { platformModifier } from "@/lib/keyboard";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { Badge } from "@/ui/display/Badge";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";

import { latestReview, progress } from "./board";
import { RunQuestions } from "./OpenQuestions";
import { continueWriting, useTeamDraft } from "./useTeamDraft";

/** Final approval gate: conductor summary, task verdict summary, Mod+Enter merge, PR, keep, feedback. */
export function FinalGate({
  run,
  tasks,
  providers,
  busy,
  onFinish,
  onFeedback,
}: {
  run: TeamRun;
  tasks: readonly TeamTask[];
  providers: readonly ProviderEntry[];
  busy: boolean;
  onFinish(action: "merge" | "pull_request" | "keep_branch"): Promise<boolean>;
  onFeedback(text: string): Promise<boolean>;
}) {
  const draft = useTeamDraft(run.id);
  const trimmed = draft.text.trim();
  // A message that was being written when the run got here is most likely about this decision.
  const [feedbackOpen, setFeedbackOpen] = useState(trimmed !== "");
  const stats = progress(tasks);

  const mergeByKey = () => {
    if (!busy && !feedbackOpen) void onFinish("merge");
  };
  useShortcut("Mod+Enter", mergeByKey, { decides: true });

  async function submitFeedback() {
    if (busy || trimmed === "") return;
    const ok = await onFeedback(trimmed);
    if (ok) {
      draft.removeSent(draft.text);
      setFeedbackOpen(false);
    }
  }

  return (
    <section className="gate-stage" aria-label="Final approval">
      <div className="gate-stage__main gate-stage__main--final">
        <section className="final-block" aria-labelledby="conductor-summary-heading">
          <div className="section-head">
            <h3 id="conductor-summary-heading">Summary from the conductor</h3>
            <span className="spacer" />
            <span className="faint num">
              {stats.merged} of {stats.total} tasks merged
            </span>
          </div>
          <div className="card card--pad final-prose">
            {run.summary ? (
              renderSummary(withoutOpenQuestions(run.summary))
            ) : (
              <p className="muted">Choose how to finish this run.</p>
            )}
          </div>
        </section>

        <RunQuestions tasks={tasks} feedbackSent={run.feedback.length > 0} />

        {tasks.length > 0 && (
          <section className="final-block" aria-labelledby="final-verdicts-heading">
            <div className="section-head">
              <h3 id="final-verdicts-heading">Tasks and verdicts</h3>
            </div>
            <div className="tasklist">
              {tasks.map((task) => {
                const review = latestReview(task);
                const workerProvider = providers.find(
                  (entry) => entry.profile.id === task.assignee?.profileId,
                );
                return (
                  <div className="tasklist__row" key={task.id}>
                    <span className="plan__n">{task.planned.id}</span>
                    <span className="tasklist__title">{task.planned.title}</span>
                    {workerProvider && (
                      <ProviderBadge
                        provider={badgeForProfile(workerProvider.profile).provider}
                        label={workerProvider.profile.label}
                        markOnly
                      />
                    )}
                    <span className="scores">
                      {review.verdicts.map((verdict) => {
                        const revProvider = providers.find(
                          (entry) => entry.profile.id === verdict.reviewer.profileId,
                        );
                        return (
                          <span
                            key={verdict.id}
                            className="scorechip"
                            data-pass={verdict.score >= run.options.passScore}
                          >
                            {revProvider ? revProvider.profile.label : verdict.reviewer.profileId}{" "}
                            <span className="num">{verdict.score}</span>
                          </span>
                        );
                      })}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <div className="gate gate--final" role="region" aria-label="Finish actions">
        {feedbackOpen ? (
          <form
            className="gate__feedback-row"
            onSubmit={(event) => {
              event.preventDefault();
              void submitFeedback();
            }}
          >
            <div className="gate__feedback">
              <label className="gate__label" htmlFor="final-feedback">
                Feedback for the conductor
              </label>
              <textarea
                id="final-feedback"
                className="textarea"
                rows={2}
                placeholder="What still needs work?"
                ref={continueWriting}
                value={draft.text}
                onChange={(event) => draft.setText(event.target.value)}
              />
            </div>
            <div className="gate__actions">
              <Button variant="ghost" disabled={busy} onClick={() => setFeedbackOpen(false)}>
                Back
              </Button>
              <Button type="submit" variant="primary" disabled={busy || trimmed === ""}>
                Send feedback
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="branchflow">
              {run.integrationBranch && (
                <Badge mono>
                  <Icon name="branch" size="sm" />
                  {run.integrationBranch}
                </Badge>
              )}
              {run.integrationBranch && run.baseBranch && (
                <Icon name="corner-down-right" size="sm" />
              )}
              {run.baseBranch && <Badge mono>{run.baseBranch}</Badge>}
            </div>
            <span className="spacer" />
            <div className="gate__actions">
              <Button variant="ghost" disabled={busy} onClick={() => setFeedbackOpen(true)}>
                Send feedback
              </Button>
              <Button disabled={busy} onClick={() => void onFinish("keep_branch")}>
                Keep branch
              </Button>
              <Button disabled={busy} onClick={() => void onFinish("pull_request")}>
                Open PR
              </Button>
              <Button
                variant="primary"
                icon="branch"
                aria-keyshortcuts={`${platformModifier()}+Enter`}
                disabled={busy}
                onClick={() => void onFinish("merge")}
              >
                Merge into {run.baseBranch ?? "main"}
                <Kbd keys="Mod+Enter" />
              </Button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

/** Renders conductor markdown summary cleanly into paragraphs, headings, lists and inline code. */
function renderSummary(text: string): ReactNode[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading !== null) {
      blocks.push(<h4 key={blocks.length}>{renderInlineCode(heading[2] ?? "")}</h4>);
      i += 1;
      continue;
    }
    const listMatch = /^\s*([-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (listMatch !== null) {
      const ordered = /\d/.test(listMatch[1] ?? "");
      const items: ReactNode[] = [];
      while (i < lines.length) {
        const next = /^\s*([-*]|\d+[.)])\s+(.*)$/.exec(lines[i] ?? "");
        if (next === null) break;
        items.push(<li key={items.length}>{renderInlineCode(next[2] ?? "")}</li>);
        i += 1;
      }
      const Tag = ordered ? "ol" : "ul";
      blocks.push(<Tag key={blocks.length}>{items}</Tag>);
      continue;
    }
    const para: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      (lines[i] ?? "").trim() !== "" &&
      !/^(#{1,4}\s|\s*([-*]|\d+[.)])\s)/.test(lines[i] ?? "")
    ) {
      para.push(lines[i] ?? "");
      i += 1;
    }
    blocks.push(<p key={blocks.length}>{renderInlineCode(para.join(" "))}</p>);
  }
  return blocks;
}

function renderInlineCode(text: string): ReactNode[] {
  return text.split(/(`[^`]+`)/g).map((part, index) =>
    part.startsWith("`") && part.endsWith("`") ? (
      <code className="mono" key={index}>
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}
