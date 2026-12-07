import type { PermissionMode, ProviderEntry, WorkflowStep } from "@chorus/core";
import { useEffect, useState } from "react";

import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { Switch } from "@/ui/controls/Switch";

import { defaultModelRef } from "./automationModel";

const MODES: readonly PermissionMode[] = ["plan", "ask", "edits", "auto", "full"];

function newStepOfKind(
  kind: WorkflowStep["kind"],
  step: { id: string; title: string },
  providers: readonly ProviderEntry[],
): WorkflowStep {
  switch (kind) {
    case "agent": {
      const model = defaultModelRef(providers) ?? { profileId: "", model: "default" };
      return {
        ...step,
        kind: "agent",
        modelRef: model,
        mode: "plan",
        prompt: "",
        useWorktree: false,
      };
    }
    case "command":
      return {
        ...step,
        kind: "command",
        command: "",
        timeoutMs: 300_000,
        retryDelaysMinutes: [5, 20, 80],
      };
    case "approval":
      return {
        ...step,
        kind: "approval",
        prompt: "",
        questionKind: "approval",
        choices: ["Approve", "Reject"],
        requireReason: false,
      };
  }
}

export function WorkflowStepEditor({
  step,
  providers,
  onChange,
  onRemove,
  canRemove,
}: {
  step: WorkflowStep;
  providers: readonly ProviderEntry[];
  onChange(step: WorkflowStep): void;
  onRemove(): void;
  canRemove: boolean;
}) {
  const withBase = (patch: { id?: string; title?: string }): { id: string; title: string } => ({
    id: patch.id ?? step.id,
    title: patch.title ?? step.title,
  });

  const [retryDraft, setRetryDraft] = useState(
    step.kind === "command" ? step.retryDelaysMinutes.join(", ") : "",
  );
  const [choicesDraft, setChoicesDraft] = useState(
    step.kind === "approval" ? step.choices.join(", ") : "",
  );

  useEffect(() => {
    if (step.kind === "command") {
      setRetryDraft(step.retryDelaysMinutes.join(", "));
    } else if (step.kind === "approval") {
      setChoicesDraft(step.choices.join(", "));
    }
    // Reset raw comma drafts only when the step changes kind, not on every keystroke.
  }, [step.kind]);

  return (
    <fieldset className="automation-step">
      <legend>
        <span className="mono">{step.id}</span> {step.title || "Untitled step"}
      </legend>
      <div className="automation-form-row">
        <Input
          label="Step id"
          value={step.id}
          mono
          onChange={(event) => onChange({ ...step, id: event.target.value })}
        />
        <Input
          label="Title"
          value={step.title}
          onChange={(event) => onChange({ ...step, title: event.target.value })}
        />
        <Select
          label="Kind"
          value={step.kind}
          onChange={(event) => {
            const kind = event.target.value as WorkflowStep["kind"];
            if (kind !== step.kind) onChange(newStepOfKind(kind, withBase({}), providers));
          }}
        >
          <option value="command">Command</option>
          <option value="agent">Agent</option>
          <option value="approval">Approval</option>
        </Select>
      </div>

      {step.kind === "command" && (
        <>
          <Input
            label="Command"
            value={step.command}
            mono
            onChange={(event) => onChange({ ...step, command: event.target.value })}
          />
          <div className="automation-form-row">
            <Input
              label="Timeout (ms)"
              type="number"
              min={1_000}
              max={3_600_000}
              value={step.timeoutMs}
              onChange={(event) =>
                onChange({ ...step, timeoutMs: Number(event.target.value) || 300_000 })
              }
            />
            <Input
              label="Retry delays (minutes)"
              value={retryDraft}
              onChange={(event) => {
                const raw = event.target.value;
                setRetryDraft(raw);
                onChange({
                  ...step,
                  retryDelaysMinutes: raw
                    .split(",")
                    .map((entry) => entry.trim())
                    .filter((entry) => entry !== "")
                    .map((entry) => Number(entry))
                    .filter((entry) => Number.isInteger(entry) && entry >= 0 && entry <= 1440)
                    .slice(0, 5),
                });
              }}
            />
          </div>
        </>
      )}

      {step.kind === "agent" && (
        <>
          <div className="automation-form-row">
            <Select
              label="Provider"
              value={step.modelRef.profileId}
              onChange={(event) =>
                onChange({
                  ...step,
                  modelRef: { ...step.modelRef, profileId: event.target.value },
                })
              }
            >
              {providers
                .filter((entry) => entry.profile.enabled)
                .map((entry) => (
                  <option key={entry.profile.id} value={entry.profile.id}>
                    {entry.profile.label}
                  </option>
                ))}
            </Select>
            <Input
              label="Model"
              value={step.modelRef.model}
              mono
              list={`models-${step.id}`}
              onChange={(event) =>
                onChange({ ...step, modelRef: { ...step.modelRef, model: event.target.value } })
              }
            />
            <Select
              label="Mode"
              value={step.mode}
              onChange={(event) =>
                onChange({ ...step, mode: event.target.value as PermissionMode })
              }
            >
              {MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {mode}
                </option>
              ))}
            </Select>
          </div>
          <datalist id={`models-${step.id}`}>
            {providers
              .flatMap((entry) => entry.status?.models ?? [])
              .map((model) => (
                <option key={model.id} value={model.id} />
              ))}
          </datalist>
          <label className="field">
            <span className="field__label">Prompt</span>
            <textarea
              className="input"
              rows={4}
              value={step.prompt}
              onChange={(event) => onChange({ ...step, prompt: event.target.value })}
            />
          </label>
          <Switch
            checked={step.useWorktree}
            label="Use a separate worktree"
            onChange={(useWorktree) => onChange({ ...step, useWorktree })}
          />
        </>
      )}

      {step.kind === "approval" && (
        <>
          <label className="field">
            <span className="field__label">Prompt</span>
            <textarea
              className="input"
              rows={3}
              value={step.prompt}
              onChange={(event) => onChange({ ...step, prompt: event.target.value })}
            />
          </label>
          <div className="automation-form-row">
            <Select
              label="Question kind"
              value={step.questionKind}
              onChange={(event) =>
                onChange({
                  ...step,
                  questionKind: event.target.value as "approval" | "choice" | "input",
                })
              }
            >
              <option value="approval">Approval</option>
              <option value="choice">Choice</option>
              <option value="input">Input</option>
            </Select>
            <Input
              label="Choices (comma separated)"
              value={choicesDraft}
              onChange={(event) => {
                const raw = event.target.value;
                setChoicesDraft(raw);
                onChange({
                  ...step,
                  choices: raw
                    .split(",")
                    .map((entry) => entry.trim())
                    .filter((entry) => entry !== ""),
                });
              }}
            />
          </div>
          <Switch
            checked={step.requireReason}
            label="Require a written reason"
            onChange={(requireReason) => onChange({ ...step, requireReason })}
          />
        </>
      )}

      <div className="automation-card__actions">
        <Button variant="ghost" icon="trash" onClick={onRemove} disabled={!canRemove}>
          Remove step
        </Button>
      </div>
    </fieldset>
  );
}
