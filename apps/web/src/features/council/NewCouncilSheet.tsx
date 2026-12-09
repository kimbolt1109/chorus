import type { CouncilFormat } from "@chorus/core";
import { useEffect, useId, useRef, useState } from "react";

import { navigate } from "@/features/routing/routes";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import { groupSummary, limitRows, planSeats, readinessFor } from "./councilPlan";
import { FORMAT_HINTS, FORMAT_LABELS, FORMAT_ORDER } from "./councilView";
import { Chip } from "./parts";
import "./Council.css";
import "./NewCouncil.css";

/** Closes the sheet when the click lands on the scrim, that is, outside the sheet's own box. */
function useScrimClose(onClose: () => void) {
  useEffect(() => {
    const close = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.classList.contains("council-sheet")) return;
      const box = target.getBoundingClientRect();
      const inside =
        event.clientX >= box.left &&
        event.clientX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom;
      if (!inside) onClose();
    };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [onClose]);
}

/**
 * Ask a council: a question, optional context, a format and a group. Shows what the choice will
 * use before it starts, and which groups cannot run the chosen format.
 */
export function NewCouncilSheet({
  initialProjectId,
  onClose,
}: {
  /** The project the council starts in; undefined picks the first project. */
  initialProjectId?: string | null;
  onClose(): void;
}) {
  const { client } = useRpc();
  const { data: shell } = useShell();
  const { preferences } = usePreferences();
  const toast = useToast();
  const ids = useId();
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const [question, setQuestion] = useState("");
  const [context, setContext] = useState("");
  const [contextOpen, setContextOpen] = useState(false);
  const [format, setFormat] = useState<CouncilFormat>("council");
  const [choice, setChoice] = useState<string | null>(null);
  const [projectChoice, setProjectChoice] = useState<string | null | undefined>(initialProjectId);
  const [starting, setStarting] = useState(false);

  useScrimClose(onClose);
  useEffect(() => questionRef.current?.focus(), []);

  const providers = shell?.providers ?? [];
  const projects = shell?.projects ?? [];
  const projectId = projectChoice === undefined ? (projects[0]?.id ?? null) : projectChoice;
  const groups = preferences.groups;
  const rows = groups.map((group) => ({ group, ...readinessFor(group, format, providers) }));
  const preferred =
    rows.find((row) => row.group.id === preferences.defaultGroupId && row.ready) ??
    rows.find((row) => row.ready);
  const selected = rows.find((row) => row.group.id === choice && row.ready) ?? preferred;
  const plan = selected === undefined ? null : planSeats(selected.group, format);
  const limits = plan === null ? [] : limitRows(plan, format, providers);
  const contextLines = context
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const canStart = question.trim() !== "" && (groups.length === 0 || selected !== undefined);

  async function start() {
    if (!canStart || starting) return;
    setStarting(true);
    try {
      const council = await client.call("councils.start", {
        question: question.trim(),
        ...(context.trim() === "" ? {} : { context: context.trim() }),
        projectId,
        groupId: selected?.group.id ?? null,
        format,
      });
      onClose();
      navigate(`/council/${encodeURIComponent(council.id)}`);
    } catch (failure) {
      toast({
        kind: "danger",
        title: "Could not start the council",
        message: failure instanceof Error ? failure.message : "Try again.",
      });
      setStarting(false);
    }
  }

  return (
    <Dialog title="New council" className="council-sheet" hideHeading onDismiss={onClose}>
      <header className="council-sheet__head">
        <h2 className="council-title" aria-hidden="true">
          New council
        </h2>
        <button className="council-icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="x" size="lg" />
        </button>
      </header>

      <div className="council-field">
        <label className="council-field__label" htmlFor={`${ids}-question`}>
          Question
        </label>
        <textarea
          ref={questionRef}
          id={`${ids}-question`}
          className="council-input council-input--area"
          value={question}
          maxLength={20_000}
          onChange={(event) => setQuestion(event.target.value)}
        />
      </div>

      <div className="council-field">
        <span className="council-field__label">Context</span>
        <div className="council-chips">
          <span className="council-picker">
            <select
              aria-label="Project"
              value={projectId ?? ""}
              onChange={(event) =>
                setProjectChoice(event.target.value === "" ? null : event.target.value)
              }
            >
              <option value="">No project</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
            <Icon name="chevron-down" />
          </span>
          {contextLines.map((line, index) => (
            <Chip key={index} mono>
              {line}
            </Chip>
          ))}
          <button
            type="button"
            className="council-btn council-btn--quiet council-btn--chip"
            aria-expanded={contextOpen}
            onClick={() => setContextOpen(!contextOpen)}
          >
            Add context
          </button>
        </div>
        {contextOpen && (
          <>
            <textarea
              className="council-input council-input--area"
              aria-label="Context notes"
              value={context}
              maxLength={200_000}
              onChange={(event) => setContext(event.target.value)}
            />
            <p className="council-field__hint">One item per line, added to the question.</p>
          </>
        )}
      </div>

      <div className="council-field">
        <span className="council-field__label" id={`${ids}-format`}>
          Format
        </span>
        <div
          className="council-seg council-seg--fill"
          role="group"
          aria-labelledby={`${ids}-format`}
        >
          {FORMAT_ORDER.map((entry) => (
            <button
              key={entry}
              type="button"
              className="council-seg__item"
              aria-pressed={format === entry}
              onClick={() => setFormat(entry)}
            >
              {FORMAT_LABELS[entry]}
            </button>
          ))}
        </div>
        <p className="council-field__hint">{FORMAT_HINTS[format]}</p>
      </div>

      <div className="council-field">
        <span className="council-field__label" id={`${ids}-group`}>
          Group
        </span>
        <div className="council-picklist" role="radiogroup" aria-labelledby={`${ids}-group`}>
          {groups.length === 0 ? (
            <button type="button" className="council-pick" role="radio" aria-checked="true">
              <Check />
              <span className="council-pick__body">
                <span className="council-pick__title">Available models</span>
                <span className="council-pick__sub">
                  No group is saved yet, so the models that are available now answer.
                </span>
              </span>
            </button>
          ) : (
            rows.map((row) => (
              <button
                key={row.group.id}
                type="button"
                className="council-pick"
                role="radio"
                aria-checked={selected?.group.id === row.group.id}
                aria-disabled={row.ready ? undefined : true}
                onClick={() => row.ready && setChoice(row.group.id)}
              >
                <Check />
                <span className="council-pick__body">
                  <span className="council-pick__title">{row.group.name}</span>
                  <span className="council-pick__sub">
                    {row.ready
                      ? groupSummary(row.group, format, providers)
                      : (row.reason ?? "This group cannot run this format.")}
                  </span>
                </span>
                {row.ready && <Chip tone="ok">Ready</Chip>}
              </button>
            ))
          )}
        </div>
      </div>

      {limits.length > 0 && (
        <div className="council-field">
          <div className="council-field__row">
            <span className="council-field__label">What this will use</span>
            {format === "fugu" && (
              <span className="council-field__hint">
                One pass. If verification fails, Fugu runs one more.
              </span>
            )}
          </div>
          <div className="council-cols-2">
            {limits.map((row) => (
              <div
                key={row.profileId}
                className={
                  row.percent !== null && row.percent >= 75
                    ? "council-limit council-limit--near"
                    : "council-limit"
                }
              >
                <span>
                  {row.label} · {row.turns} {row.turns === 1 ? "turn" : "turns"}
                </span>
                {row.percent !== null && (
                  <>
                    <span className="council-limit__pct">{row.percent}%</span>
                    <div className="council-limit__track">
                      <div className="council-limit__fill" style={{ width: `${row.percent}%` }} />
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <footer className="council-sheet__foot">
        <button type="button" className="council-btn council-btn--quiet" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="council-btn council-btn--primary"
          disabled={!canStart || starting}
          aria-busy={starting || undefined}
          onClick={() => void start()}
        >
          {starting ? "Starting…" : "Start council"}
        </button>
      </footer>
    </Dialog>
  );
}

function Check() {
  return (
    <span className="council-check council-check--radio" aria-hidden="true">
      <Icon name="check" />
    </span>
  );
}
