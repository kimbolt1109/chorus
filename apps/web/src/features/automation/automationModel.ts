import type {
  HumanQuestion,
  ProviderEntry,
  ScheduleDelivery,
  ScheduleSpec,
  WorkflowDefinition,
  WorkflowRun,
  WorkflowStep,
} from "@chorus/core";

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

export function defaultModelRef(
  providers: readonly ProviderEntry[],
): { profileId: string; model: string } | null {
  const provider = providers.find((entry) => entry.profile.enabled);
  if (provider === undefined) return null;
  const model = provider.status?.models[0]?.id ?? "default";
  return { profileId: provider.profile.id, model };
}

export function parseTags(text: string): string[] {
  return text
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");
}
