import type { TeamTask } from "@chorus/core";
import { expect, it } from "vitest";

import { TeamPersistence } from "@/domain/teams/teamPersistence.js";

import { aProject, aTeamRun, aTeamTask } from "@tests/support/entities.js";
import { createStreamRig } from "@tests/support/streams.js";

it("cancels a team run although one of its tasks cannot be read", () => {
  const { store, unitOfWork } = createStreamRig();
  try {
    const run = aTeamRun({ status: "running" });
    const newer = { ...aTeamTask({ id: "newer", runId: run.id }), status: "from-2028" };
    store.transaction((tx) => {
      tx.putProject(aProject());
      tx.putTeamRun(run);
      tx.putTeamTask(newer as unknown as TeamTask);
      tx.putTeamTask(aTeamTask({ id: "working", runId: run.id, status: "running" }));
      tx.putTeamTask(aTeamTask({ id: "done", runId: run.id, status: "merged" }));
    });

    new TeamPersistence(store, unitOfWork).cancelRunAndTasks(run.id);

    expect(store.getTeamRun(run.id)?.status).toBe("cancelled");
    expect(store.listTeamTasks(run.id).map(({ id, status }) => [id, status])).toEqual([
      ["working", "cancelled"],
      ["done", "merged"],
    ]);
    expect(() => store.transaction((tx) => tx.listTeamTasks(run.id))).toThrow(
      /team_tasks row ".*newer".*status/,
    );
  } finally {
    store.close();
  }
});
