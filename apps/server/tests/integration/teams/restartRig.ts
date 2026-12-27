import type { PlannedTask, TeamOptions, TeamTask } from "@chorus/core";

import type { TeamTurnOutcome } from "@/domain/threads/threadPorts.js";

import { agents, ALPHA, failed, PASS, WAIT_MS, type Reply } from "./retryRig.js";
import {
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TurnScript,
} from "./teamHarness.js";

/** Turns that stay busy until the server is stopped, as an agent's turn does. */
export function busyTurns(count: number) {
  const ends: Array<(outcome: TeamTurnOutcome) => void> = [];
  let allBusy = (): void => undefined;
  const busy = new Promise<void>((resolve) => (allBusy = resolve));
  return {
    busy,
    stay: () =>
      new Promise<TeamTurnOutcome>((resolve) => {
        ends.push(resolve);
        if (ends.length === count) allBusy();
      }),
    end: () => ends.splice(0).forEach((end) => end(failed("interrupted"))),
  };
}

type Predicate = (task: TeamTask) => boolean;

interface Roles {
  worker: (turn: RecordedTurn) => Reply | Promise<Reply>;
  reviewer?: (turn: RecordedTurn) => Reply | Promise<Reply>;
}

function scriptOf(roles: Roles, plan: Partial<PlannedTask>): TurnScript {
  return (turn) => {
    const role = turn.thread.team?.role;
    if (role === "conductor") {
      if (turn.prompt.includes("Write the summary")) return "Done.";
      const tasks = [{ ...ALPHA, ...plan }];
      return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks });
    }
    if (role === "reviewer") return roles.reviewer?.(turn) ?? fencedBlock("chorus-verdict", PASS);
    return roles.worker(turn);
  };
}

/** Starts a run, waits for `stopping.busy`, quits in an orderly way, and can start again. */
export async function quitDuring(
  stopping: ReturnType<typeof busyTurns>,
  roles: Roles,
  options: Partial<TeamOptions>,
  { plan = {}, until = () => true }: { plan?: Partial<PlannedTask>; until?: Predicate } = {},
) {
  const harness = createTeamHarness({ entries: agents(), script: scriptOf(roles, plan) });
  const { store } = harness.rig;
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({ requirePlanApproval: false, ...options }),
  });
  await stopping.busy;
  await harness.waitForTask(run.id, "alpha", until, WAIT_MS);
  const task = (): TeamTask => store.listTeamTasks(run.id)[0]!;
  const cut = task();
  const down = harness.service.shutdown();
  stopping.end();
  await down;
  const turnsBefore = harness.turns.length;
  return {
    harness,
    run,
    cut,
    task,
    restart: (after: Roles) => {
      const next = harness.rebuildService(scriptOf(after, plan));
      next.recoverOnStartup();
      return next;
    },
    turnsAfter: (role: string) =>
      harness.turns.slice(turnsBefore).filter((turn) => turn.thread.team?.role === role),
    messages: () => store.listTeamMessages(run.id, { limit: 100 }).map((message) => message.text),
    settled: async () => {
      const done = await harness.waitForRun(
        run.id,
        (r) => r.status === "awaiting_final_approval",
        WAIT_MS,
      );
      return harness.repo.git("ls-tree", "--name-only", done.integrationBranch!).split("\n");
    },
  };
}
