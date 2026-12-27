import {
  pickAssignee,
  spendTableEvenly,
  validateTeamPlan,
  workerPreferences,
  type Difficulty,
  type ModelRef,
  type PlannedTask,
  type ProviderEntry,
  type RoutingContext,
  type TeamOptions,
  type TeamPlan,
  type TeamTask,
} from "@chorus/core";
import { useEffect, useState } from "react";

import { useShortcut } from "@/features/palette/useShortcut";
import { platformModifier } from "@/lib/keyboard";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { Badge } from "@/ui/display/Badge";
import { Icon } from "@/ui/icons/Icon";

import { TaskDag } from "./TaskDag";
import { DifficultyMeter } from "./TeamBoard";
import { continueWriting, useTeamDraft } from "./useTeamDraft";

const DIFFICULTIES: readonly Difficulty[] = ["easy", "medium", "hard", "hardest"];

/** Plan approval gate: full task table, assignees, inline plan editor, DAG, risks, Mod+Enter approve. */
export function PlanGate({
  runId,
  plan,
  options,
  tasks,
  providers,
  busy,
  onApprove,
  onReject,
  onAssign,
  onOpenTask,
}: {
  runId: string;
  plan: TeamPlan | null;
  options: TeamOptions;
  tasks: readonly TeamTask[];
  providers: readonly ProviderEntry[];
  busy: boolean;
  onApprove(editedPlan?: TeamPlan): Promise<boolean>;
  onReject(feedback: string): Promise<boolean>;
  onAssign(taskId: string, assignee: ModelRef | null): Promise<boolean>;
  onOpenTask(taskId: string): void;
}) {
  const [editing, setEditing] = useState(false);
  const [draftPlan, setDraftPlan] = useState<TeamPlan | null>(plan);
  const [dirty, setDirty] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const feedback = useTeamDraft(runId);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    if (!dirty) setDraftPlan(plan);
  }, [plan, dirty]);

  const activePlan = draftPlan ?? plan;
  const trimmedFeedback = feedback.text.trim();
  const [cameWithText] = useState(trimmedFeedback !== "");
  // With feedback in the field, the key may be meant to send it.
  const canApproveByKey = trimmedFeedback === "";

  async function approve() {
    if (busy || activePlan === null) return;
    if (dirty) {
      const check = validateTeamPlan(activePlan);
      if (!check.ok) {
        setPlanError(check.reason);
        return;
      }
      const blank = activePlan.tasks.find((t) => t.title.trim() === "" || t.brief.trim() === "");
      if (blank) {
        setPlanError(
          blank.title.trim() === ""
            ? `Task "${blank.id}" needs a title.`
            : `Task "${blank.id}" needs a brief.`,
        );
        return;
      }
    }
    setPlanError(null);
    await onApprove(dirty ? activePlan : undefined);
  }

  const approveByKey = () => {
    if (canApproveByKey) void approve();
  };
  useShortcut("Mod+Enter", approveByKey, { decides: true });

  async function reject() {
    if (busy || trimmedFeedback === "") return;
    const ok = await onReject(trimmedFeedback);
    if (ok) feedback.removeSent(feedback.text);
  }

  function updateTask(index: number, patch: Partial<PlannedTask>) {
    if (activePlan === null) return;
    setDraftPlan({
      ...activePlan,
      tasks: activePlan.tasks.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    });
    setDirty(true);
    setPlanError(null);
  }

  function moveTask(index: number, delta: -1 | 1) {
    if (activePlan === null) return;
    const target = index + delta;
    const current = activePlan.tasks[index];
    const swapped = activePlan.tasks[target];
    if (current === undefined || swapped === undefined) return;
    const nextTasks = [...activePlan.tasks];
    nextTasks[index] = swapped;
    nextTasks[target] = current;
    setDraftPlan({ ...activePlan, tasks: nextTasks });
    setDirty(true);
  }

  function removeTask(index: number) {
    if (activePlan === null || activePlan.tasks.length <= 1) return;
    const removed = activePlan.tasks[index];
    if (removed === undefined) return;
    setDraftPlan({
      ...activePlan,
      tasks: activePlan.tasks
        .filter((_, idx) => idx !== index)
        .map((item) => ({
          ...item,
          dependsOn: item.dependsOn.filter((dep) => dep !== removed.id),
        })),
    });
    setDirty(true);
    setPlanError(null);
  }

  const modelChoices = providers
    .filter(({ profile }) => profile.enabled)
    .flatMap((entry) =>
      (entry.status?.models ?? []).map((model) => ({
        value: `${entry.profile.id}|${model.id}`,
        label: `${entry.profile.label} · ${model.label || model.id}`,
      })),
    );
  const taskByPlannedId = new Map(tasks.map((task) => [task.planned.id, task]));
  const routing: RoutingContext = {
    profiles: providers.map(({ profile, capabilities, status }) => ({
      profile,
      capabilities,
      models: status?.models,
    })),
    quota: Object.fromEntries(providers.map(({ profile, quota }) => [profile.id, quota])),
    activeSessions: {},
    now: Date.now(),
    cutoffPercent: options.usageCutoffPercent,
    usageReserve: options.usageReserve,
  };

  const table = spendTableEvenly(options.routing, routing);

  return (
    <section className="gate-stage" aria-label="Plan approval">
      <div className="gate-stage__grid">
        <div className="gate-stage__main">
          {activePlan === null ? (
            <div className="notice">
              <Icon name="info" />
              <p>Waiting for the conductor to submit a plan.</p>
            </div>
          ) : (
            <>
              <div className="section-head">
                <h3>Plan</h3>
                <span className="faint">
                  {editing
                    ? "Edit titles, briefs, difficulty, or order before approving"
                    : "Review tasks and assignees before work starts"}
                </span>
                <span className="spacer" />
                <span className="faint num">{activePlan.tasks.length} tasks</span>
              </div>

              <p className="plan-summary">{activePlan.summary}</p>

              {planError && (
                <div className="notice notice--danger" role="alert">
                  <Icon name="alert-circle" />
                  <p>{planError}</p>
                </div>
              )}

              <div className="plan" role="list" aria-label="Planned tasks">
                {activePlan.tasks.map((planned, index) => {
                  const runtimeTask = taskByPlannedId.get(planned.id);
                  const assignee = runtimeTask?.assignee ?? null;
                  const assigneeValue = assignee ? `${assignee.profileId}|${assignee.model}` : "";
                  const hasAssignee = modelChoices.some((opt) => opt.value === assigneeValue);
                  const suggested = pickAssignee(
                    workerPreferences(
                      table,
                      planned.topology === "pipeline" && planned.stages?.[0] !== undefined
                        ? planned.stages[0]
                        : planned,
                    ),
                    routing,
                  );
                  const isExpanded = expandedId === planned.id;

                  return (
                    <div className="plan__row" role="listitem" key={planned.id}>
                      <span className="plan__n">{planned.id}</span>

                      <div className="plan__info">
                        {editing ? (
                          <div className="plan__edit-fields">
                            <label className="sr-only" htmlFor={`plan-title-${planned.id}`}>
                              Title for {planned.id}
                            </label>
                            <input
                              id={`plan-title-${planned.id}`}
                              className="input"
                              value={planned.title}
                              onChange={(event) => updateTask(index, { title: event.target.value })}
                            />
                            <label className="sr-only" htmlFor={`plan-brief-${planned.id}`}>
                              Brief for {planned.id}
                            </label>
                            <textarea
                              id={`plan-brief-${planned.id}`}
                              className="textarea plan__edit-brief"
                              rows={2}
                              value={planned.brief}
                              onChange={(event) => updateTask(index, { brief: event.target.value })}
                            />
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="plan__title-btn"
                            aria-expanded={isExpanded}
                            onClick={() => setExpandedId(isExpanded ? null : planned.id)}
                          >
                            <span className="plan__title">{planned.title}</span>
                          </button>
                        )}

                        <div className="plan__sub">
                          <Badge variant="outline">{planned.kind}</Badge>
                          {planned.topology !== "pipeline" && (
                            <Badge variant={planned.topology === "solo" ? undefined : "accent"}>
                              {planned.topology === "best_of_n"
                                ? `best of ${planned.n ?? 2}`
                                : planned.topology}
                            </Badge>
                          )}
                          {planned.topology === "pipeline" && planned.stages !== undefined && (
                            <Badge variant="accent">
                              pipeline · {planned.stages.length} stages
                            </Badge>
                          )}
                          {planned.dependsOn.length > 0 && (
                            <span>After {planned.dependsOn.join(", ")}</span>
                          )}
                        </div>
                      </div>

                      <div className="plan__controls">
                        {!editing && runtimeTask && (
                          <select
                            className="select plan__assignee"
                            aria-label={`Assignee for ${planned.id}`}
                            disabled={busy}
                            value={assigneeValue}
                            onChange={(event) => {
                              const [profileId, model] = event.target.value.split("|");
                              if (profileId && model) {
                                void onAssign(runtimeTask.id, { profileId, model });
                              } else {
                                void onAssign(runtimeTask.id, null);
                              }
                            }}
                          >
                            <option value="">
                              {suggested ? `Auto route · ${suggested.model}` : "Auto route"}
                            </option>
                            {assignee !== null && !hasAssignee && (
                              <option value={assigneeValue}>
                                {assignee.profileId} · {assignee.model}
                              </option>
                            )}
                            {modelChoices.map((choice) => (
                              <option key={choice.value} value={choice.value}>
                                {choice.label}
                              </option>
                            ))}
                          </select>
                        )}

                        {editing ? (
                          <div className="plan__edit-actions">
                            <select
                              className="select"
                              aria-label={`Difficulty for ${planned.id}`}
                              value={planned.difficulty}
                              onChange={(event) =>
                                updateTask(index, { difficulty: event.target.value as Difficulty })
                              }
                            >
                              {DIFFICULTIES.map((level) => (
                                <option key={level} value={level}>
                                  {level}
                                </option>
                              ))}
                            </select>
                            <Button
                              variant="ghost"
                              icon="chevron-up"
                              aria-label={`Move ${planned.id} up`}
                              disabled={index === 0}
                              onClick={() => moveTask(index, -1)}
                            />
                            <Button
                              variant="ghost"
                              icon="chevron-down"
                              aria-label={`Move ${planned.id} down`}
                              disabled={index === activePlan.tasks.length - 1}
                              onClick={() => moveTask(index, 1)}
                            />
                            <Button
                              variant="ghost"
                              icon="x"
                              aria-label={`Remove ${planned.id}`}
                              disabled={activePlan.tasks.length <= 1}
                              onClick={() => removeTask(index)}
                            />
                          </div>
                        ) : (
                          <DifficultyMeter difficulty={planned.difficulty} />
                        )}
                      </div>

                      {!editing && isExpanded && (
                        <div className="plan__detail">
                          <div>
                            <h4>Brief</h4>
                            <p>{planned.brief}</p>
                          </div>
                          <div>
                            <h4>Acceptance</h4>
                            <ul>
                              {planned.acceptance.map((criterion, idx) => (
                                <li key={idx}>{criterion}</li>
                              ))}
                            </ul>
                          </div>
                          {planned.topology === "pipeline" && planned.stages !== undefined && (
                            <div>
                              <h4>Stages</h4>
                              <ol className="pipeline-stages">
                                {planned.stages.map((stage, stageIndex) => (
                                  <li className="pipeline-stage" key={stage.id}>
                                    <span className="pipeline-stage__head">
                                      <span className="mono">{stageIndex + 1}</span>
                                      <span>{stage.title}</span>
                                      <Badge variant="outline">{stage.kind}</Badge>
                                      <span className="faint">{stage.difficulty}</span>
                                    </span>
                                  </li>
                                ))}
                              </ol>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <aside className="gate-stage__side" aria-label="Plan context">
          {tasks.length > 0 && (
            <section className="side-card">
              <h4>Dependencies</h4>
              <TaskDag tasks={tasks} providers={providers} compact onOpenTask={onOpenTask} />
            </section>
          )}
          {activePlan !== null && activePlan.risks.length > 0 && (
            <section className="side-card">
              <h4>Risks flagged by conductor</h4>
              <ul className="risk-list">
                {activePlan.risks.map((risk, index) => (
                  <li key={index}>{risk}</li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>

      <div className="gate" role="region" aria-label="Plan actions">
        <div className="gate__feedback">
          <label className="gate__label" htmlFor="plan-feedback">
            Feedback for the conductor
          </label>
          <textarea
            id="plan-feedback"
            className="textarea"
            rows={2}
            placeholder="Required to reject. Describe what should change."
            ref={cameWithText ? continueWriting : undefined}
            value={feedback.text}
            onChange={(event) => feedback.setText(event.target.value)}
          />
        </div>
        <div className="gate__actions">
          <Button
            variant="danger"
            disabled={busy || trimmedFeedback === ""}
            onClick={() => void reject()}
          >
            Reject with feedback
          </Button>
          <Button
            icon="edit"
            disabled={busy || activePlan === null}
            onClick={() => setEditing((current) => !current)}
          >
            {editing ? "Done editing" : "Edit plan"}
          </Button>
          <Button
            variant="primary"
            icon="check"
            aria-keyshortcuts={canApproveByKey ? `${platformModifier()}+Enter` : undefined}
            disabled={busy || activePlan === null}
            onClick={() => void approve()}
          >
            Approve plan
            {canApproveByKey && <Kbd keys="Mod+Enter" />}
          </Button>
        </div>
      </div>
    </section>
  );
}
