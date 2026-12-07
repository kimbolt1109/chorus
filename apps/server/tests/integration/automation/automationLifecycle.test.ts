import { createHmac } from "node:crypto";

import type { ScheduleSpec, WorkflowStep } from "@chorus/core";
import { WorkflowStepSchema } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { PAUSED_AFTER_RESTART } from "@/domain/automation/workflowRunner.js";

import {
  aHumanQuestion,
  aProject,
  aScheduledTask,
  aThread,
  aWorkflow,
  aWorkflowRun,
} from "@tests/support/entities.js";
import { createRepo, createTempDir } from "@tests/support/gitRepo.js";

import { startAutomationHarness } from "./automationHarness.js";

const REPLAY = { profileId: "replay", model: "replay-fast" };
const HOUR_MS = 60 * 60 * 1000;

function agentStep(overrides: Partial<WorkflowStep> = {}): WorkflowStep {
  return WorkflowStepSchema.parse({
    id: "agent",
    title: "Write the notes",
    kind: "agent",
    modelRef: REPLAY,
    mode: "full",
    prompt: "Summarise what happened: {{step.check.output}}",
    ...overrides,
  });
}

describe("workflow lifecycle", () => {
  it("runs a command, gates on a human approval with a required reason, then runs the agent", async () => {
    const harness = await startAutomationHarness();
    try {
      const workflow = await harness.call("workflows.save", {
        workflow: {
          name: "Release checks",
          projectId: harness.projectId,
          enabled: true,
          steps: [
            WorkflowStepSchema.parse({
              id: "check",
              title: "Run the checks",
              kind: "command",
              command: "echo step-one-ok",
            }),
            WorkflowStepSchema.parse({
              id: "approve",
              title: "Approve the release",
              kind: "approval",
              prompt: "Ship it?",
              requireReason: true,
            }),
            agentStep(),
          ],
        },
      });
      expect(workflow.nextRunAt).toBeNull();

      const run = await harness.call("workflows.start", { workflowId: workflow.id });
      const waiting = await harness.waitForRun(
        run.id,
        (entry) => entry.status === "awaiting_human",
      );
      expect(waiting.stepIndex).toBe(1);
      expect(waiting.stepStates[0]?.status).toBe("completed");
      expect(waiting.stepStates[0]?.output).toContain("step-one-ok");

      const question = await harness.waitFor(
        () => harness.state()?.questions.find((entry) => entry.workflowRunId === run.id) ?? null,
        "the approval question",
      );
      expect(question.requireReason).toBe(true);

      await expect(
        harness.call("humanQueue.answer", { questionId: question.id, answer: "Approve" }),
      ).rejects.toThrow(/validation: A written reason is required/);

      const stillOpen = harness.question(question.id);
      expect(stillOpen?.status).toBe("open");

      await harness.call("humanQueue.answer", {
        questionId: question.id,
        answer: "Approve",
        reason: "The checks are green",
      });

      const done = await harness.waitForRun(run.id, (entry) => entry.status === "completed");
      expect(done.stepStates[1]?.status).toBe("completed");
      expect(done.stepStates[1]?.output).toContain("The checks are green");
      expect(done.stepStates[2]?.status).toBe("completed");
      expect(done.stepStates[2]?.threadId).not.toBeNull();
      expect(done.stepStates[2]?.output ?? "").not.toBe("");
      expect(harness.question(question.id)?.status).toBe("answered");
    } finally {
      await harness.close();
    }
  }, 60_000);
});

