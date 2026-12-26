import type { AutomationEvent, AutomationSnapshot, WorkflowRun } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  aHumanQuestion,
  aScheduleDelivery,
  aScheduledTask,
  aWorkflow,
  aWorkflowRun,
} from "@tests/support/entities.js";

import {
  buildNotificationForAutomationEvent,
  createAutomationLedger,
  seedAutomationLedger,
} from "./automationNotifications.js";

const EMPTY: AutomationSnapshot = {
  workflows: [],
  runs: [],
  questions: [],
  schedules: [],
  deliveries: [],
};

/** Feeds events after a snapshot and returns what each one says. */
function announce(events: AutomationEvent[], snapshot: Partial<AutomationSnapshot> = {}) {
  const ledger = createAutomationLedger();
  seedAutomationLedger(ledger, { ...EMPTY, ...snapshot });
  return events.map((event) => buildNotificationForAutomationEvent(event, ledger));
}

const upsertRun = (overrides: Partial<WorkflowRun>): AutomationEvent => ({
  type: "workflowRun.upserted",
  run: aWorkflowRun({ steps: aWorkflow().steps, ...overrides }),
});

describe("automation notifications", () => {
  it("announces a workflow step that waits for the owner, once", () => {
    const open: AutomationEvent = {
      type: "question.upserted",
      question: aHumanQuestion({ id: "q", workflowName: "Release", title: "Ship it?" }),
    };
    const answered: AutomationEvent = {
      type: "question.upserted",
      question: aHumanQuestion({ id: "q", status: "answered", answer: "Approve" }),
    };

    expect(announce([open, open, answered])).toEqual([
      {
        id: "workflow-question:q",
        title: "Uriel — Approval needed",
        body: "Release: Ship it?",
        route: "/workflows",
      },
      null,
      null,
    ]);
  });

  it("calls a choice or an input a question", () => {
    const [told] = announce([
      { type: "question.upserted", question: aHumanQuestion({ kind: "input" }) },
    ]);

    expect(told?.title).toBe("Uriel — A workflow has a question");
  });

  it("announces a failed run once and stays quiet for a paused or retrying one", () => {
    const told = announce([
      upsertRun({ status: "running" }),
      upsertRun({ status: "paused" }),
      upsertRun({ status: "failed" }),
      upsertRun({ status: "failed" }),
    ]);

    expect(told).toEqual([
      null,
      null,
      {
        id: "workflow-failed:workflow-run-1",
        title: "Uriel — Workflow failed",
        body: "Nightly checks: Run the checks",
        route: "/workflows/workflows",
      },
      null,
    ]);
  });

  it("announces a scheduled prompt that could not be sent, not one that was skipped", () => {
    const note = "The server restarted before this run began";
    const told = announce(
      [
        { type: "delivery.added", delivery: aScheduleDelivery({ id: "a", status: "skipped" }) },
        { type: "delivery.added", delivery: aScheduleDelivery({ id: "b", status: "started" }) },
        {
          type: "delivery.added",
          delivery: aScheduleDelivery({ id: "b", status: "failed", note }),
        },
      ],
      { schedules: [aScheduledTask({ name: "Morning report" })] },
    );

    expect(told).toEqual([
      null,
      null,
      {
        id: "schedule-failed:b",
        title: "Uriel — Scheduled task did not run",
        body: `Morning report: ${note}`,
        route: "/workflows/schedules",
      },
    ]);
  });

  it("says nothing about what was already so when the stream opened", () => {
    const question = aHumanQuestion();
    const run = aWorkflowRun({ status: "failed" });
    const delivery = aScheduleDelivery({ status: "failed" });

    const told = announce(
      [
        { type: "question.upserted", question },
        { type: "workflowRun.upserted", run },
        { type: "delivery.added", delivery },
      ],
      { questions: [question], runs: [run], deliveries: [delivery] },
    );

    expect(told).toEqual([null, null, null]);
  });
});
