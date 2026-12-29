import {
  applyTeamEvent,
  isParked,
  TeamEventSchema,
  type TeamRun,
  type TeamSnapshot,
  type TeamTask,
} from "@chorus/core";

import { taskWait } from "@/ui/taskWait.js";

import { createDialogs } from "./dialogs.js";
import { createListScreen, type ListScreenSpec } from "./listScreen.js";
import { projectName, shortModel, timeAgo } from "./format.js";
import { openQuestionLines } from "./openQuestions.js";
import type { Screen, ScreenHost } from "./types.js";

interface TeamData {
  readonly runs: readonly TeamRun[];
}

function runWith(data: TeamData, runId: string | null): TeamRun | null {
  return data.runs.find(({ id }) => id === runId) ?? null;
}

/** Uriel's own check before the latest review, or nothing when none ran. */
function checkNote(task: TeamTask): string {
  const check = task.checks?.at(-1);
  if (check === undefined) return "";
  return check.passed ? " · check passed" : " · check FAILED";
}

/** What a task waits for as an own line, or none when it waits no more. */
function waitLines(host: ScreenHost, task: TeamTask): readonly string[] {
  const { providers } = host.state().shell;
  const now = host.now();
  const labelOf = (id: string) =>
    providers.find(({ profile }) => profile.id === id)?.profile.label ?? id;
  const isOver = task.parked !== undefined && !isParked(task, now);
  const wait = isOver && task.outage === undefined ? null : taskWait(task, labelOf, now);
  return wait === null ? [] : [`    ${wait}`];
}

/**
 * The team run screen: one row per run, with the selected run's tasks and last messages in the
 * detail column. Tasks live on the team topic, so the screen keeps one subscription for the
 * selected run.
 */
