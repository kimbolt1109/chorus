import { describe, expect, it } from "vitest";

import { openWorkbench } from "./workbench.fixtures.js";

const RUN = {
  id: "run-1",
  goal: "Add the ledger",
  status: "running",
  projectId: "p1",
  options: { conductor: { model: "opus-5" }, maxParallel: 2, reviewersPerTask: 1 },
  plan: null,
  feedback: [],
  conductorThreadId: null,
  integrationBranch: null,
  baseBranch: null,
  baseRef: null,
  summary: null,
  failure: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

describe("words typed while a section is open", () => {
  it("cancel no team run, also when they end with Enter", async () => {
    const app = await openWorkbench({ shell: { teamRuns: [RUN as never] } });
    await app.type("/teams");
    await app.press("return");
    expect(app.screen()).toContain("Add the ledger");
    await app.type("continue");
    app.clock.now += 5_000;
    await app.press("return");
    expect(app.sent("teams.cancel")).toEqual([]);
  });

  it("close a question with the first letter, and no question cancels anything unread", async () => {
    const app = await openWorkbench({ shell: { teamRuns: [RUN as never] } });
    await app.type("/teams");
    await app.press("return");
    await app.type("c");
    await app.press("return");
    expect(app.sent("teams.cancel")).toEqual([]);
    expect(app.screen()).toContain("Cancel this team run?");
    await app.type("j");
    expect(app.workbench.state().modal).toBeNull();

    await app.type("c");
    app.clock.now += 1_000;
    await app.press("return");
    expect(app.sent("teams.cancel")).toEqual([{ runId: "run-1" }]);
    expect(app.toastText()).toBe("Run cancelled.");
  });
});
