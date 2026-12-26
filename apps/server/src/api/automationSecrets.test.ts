import { describe, expect, it } from "vitest";

import { HIDDEN_WEBHOOK_TOKEN } from "@/domain/automation/webhookPolicy.js";

import { aScheduledTask, aWorkflow } from "@tests/support/entities.js";

import { hideFrameSecrets, hideScheduleSecrets, hideWorkflowSecrets } from "./automationSecrets.js";

const TOKEN = "0123456789abcdef0123456789abcdef";
const SECRET = "s3cret-hmac";

const workflow = aWorkflow({
  triggers: [
    { kind: "manual" },
    { kind: "webhook", token: TOKEN, hmacSecret: SECRET, coalesceSeconds: 5 },
  ],
});
const task = aScheduledTask({
  schedule: {
    kind: "webhook",
    token: TOKEN,
    hmacSecret: SECRET,
    coalesceSeconds: 5,
    duplicateKeyHeader: "x-delivery",
  },
});

describe("webhook secrets shown to a device without write access", () => {
  it("replaces a workflow's webhook token and drops its signing secret, nothing else", () => {
    expect(hideWorkflowSecrets(workflow)).toEqual({
      ...workflow,
      triggers: [
        { kind: "manual" },
        {
          kind: "webhook",
          token: HIDDEN_WEBHOOK_TOKEN,
          hmacSecret: null,
          coalesceSeconds: 5,
        },
      ],
    });
  });

  it("does the same for a scheduled task and leaves a timed one alone", () => {
    const timed = aScheduledTask({ schedule: { kind: "interval", everyMinutes: 5 } });

    expect(hideScheduleSecrets(task).schedule).toEqual({
      ...task.schedule,
      token: HIDDEN_WEBHOOK_TOKEN,
      hmacSecret: null,
    });
    expect(hideScheduleSecrets(timed)).toBe(timed);
  });

  it.each([
    [
      "the opening snapshot",
      {
        kind: "snapshot" as const,
        seq: 1,
        data: {
          workflows: [workflow],
          runs: [],
          questions: [],
          schedules: [task],
          deliveries: [],
        },
      },
    ],
    [
      "a workflow update",
      { kind: "event" as const, seq: 2, event: { type: "workflow.upserted", workflow } },
    ],
    [
      "a schedule update",
      { kind: "event" as const, seq: 3, event: { type: "schedule.upserted", schedule: task } },
    ],
  ])("takes both out of %s", (_what, frame) => {
    const shown = JSON.stringify(hideFrameSecrets(frame));

    expect(shown).not.toContain(TOKEN);
    expect(shown).not.toContain(SECRET);
    expect(shown).toContain(HIDDEN_WEBHOOK_TOKEN);
  });

  it("passes on a frame that carries no definition", () => {
    const frame = { kind: "sync" as const, seq: 4 };

    expect(hideFrameSecrets(frame)).toBe(frame);
  });
});