export function createTeamsScreen(host: ScreenHost): Screen {
  let snapshot: TeamSnapshot | null = null;
  let unsubscribe: (() => void) | null = null;
  const dialogs = createDialogs(host, "teams");

  function unfollow(): void {
    unsubscribe?.();
    unsubscribe = null;
    snapshot = null;
  }

  function follow(runId: string): void {
    unsubscribe = host.client.subscribe<TeamSnapshot, unknown>(
      { kind: "team", runId },
      {
        onSnapshot: (next) => {
          snapshot = next;
          host.repaint();
        },
        onEvent: (event) => {
          const current = snapshot;
          if (current === null) return;
          const parsed = TeamEventSchema.safeParse(event);
          if (!parsed.success) return;
          snapshot = applyTeamEvent(current, parsed.data);
          host.repaint();
        },
        onEnd: () => {
          snapshot = null;
        },
      },
    );
  }

  function detail(
    hostRef: ScreenHost,
    data: TeamData,
    runId: string | null,
    width: number,
    height: number,
  ): readonly string[] {
    const run = runWith(data, runId);
    if (run === null)
      return ["No team runs yet.", "", "Start one in the web workspace: Teams → New team run."];
    const now = hostRef.state();
    const tasks = snapshot?.tasks ?? [];
    const messages = snapshot?.messages ?? [];
    const lines = [
      `Goal: ${run.goal}`,
      `Status: ${run.status} · ${projectName(now.shell.projects, run.projectId)}`,
      `Conductor: ${shortModel(run.options.conductor)} · ${run.options.maxParallel} at once · ${run.options.reviewersPerTask} reviewer(s)`,
      `Integration: ${run.integrationBranch ?? "—"} · base ${run.baseBranch ?? run.baseRef ?? "—"}`,
      `Updated ${timeAgo(run.updatedAt, Date.now())}${run.conductorThreadId === null ? "" : " · Enter opens the conductor thread"}`,
      "",
    ];
    if (run.plan !== null) lines.push(`Plan: ${run.plan.summary}`);
    if (run.summary !== null) lines.push(`Summary: ${run.summary}`);
    if (run.failure !== null) lines.push(`Failure: ${run.failure.message}`);
    if (run.feedback.length > 0) {
      lines.push("Feedback sent:", ...run.feedback.map((entry) => `  · ${entry}`));
    }
    const taskLines = [`Tasks${tasks.length === 0 ? "" : ` (${tasks.length})`}:`];
    if (tasks.length === 0) taskLines.push("  (the run has not published tasks yet)");
    tasks.slice(0, 10).forEach((task, index) => {
      taskLines.push(
        `${String(index + 1).padStart(2)}. ${task.status.padEnd(13)} ${task.planned.title}  ${shortModel(task.assignee ?? undefined)}${checkNote(task)}`,
        ...waitLines(hostRef, task),
      );
    });
    if (tasks.length > 10) taskLines.push(`… ${tasks.length - 10} more (use the web board)`);
    const questions = openQuestionLines(tasks, width, height - lines.length - 1 - taskLines.length);
    lines.push(...(questions.length === 1 ? questions : ["", ...questions]), ...taskLines);
    if (messages.length > 0) {
      lines.push("", "Recent messages:");
      for (const message of messages.slice(-4)) {
        lines.push(`  ${message.from.label}: ${message.text.split("\n")[0]?.slice(0, 72) ?? ""}`);
      }
    }
    lines.push(
      "",
      "a approve plan · x reject · f finish · b feedback · p post · s skip · 1-9 retry · u resume · c cancel",
    );
    return lines;
  }

  const spec: ListScreenSpec<TeamData> = {
    id: "teams",
    title: "Team runs",
    help: "j/k select · Enter conductor · a approve · x reject · f finish · 1-9 retry · u resume · c cancel",

    async load() {
      return {
        get runs() {
          return host.state().shell.teamRuns;
        },
      };
    },

    sections(_host, data) {
      return [
        {
          title: "Runs",
          rows: data.runs.map((run) => ({
            id: run.id,
            label: run.goal,
            meta: `${run.status} · ${run.options.maxParallel}×`,
            badge:
              run.status === "awaiting_plan_approval" || run.status === "awaiting_final_approval"
                ? "needs you"
                : undefined,
            tone:
              run.status === "failed"
                ? "danger"
                : run.status === "completed"
                  ? "ok"
                  : run.status.startsWith("awaiting")
                    ? "warn"
                    : "accent",
          })),
        },
      ];
    },

    detail,

    onSelect(_screenHost, _data, runId) {
      unfollow();
      if (runId !== null) follow(runId);
    },

    actions: [
      {
        key: "enter",
        label: "Open the conductor thread",
        async run(screenHost, data, runId) {
          const run = runWith(data, runId);
          if (run?.conductorThreadId != null) await screenHost.openThread(run.conductorThreadId);
          else screenHost.toast("info", "This run has no conductor thread yet.");
        },
      },
      {
        key: "a",
        label: "Approve the plan",
        async run(screenHost, data, runId) {
          const run = runWith(data, runId);
          if (run === null) return;
          if (run.status !== "awaiting_plan_approval") {
            screenHost.toast("info", "This run is not waiting for plan approval.");
            return;
          }
          await screenHost.client.request("teams.approvePlan", { runId: run.id });
          screenHost.toast("success", "Plan approved.");
          return "refresh";
        },
      },
      {
        key: "x",
        label: "Reject the plan",
        async run(screenHost, data, runId) {
          const run = runWith(data, runId);
          if (run === null) return;
          dialogs.ask({
            title: "Reject the plan",
            command: "reject",
            about: run.id,
            label: "What should the conductor change?",
            refusal: "Not rejected",
            later: "Plan not rejected, press x on that run to try again",
            async send({ text }) {
              await screenHost.client.request("teams.rejectPlan", {
                runId: run.id,
                feedback: text,
              });
              screenHost.toast("success", "Plan rejected with feedback.");
            },
          });
        },
      },
      {
        key: "f",
        label: "Finish the run",
        async run(screenHost, data, runId) {
          const run = runWith(data, runId);
          if (run === null) return;
          if (run.status !== "awaiting_final_approval") {
            screenHost.toast("info", "This run is not waiting for final approval.");
            return;
          }
          dialogs.ask({
            title: "Finish the run",
            command: "finish",
            about: run.id,
            fields: [
              {
                key: "action",
                label: "How",
                kind: "choice",
                choices: ["merge", "pull_request", "keep_branch"],
                value: "merge",
                hint: "merge into the base branch, open a pull request, or keep the branch",
              },
            ],
            refusal: "Not finished",
            later: "Run not finished, press f on it to try again",
            async send({ values }) {
              const action = (values.action ?? "merge") as "merge" | "pull_request" | "keep_branch";
              const { commit } = await screenHost.client.request("teams.finish", {
                runId: run.id,
                action,
              });
              screenHost.toast(
                "success",
                commit === null ? `Finished (${action}).` : `Finished: ${commit.slice(0, 8)}`,
              );
            },
          });
        },
      },
      {
        key: "b",
        label: "Send the run back with feedback",
        async run(screenHost, data, runId) {
          const run = runWith(data, runId);
          if (run === null) return;
          dialogs.ask({
            title: "Send back",
            command: "feedback",
            about: run.id,
            label: "What should the team change?",
            refusal: "Not sent back",
            later: "Run not sent back, press b on it to try again",
            async send({ text }) {
              await screenHost.client.request("teams.feedback", { runId: run.id, text });
              screenHost.toast("success", "Feedback sent.");
            },
          });
        },
      },
      {
        key: "p",
        label: "Post to the team board",
        async run(screenHost, data, runId) {
          const run = runWith(data, runId);
          if (run === null) return;
          dialogs.ask({
            title: "Post to the board",
            command: "post",
            about: run.id,
            label: "Message to the whole team",
            refusal: "Not posted",
            later: "Message not posted, press p on that run to try again",
            async send({ text }) {
              await screenHost.client.request("teams.post", { runId: run.id, to: "all", text });
              screenHost.toast("success", "Posted to the board.");
            },
          });
        },
      },
      {
        key: "s",
        label: "Skip a task",
        async run(screenHost, data, runId) {
          const run = runWith(data, runId);
          if (run === null) return;
          const tasks = snapshot?.tasks ?? [];
          dialogs.ask({
            title: "Skip a task",
            command: "skip",
            about: run.id,
            label: "Task id (shown in the web board)",
            refusal: "Not skipped",
            later: "Task not skipped, press s on that run to try again",
            async send({ text }) {
              const task = tasks.find(({ id }) => id === text.trim());
              if (task === undefined) throw new Error("No task with that id.");
              await screenHost.client.request("teams.skipTask", { runId: run.id, taskId: task.id });
              screenHost.toast("success", "Task skipped.");
            },
          });
        },
      },
      {
        key: "u",
        label: "Resume a failed run",
        async run(screenHost, data, runId) {
          const run = runWith(data, runId);
          if (run === null) return;
          if (run.status !== "failed") {
            screenHost.toast("info", "This run has not failed, so there is nothing to resume.");
            return;
          }
          await screenHost.client.request("teams.resume", { runId: run.id });
          screenHost.toast("success", "Run resumed.");
          return "refresh";
        },
      },
      {
        key: "c",
        label: "Cancel the run",
        async run(screenHost, data, runId) {
          const run = runWith(data, runId);
          if (run === null) return;
          dialogs.confirm({
            title: "Cancel this team run?",
            body: `${run.goal}\n\nActive workers and pending tasks are stopped. A cancelled run cannot be resumed.`,
            label: "Cancel the run",
            command: "cancel",
            run: async () => {
              await screenHost.client.request("teams.cancel", { runId: run.id });
              screenHost.toast("success", "Run cancelled.");
              await screen.reload();
            },
          });
        },
      },
    ],

    async extra(screenHost, data, command, key, runId) {
      if (command.kind !== "insert") return false;
      const digit = Number(key.sequence ?? "");
      if (!Number.isInteger(digit) || digit < 1 || digit > 9) return false;
      const run = runWith(data, runId);
      const task = snapshot?.tasks[digit - 1];
      if (run === null || task === undefined) return false;
      await screenHost.client.request("teams.retryTask", { runId: run.id, taskId: task.id });
      screenHost.toast("success", `Retrying ${task.planned.title}.`);
      return true;
    },
  };

  const screen = createListScreen(host, spec);
  return {
    ...screen,
    async submit(command, value, values) {
      await dialogs.submit(command, value, values);
    },
    leave() {
      screen.leave();
      unfollow();
    },
  };
}
