import type {
  AutomationSnapshot,
  HumanQuestion,
  WorkflowDefinition,
  WorkflowRun,
} from "@chorus/core";

import { createDialogs } from "./dialogs.js";
import { createListScreen, type ListScreenSpec } from "./listScreen.js";
import { timeAgo, timeUntil } from "./format.js";
import type { AutomationStore } from "./automationStore.js";
import type { Screen, ScreenHost } from "./types.js";

interface WorkflowData {
  readonly snapshot: AutomationSnapshot | null;
}

function workflowDetail(workflow: WorkflowDefinition): string[] {
  return [
    `Workflow: ${workflow.name}`,
    workflow.description === "" ? "" : workflow.description,
    `Enabled ${workflow.enabled ? "yes" : "no"} · ${workflow.steps.length} step(s) · cap ${workflow.concurrencyCap}`,
    `Triggers: ${workflow.triggers
      .map((trigger) =>
        trigger.kind === "interval"
          ? `every ${trigger.everyMinutes}m`
          : trigger.kind === "daily"
            ? `daily ${trigger.time}`
            : trigger.kind,
      )
      .join(", ")}`,
    `Last run ${timeAgo(workflow.lastRunAt, Date.now())} · next ${timeUntil(workflow.nextRunAt, Date.now())}`,
    "",
    "Steps:",
    ...workflow.steps.map((step, index) => `${index + 1}. [${step.kind}] ${step.title}`),
    "",
    "s start · t enable/disable · d delete · r refresh",
  ].filter((line) => line !== undefined);
}

function runDetail(run: WorkflowRun): string[] {
  const step = run.steps?.[run.stepIndex];
  return [
    `Run of ${run.workflowName}`,
    `Status ${run.status} · step ${run.stepIndex + 1}${step === undefined ? "" : ` (${step.title})`}`,
    `Trigger ${run.triggerKind} · started ${timeAgo(run.createdAt, Date.now())}`,
    run.subject === null ? "" : `Subject: ${run.subject}`,
    run.failure === null ? "" : `Failure: ${run.failure.message}`,
    "",
    "Steps:",
    ...run.stepStates.map(
      (state, index) =>
        `${index + 1}. ${state.status.padEnd(14)} ${run.steps?.[index]?.title ?? state.stepId}`,
    ),
    "",
    "Enter opens a step's thread · u resume · x cancel",
  ].filter((line) => line !== "");
}