describe("restart recovery", () => {
  it("pauses an in-flight agent step, keeps an open question, and finishes both", async () => {
    const repo = createRepo();
    const dataDir = createTempDir("chorus automation restart ");
    const project = aProject({ id: "project-1", path: repo.dir });
    const agentWorkflow = aWorkflow({
      id: "workflow-agent",
      name: "Agent workflow",
      projectId: project.id,
      steps: [agentStep()],
    });
    const approvalWorkflow = aWorkflow({
      id: "workflow-approval",
      name: "Approval workflow",
      projectId: project.id,
      steps: [
        {
          id: "approve",
          title: "Approve the release",
          kind: "approval",
          prompt: "Ship it?",
          requireReason: false,
          questionKind: "approval",
          choices: ["Approve", "Reject"],
        },
      ],
    });
    const interrupted = aWorkflowRun({
      id: "run-interrupted",
      workflowId: agentWorkflow.id,
      workflowName: agentWorkflow.name,
      projectId: project.id,
      status: "running",
      stepStates: [
        {
          stepId: "agent",
          status: "running",
          attempts: 1,
          threadId: null,
          questionId: null,
          output: null,
          nextRetryAt: null,
          failure: null,
          startedAt: "2026-12-06T10:00:00.000Z",
          endedAt: null,
        },
      ],
    });
    const waiting = aWorkflowRun({
      id: "run-waiting",
      workflowId: approvalWorkflow.id,
      workflowName: approvalWorkflow.name,
      projectId: project.id,
      status: "awaiting_human",
      stepStates: [
        {
          stepId: "approve",
          status: "awaiting_human",
          attempts: 1,
          threadId: null,
          questionId: "question-waiting",
          output: null,
          nextRetryAt: null,
          failure: null,
          startedAt: "2026-12-06T10:00:00.000Z",
          endedAt: null,
        },
      ],
    });
    const question = aHumanQuestion({
      id: "question-waiting",
      workflowRunId: waiting.id,
      workflowId: approvalWorkflow.id,
      workflowName: approvalWorkflow.name,
      stepId: "approve",
    });

    const harness = await startAutomationHarness({
      repo,
      dataDir,
      projectId: project.id,
      seed: (tx) => {
        tx.putProject(project);
        tx.putWorkflow(agentWorkflow);
        tx.putWorkflow(approvalWorkflow);
        tx.putWorkflowRun(interrupted);
        tx.putWorkflowRun(waiting);
        tx.putHumanQuestion(question);
      },
    });
    try {
      const paused = await harness.waitForRun(interrupted.id, (entry) => entry.status === "paused");
      expect(paused.stepStates[0]?.status).toBe("paused");
      expect(paused.failure?.message).toBe(PAUSED_AFTER_RESTART);

      const kept = await harness.waitFor(
        () => harness.question(question.id),
        "the question the restart kept",
      );
      expect(kept.status).toBe("open");
      expect(harness.run(waiting.id)?.status).toBe("awaiting_human");

      await harness.call("workflows.resume", { runId: interrupted.id });
      const finished = await harness.waitForRun(
        interrupted.id,
        (entry) => entry.status === "completed",
      );
      expect(finished.stepStates[0]?.threadId).not.toBeNull();
      expect(finished.stepStates[0]?.output ?? "").not.toBe("");

      await harness.call("humanQueue.answer", { questionId: question.id, answer: "Approve" });
      const answered = await harness.waitForRun(
        waiting.id,
        (entry) => entry.status === "completed",
      );
      expect(answered.stepStates[0]?.status).toBe("completed");
    } finally {
      await harness.close();
    }
  }, 60_000);

  it("fires exactly one catch-up delivery for a slot missed while offline", async () => {
    const repo = createRepo();
    const dataDir = createTempDir("chorus automation catchup ");
    const project = aProject({ id: "project-1", path: repo.dir });
    const missedAt = new Date(Date.now() - 3 * HOUR_MS).toISOString();
    const task = aScheduledTask({
      id: "task-missed",
      projectId: project.id,
      prompt: "Write the standup summary",
      modelRef: REPLAY,
      schedule: { kind: "interval", everyMinutes: 60 },
      nextRunAt: missedAt,
      enabled: true,
    });

    const harness = await startAutomationHarness({
      repo,
      dataDir,
      projectId: project.id,
      seed: (tx) => {
        tx.putProject(project);
        tx.putScheduledTask(task);
      },
    });
    try {
      const deliveries = await harness.waitFor(async () => {
        const list = await harness.deliveries(task.id);
        return list.some((entry) => entry.triggerKind === "catchup") ? list : null;
      }, "the catch-up delivery");

      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]?.triggerKind).toBe("catchup");
      expect(deliveries[0]?.status).toBe("started");
      expect(deliveries[0]?.threadId).not.toBeNull();
      expect(harness.repo.dir).not.toBe("");

      const tasks = await harness.call("schedules.list", {});
      const saved = tasks.find((entry) => entry.id === task.id);
      expect(saved).not.toBeUndefined();
      expect(Date.parse(saved?.nextRunAt ?? "")).toBeGreaterThan(Date.now());
    } finally {
      await harness.close();
    }
  }, 60_000);
});

