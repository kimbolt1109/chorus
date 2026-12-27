import type { TeamRun, TeamSnapshot, TeamTask } from "@chorus/core";

import { createListScreen, type ListScreenSpec } from "./listScreen.js";
import { projectName, shortModel, timeAgo } from "./format.js";
import { openQuestionLines } from "./openQuestions.js";
import type { Screen, ScreenHost } from "./types.js";

interface TeamData {
  readonly runs: readonly TeamRun[];
}

/** Uriel's own check before the latest review, or nothing when none ran. */
function checkNote(task: TeamTask): string {
  const check = task.checks?.at(-1);
  if (check === undefined) return "";
  return check.passed ? " · check passed" : " · check FAILED";
}

/**
 * The team run screen: one row per run, with the selected run's tasks and last messages in the
 * detail column. Tasks live on the team topic, so the screen keeps one subscription for the
 * selected run.
 */
export function createTeamsScreen(host: ScreenHost): Screen {
  let selectedRunId: string | null = null;
  let snapshot: TeamSnapshot | null = null;
  let unsubscribe: (() => void) | null = null;

  function subscribe(runId: string): void {
    unsubscribe?.();
    snapshot = null;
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
          const typed = event as
            | { type: "team.upserted"; run: TeamRun }
            | { type: "task.upserted"; task: TeamTask }
            | { type: "message.added"; message: TeamSnapshot["messages"][number] };
          if (typed.type === "team.upserted") snapshot = { ...current, run: typed.run };
          else if (typed.type === "task.upserted") {
            const tasks = current.tasks.filter((task) => task.id !== typed.task.id);
            tasks.push(typed.task);
            snapshot = { ...current, tasks };
          } else if (typed.type === "message.added") {
            snapshot = { ...current, messages: [...current.messages, typed.message] };
          }
          host.repaint();
        },
        onEnd: () => {
          snapshot = null;
        },
      },
    );
  }

  function runFor(data: TeamData): TeamRun | null {
    return data.runs.find((run) => run.id === selectedRunId) ?? data.runs[0] ?? null;
  }

  function detail(
    hostRef: ScreenHost,
    data: TeamData,
    width: number,
    height: number,
  ): readonly string[] {
    const run = runFor(data);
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
      return { runs: host.state().shell.teamRuns };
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

    detail: (screenHost, data, _rowId, width, height) => detail(screenHost, data, width, height),

    onSelect(_screenHost, _data, runId) {
      if (runId === null || runId === selectedRunId) return;
      selectedRunId = runId;
      subscribe(runId);
    },

    actions: [
      {
        key: "enter",
        label: "Open the conductor thread",
        async run(screenHost, data) {
          const run = runFor(data);
          if (run?.conductorThreadId != null) await screenHost.openThread(run.conductorThreadId);
          else screenHost.toast("info", "This run has no conductor thread yet.");
        },
      },
      {
        key: "a",
        label: "Approve the plan",
        async run(screenHost, data) {
          const run = runFor(data);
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
        async run(screenHost) {
          screenHost.prompt("Reject the plan", "What should the conductor change?", "reject");
        },
      },
      {
        key: "f",
        label: "Finish the run",
        async run(screenHost, data) {
          const run = runFor(data);
          if (run === null) return;
          if (run.status !== "awaiting_final_approval") {
            screenHost.toast("info", "This run is not waiting for final approval.");
            return;
          }
          screenHost.form(
            "Finish the run",
            [
              {
                key: "action",
                label: "How",
                kind: "choice",
                choices: ["merge", "pull_request", "keep_branch"],
                value: "merge",
                hint: "merge into the base branch, open a pull request, or keep the branch",
              },
            ],
            "finish",
          );
        },
      },
      {
        key: "b",
        label: "Send the run back with feedback",
        async run(screenHost) {
          screenHost.prompt("Send back", "What should the team change?", "feedback");
        },
      },
      {
        key: "p",
        label: "Post to the team board",
        async run(screenHost) {
          screenHost.prompt("Post to the board", "Message to the whole team", "post");
        },
      },
      {
        key: "s",
        label: "Skip a task",
        async run(screenHost) {
          screenHost.prompt("Skip a task", "Task id (shown in the web board)", "skip");
        },
      },
      {
        key: "u",
        label: "Resume a failed run",
        async run(screenHost, data) {
          const run = runFor(data);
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
        async run(screenHost, data) {
          const run = runFor(data);
          if (run === null) return;
          await screenHost.client.request("teams.cancel", { runId: run.id });
          screenHost.toast("success", "Run cancelled.");
          return "refresh";
        },
      },
    ],

    async extra(screenHost, data, command, key) {
      if (command.kind !== "insert") return false;
      const digit = Number(key.sequence ?? "");
      if (!Number.isInteger(digit) || digit < 1 || digit > 9) return false;
      const run = runFor(data);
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
      const data: TeamData = { runs: host.state().shell.teamRuns };
      const run = runFor(data);
      if (run === null) {
        host.toast("info", "Select a run first.");
        return;
      }
      if (command === "reject") {
        await host.client.request("teams.rejectPlan", { runId: run.id, feedback: value });
        host.toast("success", "Plan rejected with feedback.");
      } else if (command === "feedback") {
        await host.client.request("teams.feedback", { runId: run.id, text: value });
        host.toast("success", "Feedback sent.");
      } else if (command === "post") {
        await host.client.request("teams.post", { runId: run.id, to: "all", text: value });
        host.toast("success", "Posted to the board.");
      } else if (command === "skip") {
        const task = snapshot?.tasks.find((candidate) => candidate.id === value);
        if (task === undefined) {
          host.toast("danger", "No task with that id.");
          return;
        }
        await host.client.request("teams.skipTask", { runId: run.id, taskId: task.id });
        host.toast("success", "Task skipped.");
      } else if (command === "finish") {
        const action = (values?.action ?? "merge") as "merge" | "pull_request" | "keep_branch";
        const result = await host.client.request("teams.finish", { runId: run.id, action });
        host.toast(
          "success",
          result.commit === null
            ? `Finished (${action}).`
            : `Finished: ${result.commit.slice(0, 8)}`,
        );
      }
    },
    leave() {
      screen.leave();
      unsubscribe?.();
      unsubscribe = null;
      snapshot = null;
    },
  };
}
