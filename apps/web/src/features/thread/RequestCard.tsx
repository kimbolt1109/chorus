import type { RequestDecision, RequestOption, RequestState, RuntimeRequest } from "@chorus/core";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { useShortcut } from "@/features/palette/useShortcut";
import { Icon } from "@/ui/icons/Icon";

import { approvalRisk, type ApprovalRiskLevel } from "./approvalRisk";
import { useWorkspaceRoot } from "./useWorkspaceRoot";

import "./ApprovalCard.css";

const RISK_LABEL: Record<ApprovalRiskLevel, string> = {
  read: "Read-only",
  change: "Changes project",
  risky: "Risky",
};

/** A command or path this short sits in the question line as code; anything longer gets a block. */
const INLINE_DETAIL_MAX = 72;

/** On a risky request the safe choice goes last (primary position); "always allow" waits behind More. */
const RISKY_RANK: Record<RequestOption["kind"], number> = {
  allow_always: 0,
  allow_once: 1,
  reject_always: 2,
  reject_once: 3,
};

/** Keyboard shortcuts for the three usual decisions, offered in the tooltip and to assistive tech. */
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

function formatWait(openedAt: string, nowMs: number): string {
  const opened = Date.parse(openedAt);
  if (!Number.isFinite(opened)) return "";
  const totalSeconds = Math.max(0, Math.floor((nowMs - opened) / 1_000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `Waiting ${mins}:${String(secs).padStart(2, "0")}`;
}

/** What the agent asked for, in the words the dock gives under the question. */
function whyLine(request: Extract<RuntimeRequest, { kind: "approval" }>): string {
  switch (request.subject) {
    case "command":
      return "The agent wants to run this command.";
    case "file_change":
      return "The agent wants to change these files.";
    case "plan_exit":
      return "The agent wants to leave plan mode and start editing.";
    default:
      return "The agent needs your permission to continue.";
  }
}

export function RequestCard({
  request,
  onDecide,
  busy,
  allowApproval = true,
  enableShortcuts = true,
}: {
  request: RequestState;
  busy: boolean;
  onDecide(decision: RequestDecision): void;
  allowApproval?: boolean;
  enableShortcuts?: boolean;
}) {
  const titleId = useId();
  const [singleAnswers, setSingleAnswers] = useState<Record<string, string>>({});
  const [multiAnswers, setMultiAnswers] = useState<Record<string, string[]>>({});
  const [freeText, setFreeText] = useState<Record<string, string>>({});
  const [validationError, setValidationError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showMore, setShowMore] = useState(false);
  const workspaceRoot = useWorkspaceRoot();

  const isOpen = request.status === "open";
  const body = request.request;
  const approvalOptions =
    isOpen && body.kind === "approval"
      ? body.options.filter(({ kind }) => allowApproval || !isAllow(kind))
      : [];
  const risk = isOpen && body.kind === "approval" ? approvalRisk(body, workspaceRoot) : null;
  const risky = risk?.level === "risky";
  const allowOnce = approvalOptions.find((option) => option.kind === "allow_once");
  const allowAlways = approvalOptions.find((option) => option.kind === "allow_always");
  const rejectOnce = approvalOptions.find((option) => option.kind === "reject_once");
  const safeOption =
    rejectOnce ?? approvalOptions.find((option) => option.kind === "reject_always");
  const shortcutActive = isOpen && body.kind === "approval" && !busy && enableShortcuts;
  // A one-key allow is a habit; a risky request should get a deliberate click instead.
  const allowShortcuts = shortcutActive && !risky;

  useShortcut(
    "Y",
    () => {
      if (allowOnce) onDecide({ type: "option", optionId: allowOnce.id });
    },
    { allowInEmptyInput: true, enabled: allowShortcuts && allowOnce !== undefined },
  );
  useShortcut(
    "A",
    () => {
      if (allowAlways) onDecide({ type: "option", optionId: allowAlways.id });
    },
    { allowInEmptyInput: true, enabled: allowShortcuts && allowAlways !== undefined },
  );
  useShortcut(
    "N",
    () => {
      if (rejectOnce) onDecide({ type: "option", optionId: rejectOnce.id });
    },
    { allowInEmptyInput: true, enabled: shortcutActive && rejectOnce !== undefined },
  );

  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [isOpen]);

  if (!isOpen) {
    return <ResolvedRequest request={request} />;
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (body.kind !== "question") return;
    const answers: Record<string, string> = {};
    let missingCount = 0;
    for (const question of body.questions) {
      const typed = (freeText[question.id] ?? "").trim();
      if (question.multiSelect) {
        const picked = multiAnswers[question.id] ?? [];
        const parts = [...picked, ...(typed ? [typed] : [])];
        answers[question.id] = parts.join(", ");
      } else {
        answers[question.id] = singleAnswers[question.id] ?? typed;
      }
      if ((answers[question.id] ?? "").trim() === "") missingCount += 1;
    }
    if (missingCount > 0) {
      setValidationError(
        missingCount === 1
          ? "Please answer the question before sending, or choose Skip."
          : `Please answer all ${missingCount} remaining questions before sending, or choose Skip.`,
      );
      return;
    }
    setValidationError(null);
    onDecide({ type: "answers", answers });
  }

  const waitLabel = formatWait(body.openedAt, nowMs);
  const canTuckAlways = risky && allowAlways !== undefined;
  const shownOptions = risky
    ? approvalOptions
        .filter((option) => showMore || option.kind !== "allow_always")
        .sort((a, b) => RISKY_RANK[a.kind] - RISKY_RANK[b.kind])
    : approvalOptions;
  const inlineDetail =
    body.kind === "approval" &&
    body.detail !== "" &&
    !body.detail.includes("\n") &&
    body.detail.length <= INLINE_DETAIL_MAX;

  function optionClass(option: RequestOption): string {
    if (risky) {
      if (option.id === safeOption?.id) return "btn btn--primary btn--mini";
      if (option.kind === "allow_always") return "btn btn--ghost btn--mini";
      return isAllow(option.kind) ? "btn btn--mini" : "btn btn--danger btn--mini";
    }
    if (option.kind === "allow_once") return "btn btn--primary btn--mini";
    return isAllow(option.kind) ? "btn btn--mini" : "btn btn--ghost btn--mini";
  }

  function shortcutFor(kind: RequestOption["kind"]): string | undefined {
    return risky && isAllow(kind) ? undefined : SHORTCUTS[kind];
  }

  return (
    <section
      className={"dock" + (risky ? " dock--risky" : "")}
      aria-labelledby={titleId}
      aria-busy={busy}
    >
      <div className="dock__main">
        <h3 className="dock__ask" id={titleId}>
          <span className="dock__dot" aria-hidden="true" />
          {body.title}
          {inlineDetail && <code>{body.detail}</code>}
        </h3>
        {body.kind === "approval" && risk && (
          <div className="dock__why">
            <span className={"dock__risk dock__risk--" + risk.level}>{RISK_LABEL[risk.level]}</span>
            {": "}
            {whyLine(body)}
            {waitLabel && <span className="dock__wait num">{waitLabel}</span>}
          </div>
        )}
        {body.kind === "question" && waitLabel && (
          <div className="dock__why">
            <span className="dock__wait num">{waitLabel}</span>
          </div>
        )}
      </div>

      {body.kind === "approval" ? (
        <>
          {risky && risk && (
            <ul className="dock__risks" aria-label="Why this is risky">
              {risk.reasons.map((reason) => (
                <li key={reason}>
                  <Icon name="alert-triangle" />
                  <span>{reason}</span>
                </li>
              ))}
            </ul>
          )}
          {body.detail !== "" && !inlineDetail && (
            <pre className="snippet dock__detail">{body.detail}</pre>
          )}
          {body.diff && <DiffPreview diff={body.diff} />}
          <div className="dock__actions">
            {canTuckAlways && (
              <button
                type="button"
                className="btn btn--ghost btn--mini"
                aria-expanded={showMore}
                disabled={busy}
                onClick={() => setShowMore((current) => !current)}
              >
                More options
              </button>
            )}
            {shownOptions.map((option) => {
              const shortcut = shortcutFor(option.kind);
              const label = option.label || VERB[option.kind];
              return (
                <button
                  key={option.id}
                  type="button"
                  className={optionClass(option)}
                  disabled={busy}
                  title={shortcut ? `${label} (${shortcut})` : undefined}
                  aria-keyshortcuts={shortcut}
                  onClick={() => onDecide({ type: "option", optionId: option.id })}
                >
                  {label}
                </button>
              );
            })}
            {(approvalOptions.length === 0 || (risky && safeOption === undefined)) && (
              <button
                type="button"
                className={risky ? "btn btn--primary btn--mini" : "btn btn--ghost btn--mini"}
                disabled={busy}
                onClick={() => onDecide({ type: "decline" })}
              >
                Deny
              </button>
            )}
          </div>
        </>
      ) : (
        <form className="dock__form" onSubmit={submit} noValidate>
          {body.questions.map((question) => (
            <fieldset className="dock__question" key={question.id}>
              <legend>{question.prompt}</legend>
              {question.choices.length > 0 && (
                <div className="dock__choices" id={titleId + "-" + question.id}>
                  {question.choices.map((choice) => {
                    const checked = question.multiSelect
                      ? (multiAnswers[question.id] ?? []).includes(choice)
                      : singleAnswers[question.id] === choice;
                    return (
                      <label className="check-row" key={choice}>
                        <input
                          type={question.multiSelect ? "checkbox" : "radio"}
                          name={question.id}
                          value={choice}
                          checked={checked}
                          onChange={() => {
                            setValidationError(null);
                            if (!question.multiSelect) {
                              setSingleAnswers((current) => ({
                                ...current,
                                [question.id]: choice,
                              }));
                              return;
                            }
                            setMultiAnswers((current) => {
                              const existing = current[question.id] ?? [];
                              const next = existing.includes(choice)
                                ? existing.filter((entry) => entry !== choice)
                                : [...existing, choice];
                              return { ...current, [question.id]: next };
                            });
                          }}
                        />
                        <span>{choice}</span>
                      </label>
                    );
                  })}
                </div>
              )}
              {question.allowFreeText && (
                <input
                  className="input"
                  aria-label={"Other: " + question.prompt}
                  placeholder="Or write your own answer"
                  value={freeText[question.id] ?? ""}
                  onChange={(event) => {
                    setValidationError(null);
                    setFreeText((current) => ({ ...current, [question.id]: event.target.value }));
                  }}
                />
              )}
            </fieldset>
          ))}
          {validationError && (
            <div className="notice notice--danger" role="alert">
              <Icon name="alert-circle" />
              <p>{validationError}</p>
            </div>
          )}
          <div className="dock__actions">
            <button type="submit" className="btn btn--primary btn--mini" disabled={busy}>
              Send answer
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--mini"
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
  const verdict =
    request.request.kind === "question"
      ? denied
        ? "Skipped"
        : "Answered"
      : denied
        ? "Denied"
        : "Allowed";
  const detail =
    request.request.kind === "approval"
      ? request.request.detail || request.request.title
      : request.request.questions.map((question) => question.prompt).join("; ");
  return (
    <div className={"resolved" + (denied ? " resolved--deny" : "")}>
      <Icon name={denied ? "circle-x" : "check"} />
      <span className="resolved__verdict">{verdict}</span>
      <code className="resolved__what truncate">{detail}</code>
    </div>
  );
}

/** The first changed region of a diff, so the card shows what the approval actually changes. */
function DiffPreview({ diff }: { diff: string }) {
  const lines = diff.split("\n");
  const shown = lines.slice(0, 12);
  const hidden = lines.length - shown.length;
  return (
    <pre className="snippet dock__diff" aria-label="Proposed changes">
      {shown.join("\n")}
      {hidden > 0 && `\n… ${hidden} more lines`}
    </pre>
  );
}

export function PendingHint({ count }: { count: number }): ReactNode {
  if (count === 0) return null;
  return (
    <span className="badge badge--warning">
      <Icon name="shield" /> {count} waiting
    </span>
  );
}
