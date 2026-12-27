import type { Run } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { openWorkbench, threadSnapshot } from "./workbench.fixtures.js";

const turn = (ordinal: number) =>
  ({ id: `r${ordinal}`, threadId: "t1", ordinal, status: "completed" }) as unknown as Run;

/** The terminal after /revert in a thread with these turns. */
async function askToRevert(...runs: Run[]) {
  const app = await openWorkbench({ thread: (id) => threadSnapshot(id, { runs }) });
  await app.workbench.actions.openThread("t1");
  await app.type("/revert");
  await app.press("return");
  return app;
}

describe("the question before a turn is reverted", () => {
  it("says that uncommitted changes go, and reverts only after Enter", async () => {
    const app = await askToRevert(turn(6), turn(7));
    const { modal } = app.workbench.state();
    const question = modal?.kind === "confirm" ? modal.body : "";
    expect(question).toContain("before turn 7");
    expect(question).toContain("Uncommitted changes made during or after it are undone");
    expect(app.sent("threads.revert")).toEqual([]);
    await app.press("return");
    expect(app.sent("threads.revert")).toEqual([{ threadId: "t1", runId: "r7" }]);
  });

  it("is about the turn it names, also when a newer one has come since", async () => {
    const app = await askToRevert(turn(7));
    app.event("thread", { type: "run.upserted", run: turn(8) });
    await app.press("return");
    expect(app.sent("threads.revert")).toEqual([{ threadId: "t1", runId: "r7" }]);
  });

  it("is not asked where there is no turn", async () => {
    const app = await askToRevert();
    expect(app.workbench.state().modal).toBeNull();
    expect(app.toastText()).toBe("This thread has no turn to revert.");
  });
});
