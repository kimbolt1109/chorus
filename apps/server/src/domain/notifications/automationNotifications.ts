import type {
  AutomationEvent,
  AutomationSnapshot,
  HumanQuestion,
  ScheduleDelivery,
  WorkflowRun,
} from "@chorus/core";

import type { ShellNotification } from "./shellNotifications.js";

/** Titles come from the owner's own names; a very long one would fill the notification. */
const BODY_MAX = 200;

/** What the notifier remembers of the automation stream. */
export interface AutomationLedger {
  /** Notification ids of what was announced, or was already so when the stream opened. */
  known: Set<string>;
  /** A delivery names its schedule only by id. */
  scheduleNames: Map<string, string>;
}

export function createAutomationLedger(): AutomationLedger {
  return { known: new Set(), scheduleNames: new Map() };
}

/** Takes a snapshot as how things stand, so nothing in it is announced later. */
export function seedAutomationLedger(ledger: AutomationLedger, snapshot: AutomationSnapshot): void {
  ledger.known.clear();
  ledger.scheduleNames.clear();
  for (const schedule of snapshot.schedules) ledger.scheduleNames.set(schedule.id, schedule.name);
  const standing = [
    ...snapshot.questions.map(questionNotification),
    ...snapshot.runs.map(runNotification),
    ...snapshot.deliveries.map((delivery) => deliveryNotification(delivery, ledger)),
  ];
  for (const entry of standing) if (entry !== null) ledger.known.add(entry.id);
}

/**
 * The notification one automation event earns: a workflow step waits for the owner, a workflow run
 * failed, or a scheduled prompt could not be sent. A run an agent step paused says nothing here,
 * because that step's thread already did.
 */
export function buildNotificationForAutomationEvent(
  event: AutomationEvent,
  ledger: AutomationLedger,
): ShellNotification | null {
  const notification = notificationFor(event, ledger);
  if (notification === null || ledger.known.has(notification.id)) return null;
  ledger.known.add(notification.id);
  return notification;
}

function notificationFor(
  event: AutomationEvent,
  ledger: AutomationLedger,
): ShellNotification | null {
  switch (event.type) {
    case "question.upserted":
      return questionNotification(event.question);
    case "workflowRun.upserted":
      return runNotification(event.run);
    case "delivery.added":
      return deliveryNotification(event.delivery, ledger);
    case "schedule.upserted":
      ledger.scheduleNames.set(event.schedule.id, event.schedule.name);
      return null;
    case "schedule.removed":
      ledger.scheduleNames.delete(event.taskId);
      return null;
    default:
      return null;
  }
}

function questionNotification(question: HumanQuestion): ShellNotification | null {
  if (question.status !== "open") return null;
  return {
    id: `workflow-question:${question.id}`,
    title:
      question.kind === "approval"
        ? "Uriel — Approval needed"
        : "Uriel — A workflow has a question",
    body: body(question.workflowName, question.title),
    route: "/workflows",
  };
}

function runNotification(run: WorkflowRun): ShellNotification | null {
  if (run.status !== "failed") return null;
  return {
    id: `workflow-failed:${run.id}`,
    title: "Uriel — Workflow failed",
    body: body(run.workflowName, run.steps?.[run.stepIndex]?.title),
    route: "/workflows/workflows",
  };
}

function deliveryNotification(
  delivery: ScheduleDelivery,
  ledger: AutomationLedger,
): ShellNotification | null {
  if (delivery.status !== "failed") return null;
  return {
    id: `schedule-failed:${delivery.id}`,
    title: "Uriel — Scheduled task did not run",
    body: body(ledger.scheduleNames.get(delivery.taskId) ?? "Scheduled task", delivery.note),
    route: "/workflows/schedules",
  };
}

function body(name: string, detail: string | null | undefined): string {
  return (detail ? `${name}: ${detail}` : name).slice(0, BODY_MAX);
}
