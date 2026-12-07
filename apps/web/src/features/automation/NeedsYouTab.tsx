import type { HumanQuestion, WorkflowRun } from "@chorus/core";
import { useState } from "react";

import { relativeAge } from "@/features/shell/activityTime";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { Badge } from "@/ui/display/Badge";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { questionChoices, whenLabel } from "./automationModel";

type Notify = ReturnType<typeof useToast>;

export function NeedsYouTab({
  questions,
  runs,
  client,
  toast,
}: {
  questions: readonly HumanQuestion[];
  runs: readonly WorkflowRun[];
  client: RpcClient;
  toast: Notify;
}) {
  const open = questions.filter((question) => question.status === "open");
  const resolved = questions.filter((question) => question.status !== "open").slice(0, 10);
  const now = Date.now();

  return (
    <div className="automation__panel">
      {open.length === 0 ? (
        <EmptyState
          title="Nothing needs you"
          description="Approvals and questions from workflows wait here until you answer them."
          icon="circle-check"
        />
      ) : (
        <div className="automation__list">
          {open.map((question) => (
            <QuestionCard
              key={question.id}
              question={question}
              run={runs.find((run) => run.id === question.workflowRunId)}
              client={client}
              toast={toast}
            />
          ))}
        </div>
      )}
      {resolved.length > 0 && (
        <section className="automation__section">
          <h2>Recently resolved</h2>
          <div className="automation__list">
            {resolved.map((question) => (
              <article className="automation-card" key={question.id}>
                <div className="automation-card__head">
                  <strong>{question.title}</strong>
                  <Badge variant={question.status === "answered" ? "success" : "outline"}>
                    {question.status === "answered" ? "Answered" : "Cancelled"}
                  </Badge>
                </div>
                <p className="faint">
                  {question.workflowName} ·{" "}
                  {relativeAge(question.resolvedAt ?? question.createdAt, now) ?? "just now"} ago
                </p>
                {question.answer !== null && (
                  <p>
                    Answer: <span className="mono">{question.answer}</span>
                  </p>
                )}
                {question.reason !== null && <p className="faint">Reason: {question.reason}</p>}
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function QuestionCard({
  question,
  run,
  client,
  toast,
}: {
  question: HumanQuestion;
  run: WorkflowRun | undefined;
  client: RpcClient;
  toast: Notify;
}) {
  const choices = questionChoices(question);
  const [choice, setChoice] = useState(question.kind === "input" ? "" : (choices[0] ?? ""));
  const [answer, setAnswer] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(): Promise<void> {
    const answerText = question.kind === "input" ? answer.trim() : choice;
    if (answerText === "") return;
    if (question.requireReason && reason.trim() === "") {
      setError("A written reason is required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await client.call("humanQueue.answer", {
        questionId: question.id,
        answer: answerText,
        ...(reason.trim() === "" ? {} : { reason: reason.trim() }),
      });
      const rejected = question.kind === "approval" && answerText.trim().toLowerCase() === "reject";
      toast({
        kind: rejected ? "warning" : "success",
        title: rejected ? "Approval rejected" : "Answer sent",
        message: rejected
          ? `The workflow run stopped at "${question.title}".`
          : `The workflow continues past "${question.title}".`,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not answer the question.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="automation-card" aria-labelledby={`question-${question.id}`}>
      <div className="automation-card__head">
        <div>
          <p className="faint">{question.workflowName}</p>
          <h2 id={`question-${question.id}`}>{question.title}</h2>
        </div>
        <Badge variant="warning">Needs you</Badge>
      </div>
      <p className="automation-card__prompt">{question.prompt}</p>
      {run !== undefined && (
        <p className="faint">
          Step {run.stepIndex + 1} · {run.workflowName} · {whenLabel(question.createdAt)}
        </p>
      )}
      {question.kind === "input" ? (
        <label className="field">
          <span className="field__label">Answer</span>
          <textarea
            className="input"
            rows={3}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            aria-label={`Answer ${question.title}`}
          />
        </label>
      ) : (
        <div
          className="automation__choices"
          role="group"
          aria-label={`Choices for ${question.title}`}
        >
          {choices.map((option) => (
            <Button
              key={option}
              variant={choice === option ? "primary" : "secondary"}
              aria-pressed={choice === option}
              onClick={() => setChoice(option)}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
      <label className="field">
        <span className="field__label">
          Reason {question.requireReason ? "(required)" : "(optional)"}
        </span>
        <textarea
          className="input"
          rows={2}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          aria-label={`Reason for ${question.title}`}
        />
      </label>
      {error !== null && (
        <p className="field__error" role="alert">
          <Icon name="alert-circle" size="sm" />
          {error}
        </p>
      )}
      <div className="automation-card__actions">
        <Button
          variant="primary"
          onClick={() => void submit()}
          loading={busy}
          disabled={question.kind === "input" ? answer.trim() === "" : choice === ""}
        >
          Submit answer
        </Button>
      </div>
    </article>
  );
}