export function createWorkflowsScreen(host: ScreenHost, store: AutomationStore): Screen {
  const dialogs = createDialogs(host, "workflows");

  function askForAnswer(question: HumanQuestion): void {
    dialogs.ask({
      title: "Answer",
      command: "answer",
      about: question.id,
      label: "Your answer",
      ...(question.requireReason
        ? {
            fields: [
              { key: "answer", label: "Answer", kind: "text" },
              { key: "reason", label: "Reason", kind: "text", hint: "this question needs one" },
            ],
          }
        : {}),
      refusal: "Not answered",
      later: "Answer not sent, press Enter on that question to try again",
      async send({ text, values }) {
        await host.client.request("humanQueue.answer", {
          questionId: question.id,
          answer: values.answer ?? text,
          ...(values.reason === undefined ? {} : { reason: values.reason }),
        });
        host.toast("success", "Answer sent.");
      },
    });
  }

  const spec: ListScreenSpec<WorkflowData> = {
    id: "workflows",
    title: "Workflows",
    help: "j/k select · Enter open · s start · t toggle · d delete · u resume · x cancel · r refresh",

    async load() {
      store.ensure();
      return {
        get snapshot() {
          return store.snapshot();
        },
      };
    },

    sections(_host, data) {
      const snapshot = data.snapshot;
      if (snapshot === null) return [];
      return [
        {
          title: `Workflows (${snapshot.workflows.length})`,
          rows: snapshot.workflows.map((workflow) => ({
            id: `wf:${workflow.id}`,
            label: workflow.name,
            meta: `${workflow.steps.length} steps · ${workflow.enabled ? "on" : "off"}`,
            badge: workflow.enabled ? undefined : "disabled",
            tone: workflow.enabled ? "accent" : "muted",
          })),
        },
        {
          title: `Runs (${snapshot.runs.length})`,
          rows: snapshot.runs.slice(0, 20).map((run) => ({
            id: `run:${run.id}`,
            label: run.workflowName,
            meta: `${run.status} · ${timeAgo(run.createdAt, Date.now())}`,
            badge: run.status === "awaiting_human" ? "needs you" : undefined,
            tone:
              run.status === "failed"
                ? "danger"
                : run.status === "completed"
                  ? "ok"
                  : run.status === "awaiting_human"
                    ? "warn"
                    : "accent",
          })),
        },
        {
          title: `Needs you (${snapshot.questions.filter((question) => question.status === "open").length})`,
          rows: snapshot.questions
            .filter((question) => question.status === "open")
            .map((question) => ({
              id: `q:${question.id}`,
              label: question.title,
              meta: question.workflowName,
              badge: "answer",
              tone: "warn",
            })),
        },
      ];
    },

    detail(_host, data, rowId) {
      const snapshot = data.snapshot;
      if (snapshot === null) return ["Loading the automation state…"];
      if (rowId === null) return ["Select a workflow, a run, or a question."];
      if (rowId.startsWith("wf:")) {
        const workflow = snapshot.workflows.find((candidate) => candidate.id === rowId.slice(3));
        return workflow === undefined ? [] : workflowDetail(workflow);
      }
      if (rowId.startsWith("run:")) {
        const run = snapshot.runs.find((candidate) => candidate.id === rowId.slice(4));
        return run === undefined ? [] : runDetail(run);
      }
      const question = snapshot.questions.find((candidate) => candidate.id === rowId.slice(2));
      if (question === undefined) return [];
      return [
        question.title,
        question.prompt,
        `Kind: ${question.kind}${question.requireReason ? " · reason required" : ""}`,
        question.choices.length === 0 ? "" : `Choices: ${question.choices.join(" · ")}`,
        "",
        "Enter answers it.",
      ].filter((line) => line !== "");
    },

    actions: [
      {
        key: "enter",
        label: "Open or answer",
        async run(screenHost, data, rowId) {
          const snapshot = data.snapshot;
          if (snapshot === null || rowId === null) return;
          const question = snapshot.questions.find(({ id }) => rowId === `q:${id}`);
          if (question !== undefined) {
            askForAnswer(question);
            return;
          }
          if (rowId.startsWith("run:")) {
            const run = snapshot.runs.find((candidate) => candidate.id === rowId.slice(4));
            const state = run?.stepStates[run.stepIndex];
            if (state?.threadId != null) await screenHost.openThread(state.threadId);
            else screenHost.toast("info", "This step has no thread.");
          }
        },
      },
      {
        key: "s",
        label: "Start the workflow",
        async run(screenHost, data, rowId) {
          if (rowId?.startsWith("wf:") !== true) {
            screenHost.toast("info", "Select a workflow first.");
            return;
          }
          await screenHost.client.request("workflows.start", { workflowId: rowId.slice(3) });
          screenHost.toast("success", "Workflow started.");
        },
      },
      {
        key: "t",
        label: "Enable or disable",
        async run(screenHost, data, rowId) {
          if (rowId?.startsWith("wf:") !== true || data.snapshot === null) {
            screenHost.toast("info", "Select a workflow first.");
            return;
          }
          const workflow = data.snapshot.workflows.find(
            (candidate) => candidate.id === rowId.slice(3),
          );
          if (workflow === undefined) return;
          await screenHost.client.request("workflows.save", {
            workflow: {
              ...workflow,
              enabled: !workflow.enabled,
              triggers: workflow.triggers,
            },
          });
          screenHost.toast(
            "success",
            workflow.enabled ? "Workflow disabled." : "Workflow enabled.",
          );
        },
      },
      {
        key: "d",
        label: "Delete the workflow",
        async run(screenHost, data, rowId) {
          const workflow = data.snapshot?.workflows.find(({ id }) => rowId === `wf:${id}`);
          if (workflow === undefined) {
            screenHost.toast("info", "Select a workflow first.");
            return;
          }
          dialogs.confirm({
            title: "Delete this workflow?",
            body: `${workflow.name}\n\nIts runs and questions are removed too. This cannot be undone.`,
            label: "Delete",
            command: "delete",
            run: async () => {
              await screenHost.client.request("workflows.delete", { workflowId: workflow.id });
              screenHost.toast("success", "Workflow deleted.");
            },
          });
        },
      },
      {
        key: "u",
        label: "Resume the run",
        async run(screenHost, data, rowId) {
          void data;
          if (rowId?.startsWith("run:") !== true) {
            screenHost.toast("info", "Select a run first.");
            return;
          }
          await screenHost.client.request("workflows.resume", { runId: rowId.slice(4) });
          screenHost.toast("success", "Run resumed.");
        },
      },
      {
        key: "x",
        label: "Cancel the run",
        async run(screenHost, data, rowId) {
          const run = data.snapshot?.runs.find(({ id }) => rowId === `run:${id}`);
          if (run === undefined) {
            screenHost.toast("info", "Select a run first.");
            return;
          }
          dialogs.confirm({
            title: "Cancel this workflow run?",
            body: `${run.workflowName}, started ${timeAgo(run.createdAt, Date.now())}\n\nThe step under way is stopped, and the steps after it do not run.`,
            label: "Cancel the run",
            command: "cancel",
            run: async () => {
              await screenHost.client.request("workflows.cancel", { runId: run.id });
              screenHost.toast("success", "Run cancelled.");
            },
          });
        },
      },
    ],
  };

  const screen = createListScreen(host, spec);
  return {
    ...screen,
    async enter() {
      store.ensure();
      await screen.enter();
    },
    async submit(command, value, values) {
      await dialogs.submit(command, value, values);
    },
  };
}
