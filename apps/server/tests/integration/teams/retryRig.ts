import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ProviderEntry, TeamOptions, TeamRun, TeamTask } from "@chorus/core";

import type { TeamTurnOutcome } from "@/domain/threads/threadPorts.js";

import {
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  makeProviderEntry,
  type RecordedTurn,
  type TeamTestHarness,
} from "./teamHarness.js";

export const WAIT_MS = 150_000;
export const PASS = { decision: "pass", score: 95, summary: "Fine", issues: [] };

export type Reply = string | TeamTurnOutcome;

export const ALPHA = {
  id: "alpha",
  title: "Alpha",
  brief: "Write alpha.txt",
  dependsOn: [],
  area: ["alpha.txt"],
  kind: "implement",
  difficulty: "easy",
  topology: "solo",
  acceptance: ["alpha.txt exists"],
};

export function agents(): ProviderEntry[] {
  return [
    makeProviderEntry("claude-main", "claude"),
    makeProviderEntry("codex-main", "codex"),
    makeProviderEntry("agy-main", "acp"),
  ];
}

export function failed(message: string): TeamTurnOutcome {
  const failure = { class: "provider_error" as const, message, retryable: false };
  return { runId: "tr-failed", status: "failed", finalText: "", failure, tokens: null };
}

export function result(): string {
  return fencedBlock("chorus-result", {
    summary: "Wrote alpha",
    filesChanged: ["alpha.txt"],
    checks: [],
    openQuestions: [],
  });
}

export function folderOf(turn: RecordedTurn): string {
  return turn.thread.worktree!.path;
}

export function write(turn: RecordedTurn, file: string, text = "alpha\n"): void {
  writeFileSync(join(folderOf(turn), file), text);
}

export function readIfThere(folder: string, file: string): string | null {
  const path = join(folder, file);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export interface Scripted {
  worker: (turn: RecordedTurn, call: number) => Reply | Promise<Reply>;
  reviewer?: (turn: RecordedTurn) => Reply;
  plan?: object;
  /** Told of every planning turn before it is answered. */
  onPlanning?: (turn: RecordedTurn) => void;
  entries?: ProviderEntry[];
  options?: Partial<TeamOptions>;
  /** Runs on the harness before the team run starts. */
  prepare?: (harness: TeamTestHarness) => void;
}

/** A run of one task with scripted agents, and the handles the retry tests read it through. */
export async function startRun(scripted: Scripted) {
  let workerCalls = 0;
  const harness = createTeamHarness({
    ...(scripted.entries === undefined ? {} : { entries: scripted.entries }),
    script: (turn) => {
      const role = turn.thread.team?.role;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        scripted.onPlanning?.(turn);
        const plan = scripted.plan ?? ALPHA;
        return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks: [plan] });
      }
      if (role === "reviewer") {
        return scripted.reviewer?.(turn) ?? fencedBlock("chorus-verdict", PASS);
      }
      workerCalls += 1;
      return scripted.worker(turn, workerCalls);
    },
  });
  scripted.prepare?.(harness);
  const run: TeamRun = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({ requirePlanApproval: false, ...scripted.options }),
  });
  const task = (): TeamTask => harness.rig.store.listTeamTasks(run.id)[0]!;
  return {
    harness,
    run,
    task,
    turnsOf: (role: string) => harness.turns.filter((turn) => turn.thread.team?.role === role),
    messages: () =>
      harness.rig.store
        .listTeamMessages(run.id, { limit: 100 })
        .map((message) => message.text)
        .join("\n"),
    /** The run's copy of `file`: on the owner's branch once it is merged there, else on its own. */
    merged: (file: string) => {
      const { finalization, integrationBranch } = harness.rig.store.getTeamRun(run.id)!;
      const at = finalization?.action === "merge" ? "HEAD" : integrationBranch;
      return harness.repo.git("show", `${at}:${file}`);
    },
    settle: () =>
      harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS),
    escalate: (containing = "") =>
      harness.waitForTask(
        run.id,
        "alpha",
        (t) => t.status === "escalated" && (t.escalation ?? "").includes(containing),
        WAIT_MS,
      ),
    retry: () => harness.service.retryTask({ runId: run.id, taskId: task().id }),
  };
}
