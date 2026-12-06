import type { RequestDecision, RequestOption, RequestState, RuntimeRequest } from "@chorus/core";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import { Icon } from "@/ui/icons/Icon";

/** Keyboard shortcuts for the three usual decisions, shown on the buttons. */
const SHORTCUTS: Record<RequestOption["kind"], string | undefined> = {
  allow_once: "Y",
  allow_always: "A",
  reject_once: "N",
  reject_always: undefined,
};

const VERB: Record<RequestOption["kind"], string> = {
  allow_once: "Allow once",
  allow_always: "Allow always",
  reject_once: "Deny",
  reject_always: "Always deny",
};

function isAllow(kind: RequestOption["kind"]): boolean {
  return kind === "allow_once" || kind === "allow_always";
}

/** True when the decision ended the request without the agent getting what it asked for. */
export function isDenied(request: RequestState): boolean {
  const decision = request.decision;
  if (decision === null) return request.status !== "answered";
  return (
    decision.type === "decline" ||
    (decision.type === "option" && !isAllow(optionKind(request.request, decision.optionId)))
  );
}

function optionKind(request: RuntimeRequest, optionId: string): RequestOption["kind"] {
  if (request.kind !== "approval") return "reject_once";
  return request.options.find((option) => option.id === optionId)?.kind ?? "reject_once";
}

export function RequestCard({
  request,
  onDecide,
  busy,
}: {
  request: RequestState;
  busy: boolean;
  onDecide(decision: RequestDecision): void;
}) {
  const titleId = useId();
  const [questionAnswers, setQuestionAnswers] = useState<Record<string, string>>({});
  const [freeText, setFreeText] = useState<Record<string, string>>({});

  if (request.status !== "open") {
    return <ResolvedRequest request={request} />;
  }

  const body = request.request;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (body.kind === "question") {
      const answers: Record<string, string> = {};
      for (const question of body.questions) {
        const picked = questionAnswers[question.id];
        const typed = (freeText[question.id] ?? "").trim();
        if (question.multiSelect) {
          answers[question.id] =
            picked === undefined ? typed : [picked, typed].filter(Boolean).join(", ");
        } else {
          answers[question.id] = picked ?? typed;
        }
      }
      if (Object.values(answers).some((answer) => answer.trim() === "")) return;
      onDecide({ type: "answers", answers });
    }
  }

  return (
    <section className="approval" aria-labelledby={titleId} aria-busy={busy}>
      <div className="approval__head">
        <Icon name={body.kind === "approval" ? "shield" : "info"} />
        <h3 className="approval__title" id={titleId}>
          {body.title}
        </h3>
      </div>

      {body.kind === "approval" ? (
        <>
          <div className="approval__body">
            <p className="approval__why">
              {body.subject === "command"
                ? "The agent wants to run this command."
                : body.subject === "file_change"
                  ? "The agent wants to change these files."
                  : body.subject === "plan_exit"
                    ? "The agent wants to leave plan mode and start editing."
                    : "The agent needs your permission to continue."}
            </p>
            {body.detail !== "" && <pre className="snippet approval__detail">{body.detail}</pre>}
            {body.diff && <DiffPreview diff={body.diff} />}
          </div>
          <div className="approval__actions">
            {body.options.map((option) => {
              const allow = isAllow(option.kind);
              return (
                <button
                  key={option.id}
                  type="button"
                  className={
                    "btn " +
                    (allow ? (option.kind === "allow_once" ? "btn--primary" : "") : "btn--danger")
                  }
                  disabled={busy}
                  aria-keyshortcuts={SHORTCUTS[option.kind]}
                  onClick={() => onDecide({ type: "option", optionId: option.id })}
                >
                  {option.label || VERB[option.kind]}
                  {SHORTCUTS[option.kind] && <kbd>{SHORTCUTS[option.kind]}</kbd>}
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <form className="approval__body" onSubmit={submit}>
          {body.questions.map((question) => (
            <fieldset className="approval__question" key={question.id}>
              <legend>{question.prompt}</legend>
              {question.choices.length > 0 && (
                <div className="opts" id={titleId + "-" + question.id}>
                  {question.choices.map((choice) => (
                    <label className="check-row" key={choice}>
                      <input
                        type={question.multiSelect ? "checkbox" : "radio"}
                        name={question.id}
                        value={choice}
                        checked={
                          questionAnswers[question.id] === choice ||
                          (question.multiSelect &&
                            (questionAnswers[question.id] ?? "").split(", ").includes(choice))
                        }
                        onChange={() =>
                          setQuestionAnswers((current) => {
                            if (!question.multiSelect) return { ...current, [question.id]: choice };
                            const picked = new Set(
                              (current[question.id] ?? "").split(", ").filter(Boolean),
                            );
                            if (picked.has(choice)) picked.delete(choice);
                            else picked.add(choice);
                            return { ...current, [question.id]: [...picked].join(", ") };
                          })
                        }
                      />
                      <span>{choice}</span>
                    </label>
                  ))}
                </div>
              )}
              {question.allowFreeText && (
                <input
                  className="input"
                  aria-label={"Other: " + question.prompt}
                  placeholder="Or write your own answer"
                  value={freeText[question.id] ?? ""}
                  onChange={(event) =>
                    setFreeText((current) => ({ ...current, [question.id]: event.target.value }))
                  }
                />
              )}
            </fieldset>
          ))}
          <div className="approval__actions">
            <button type="submit" className="btn btn--primary" disabled={busy}>
              Send answer
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              disabled={busy}
              onClick={() => onDecide({ type: "decline", note: "Skipped the question" })}
            >
              Skip
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function ResolvedRequest({ request }: { request: RequestState }) {
  const denied = isDenied(request);
  const detail =
    request.request.kind === "approval"
      ? request.request.detail
      : request.request.questions.map((question) => question.prompt).join("; ");
  return (
    <div className={"resolved" + (denied ? " resolved--deny" : "")}>
      <Icon name={denied ? "circle-x" : "check"} />
      <span className="resolved__verdict">{denied ? "Denied" : "Allowed"}</span>
      <span className="resolved__what mono truncate">{detail}</span>
    </div>
  );
}

/** The first changed region of a diff, so the card shows what the approval actually changes. */
function DiffPreview({ diff }: { diff: string }) {
  const lines = diff.split("\n");
  const shown = lines.slice(0, 12);
  const hidden = lines.length - shown.length;
  return (
    <pre className="snippet approval__diff" aria-label="Proposed changes">
      {shown.join("\n")}
      {hidden > 0 && `\n… ${hidden} more lines`}
    </pre>
  );
}

export function PendingHint({ count }: { count: number }): ReactNode {
  if (count === 0) return null;
  return (
    <span className="badge badge--warning">
      <Icon name="shield" size="sm" /> {count} waiting
    </span>
  );
}
