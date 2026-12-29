import {
  PERMISSION_MODE_ORDER,
  type HumanQuestion,
  type PermissionMode,
  type ProviderEntry,
  type ScheduleDelivery,
  type ScheduleSpec,
  type Thread,
  type WorkflowDefinition,
  type WorkflowRun,
  type WorkflowStep,
} from "@chorus/core";

import { readyTools } from "@/features/models/modelAvailability";

/** Local date and time, or a plain label when nothing is scheduled. */
export function whenLabel(iso: string | null): string {
  if (iso === null) return "Not scheduled";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Not scheduled";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    date,
  );
}

export function scheduleSummary(spec: ScheduleSpec): string {
  switch (spec.kind) {
    case "interval":
      return spec.everyMinutes % 60 === 0
        ? `Every ${spec.everyMinutes / 60}h`
        : `Every ${spec.everyMinutes}m`;
    case "daily":
      return `Daily at ${spec.time}`;
    case "webhook":
      return "Local webhook";
  }
}

export function destinationLabel(
  destination: "new_thread" | "continue_thread" | "fresh_session",
): string {
  switch (destination) {
    case "new_thread":
      return "New thread";
    case "continue_thread":
      return "Continue thread";
    case "fresh_session":
      return "Fresh session";
  }
}

export function runStatusTone(
  status: WorkflowRun["status"],
): "accent" | "success" | "warning" | "danger" | "outline" {
  switch (status) {
    case "running":
      return "accent";
    case "completed":
      return "success";
    case "awaiting_human":
    case "paused":
    case "queued":
      return "warning";
    case "failed":
      return "danger";
    case "cancelled":
      return "outline";
  }
}

export function stepStatusLabel(status: WorkflowRun["stepStates"][number]["status"]): string {
  return status.replaceAll("_", " ");
}

export function deliveryStatusTone(
  status: ScheduleDelivery["status"],
): "success" | "warning" | "danger" | "outline" {
  switch (status) {
    case "started":
      return "success";
    case "coalesced":
      return "warning";
    case "failed":
      return "danger";
    case "skipped":
      return "outline";
  }
}

/** A run is still working (so it can be cancelled) while it is queued or active. */
export function isRunActive(run: WorkflowRun): boolean {
  return (
    run.status === "queued" ||
    run.status === "running" ||
    run.status === "awaiting_human" ||
    run.status === "paused"
  );
}

export function questionChoices(question: HumanQuestion): readonly string[] {
  return question.choices.length > 0 ? question.choices : ["Approve", "Reject"];
}

export function providerLabel(
  ref: { profileId: string; model: string } | null,
  providers: readonly ProviderEntry[],
): string {
  if (ref === null) return "No model";
  const provider = providers.find((entry) => entry.profile.id === ref.profileId);
  return `${provider?.profile.label ?? ref.profileId} · ${ref.model}`;
}

export function stepKindOf(
  definition: WorkflowDefinition | undefined,
  stepId: string,
): WorkflowStep["kind"] | null {
  return definition?.steps.find((step) => step.id === stepId)?.kind ?? null;
}

/** A 32-character webhook token; the server also fills an empty token on save. */
export function newWebhookToken(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

export interface AgentChoice {
  readonly modelRef: { profileId: string; model: string };
  readonly mode: PermissionMode;
}

/** The modes this tool can run in, strictest first; `current` stays on offer, so it can be seen. */
export function modeChoices(
  profileId: string,
  current: PermissionMode | null,
  providers: readonly ProviderEntry[],
): readonly PermissionMode[] {
  const supported = providers.find(({ profile }) => profile.id === profileId)?.capabilities
    .permissionModes;
  return PERMISSION_MODE_ORDER.filter(
    (mode) => supported === undefined || supported.includes(mode) || mode === current,
  );
}

/** An agent moved to this tool: the tool's first model, and `mode` or the strictest it has. */
export function agentOn(
  profileId: string,
  mode: PermissionMode,
  providers: readonly ProviderEntry[],
): AgentChoice {
  const entry = providers.find(({ profile }) => profile.id === profileId);
  const modes = modeChoices(profileId, null, providers);
  return {
    modelRef: { profileId, model: entry?.status?.models[0]?.id ?? "default" },
    mode: modes.includes(mode) ? mode : (modes[0] ?? mode),
  };
}

/** What a new task or step starts with: read-only, on a tool that can work now where there is one. */
export function startingAgent(providers: readonly ProviderEntry[]): AgentChoice {
  const entry = readyTools(providers)[0] ?? providers.find(({ profile }) => profile.enabled);
  return agentOn(entry?.profile.id ?? "", "plan", providers);
}

/** Why a task's last run failed, as its thread or the delivery log tells; null when it did not. */
export function lastRunFailure(
  taskId: string,
  deliveries: readonly ScheduleDelivery[],
  threads: readonly Thread[],
): { message: string; threadId: string | null } | null {
  const [last] = deliveries
    .filter((entry) => entry.taskId === taskId)
    .filter(({ status }) => status === "started" || status === "failed")
    .sort((left, right) => right.at.localeCompare(left.at));
  if (last === undefined) return null;
  if (last.status === "failed") {
    return { message: last.note ?? "It could not start.", threadId: last.threadId };
  }
  const thread = threads.find(({ id }) => id === last.threadId);
  if (thread === undefined || thread.lastError === null || thread.lastRunId !== last.runId) {
    return null;
  }
  return { message: thread.lastError.message, threadId: thread.id };
}

export function parseTags(text: string): string[] {
  return text
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");
}