describe("schedule deliveries and local webhooks", () => {
  it("skips an archived target and coalesces a duplicate webhook run", async () => {
    const repo = createRepo();
    const dataDir = createTempDir("chorus automation webhook ");
    const project = aProject({ id: "project-1", path: repo.dir });
    const archived = aThread({
      id: "thread-archived",
      projectId: project.id,
      title: "Old thread",
      archived: true,
    });
    const archivedTask = aScheduledTask({
      id: "task-archived",
      projectId: project.id,
      prompt: "Continue the thread",
      modelRef: REPLAY,
      schedule: { kind: "interval", everyMinutes: 60 } satisfies ScheduleSpec,
      destination: "continue_thread",
      targetThreadId: archived.id,
    });

    const token = "b7d4c2a1e9f8071625344352617f8e9d0a1b2c3d";
    const secret = "webhook-secret-for-the-test";
    const webhookWorkflow = aWorkflow({
      id: "workflow-webhook",
      name: "Webhook workflow",
      projectId: project.id,
      steps: [
        WorkflowStepSchema.parse({
          id: "check",
          title: "Run the checks",
          kind: "command",
          command: "exit 0",
        }),
      ],
      triggers: [
        {
          kind: "webhook",
          token,
          hmacSecret: secret,
          coalesceSeconds: 120,
        },
      ],
    });

    const harness = await startAutomationHarness({
      repo,
      dataDir,
      projectId: project.id,
      seed: (tx) => {
        tx.putProject(project);
        tx.putThread(archived);
        tx.putScheduledTask(archivedTask);
        tx.putWorkflow(webhookWorkflow);
      },
    });
    try {
      const skipped = await harness.call("schedules.runNow", { taskId: archivedTask.id });
      expect(skipped.status).toBe("skipped");
      expect(skipped.note).toBe("Target thread is archived");
      expect(skipped.threadId).toBe(archived.id);

      const body = JSON.stringify({ action: "opened", pull_request: { number: 42 } });
      const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

      const unknown = await harness.post(`/api/hooks/not-a-real-token`, body, {
        "x-chorus-signature-256": signature,
      });
      expect(unknown.status).toBe(404);

      const unsigned = await harness.post(`/api/hooks/${token}`, body);
      expect(unsigned.status).toBe(401);

      const accepted = await harness.post(`/api/hooks/${token}`, body, {
        "x-chorus-signature-256": signature,
        "content-type": "application/json",
      });
      expect(accepted.status).toBe(202);
      const acceptedBody = JSON.parse(accepted.body) as { ok: boolean; status: string; id: string };
      expect(acceptedBody).toMatchObject({ ok: true, status: "started" });

      const duplicate = await harness.post(`/api/hooks/${token}`, body, {
        "x-chorus-signature-256": signature,
        "content-type": "application/json",
      });
      expect(duplicate.status).toBe(202);
      expect(JSON.parse(duplicate.body)).toMatchObject({ ok: true, status: "coalesced" });

      const run = await harness.waitForRun(
        acceptedBody.id,
        (entry) => entry.status === "completed",
      );
      expect(run.triggerKind).toBe("webhook");
      expect(run.input).toContain("BEGIN UNTRUSTED WEBHOOK PAYLOAD");
      expect(run.input).toContain('"pull_request"');
    } finally {
      await harness.close();
    }
  }, 60_000);

  it("blocks shell interpolation in command steps, exposes CHORUS_INPUT via env, and pumps queued runs after approval rejection", async () => {
    const harness = await startAutomationHarness();
    try {
      const injected = await harness.call("workflows.save", {
        workflow: {
          name: "Unsafe command check",
          projectId: harness.projectId,
          enabled: true,
          steps: [
            WorkflowStepSchema.parse({
              id: "bad",
              title: "Unsafe interpolation",
              kind: "command",
              command: "echo {{input}}",
              retryDelaysMinutes: [],
            }),
          ],
        },
      });
      const failedRun = await harness.call("workflows.start", {
        workflowId: injected.id,
        input: "safe && echo PWNED",
      });
      const failed = await harness.waitForRun(failedRun.id, (entry) => entry.status === "failed");
      expect(failed.failure?.message).toContain("CHORUS_INPUT");

      const safe = await harness.call("workflows.save", {
        workflow: {
          name: "Env command check",
          projectId: harness.projectId,
          enabled: true,
          steps: [
            WorkflowStepSchema.parse({
              id: "env",
              title: "Read env safely",
              kind: "command",
              command: `node -e "process.stdout.write(process.env.CHORUS_INPUT || '')"`,
              retryDelaysMinutes: [],
            }),
          ],
        },
      });
      const okRun = await harness.call("workflows.start", {
        workflowId: safe.id,
        input: "payload-data-123",
      });
      const completed = await harness.waitForRun(okRun.id, (entry) => entry.status === "completed");
      expect(completed.stepStates[0]?.output).toContain("payload-data-123");

      // Concurrency cap 1: rejecting the first run's approval must start the queued second run.
      const gated = await harness.call("workflows.save", {
        workflow: {
          name: "Gated queue",
          projectId: harness.projectId,
          enabled: true,
          concurrencyCap: 1,
          steps: [
            WorkflowStepSchema.parse({
              id: "gate",
              title: "Gate",
              kind: "approval",
              prompt: "Proceed?",
            }),
          ],
        },
      });
      const first = await harness.call("workflows.start", { workflowId: gated.id });
      await harness.waitForRun(first.id, (entry) => entry.status === "awaiting_human");
      const second = await harness.call("workflows.start", { workflowId: gated.id });
      expect(second.status).toBe("queued");

      const firstQuestion = await harness.waitFor(
        () => harness.state()?.questions.find((q) => q.workflowRunId === first.id) ?? null,
        "first approval question",
      );
      await harness.call("humanQueue.answer", {
        questionId: firstQuestion.id,
        answer: "Reject",
      });
      await harness.waitForRun(first.id, (entry) => entry.status === "cancelled");
      await harness.waitForRun(second.id, (entry) => entry.status === "awaiting_human");

      // Active workflow run blocks project removal; cancelling it allows project removal + cleans up automation.
      await expect(
        harness.call("projects.remove", { projectId: harness.projectId }),
      ).rejects.toThrow(/active run/i);

      await harness.call("workflows.cancel", { runId: second.id });
      await harness.waitForRun(second.id, (entry) => entry.status === "cancelled");
      await harness.call("projects.remove", { projectId: harness.projectId });
      expect(await harness.call("workflows.list", {})).toHaveLength(0);
    } finally {
      await harness.close();
    }
  }, 60_000);
});
