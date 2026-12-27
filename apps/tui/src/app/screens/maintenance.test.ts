import type { MaintenanceDiagnostics, ReclaimResult } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { heldAnswer, openWorkbench } from "@/app/workbench.fixtures.js";

const MB = 1_048_576;

const child = (id: string, label: string) => ({
  kind: "thread" as const,
  id,
  label,
  profileId: "claude",
});

const diagnostics = (activeChildren: MaintenanceDiagnostics["activeChildren"]) => ({
  uptimeSeconds: 60,
  memoryRssBytes: 90 * MB,
  memoryHeapUsedBytes: 40 * MB,
  dbSizeBytes: 300 * MB,
  dbReclaimableBytes: 20 * MB,
  eventCount: 1200,
  usageRecordCount: 7,
  activeChildren,
  recentLogs: [],
});

const reclaimed = (dryRun: boolean): ReclaimResult => ({
  dryRun,
  prunedEvents: 1500,
  prunedUsageRecords: 40,
  beforeBytes: 300 * MB,
  afterBytes: 280 * MB,
  reclaimedBytes: 20 * MB,
  unusedAttachments: 2,
  unusedAttachmentBytes: 3 * MB,
});

/** The settings with this maintenance row selected. */
async function openAt(
  row: string,
  children: MaintenanceDiagnostics["activeChildren"][] = [],
  { until, teamRuns = [] }: { until?: Promise<void>; teamRuns?: object[] } = {},
) {
  let asked = 0;
  const app = await openWorkbench({
    shell: { teamRuns: teamRuns as never },
    answer: async (method) => {
      if (method.startsWith("maintenance.")) await until;
      if (method === "backends.list") return { clis: [] };
      if (method === "devices.list") return [];
      if (method === "preferences.get") {
        return { remote: { enabled: false, host: "127.0.0.1", port: 4317 } };
      }
      if (method === "maintenance.diagnostics") {
        asked += 1;
        return diagnostics(children[Math.min(asked, children.length) - 1] ?? []);
      }
      if (method === "maintenance.reclaim") {
        const { dryRun } = app.sent(method).at(-1) as { dryRun: boolean };
        return reclaimed(dryRun);
      }
      return undefined;
    },
  });
  await app.type("/settings");
  await app.press("return");
  for (let step = 0; step < 60 && !app.screen().includes(row); step += 1) await app.press("down");
  /** Enter on the question, once there was time to read it. */
  const agree = async () => {
    app.clock.now += 1_000;
    await app.press("return");
  };
  const question = () => {
    const { modal } = app.workbench.state();
    return modal?.kind === "confirm" ? `${modal.title}\n${modal.body}` : null;
  };
  return { app, agree, question };
}

const RECLAIM = "Press Enter to measure the database.";
const DIAGNOSTICS = "Press Enter to load diagnostics.";

describe("reclaiming space", () => {
  it("says what goes, and only then does it", async () => {
    const { app, agree, question } = await openAt(RECLAIM);
    expect(app.screen()).toContain("f reclaim now");
    await app.type("f");
    expect(app.sent("maintenance.reclaim")).toMatchObject([{ dryRun: true }]);
    expect(question()).toContain("1,500 events and 40 usage rows");
    expect(question()).toContain("2 unused uploads (3 MB)");
    expect(question()).toContain("cannot be undone");
    await agree();
    expect(app.sent("maintenance.reclaim")).toEqual([
      { dryRun: true, pruneEventsOlderThanDays: 30 },
      { dryRun: false, pruneEventsOlderThanDays: 30 },
    ]);
    expect(app.toastText()).toBe("Freed 20 MB. The database is now 280 MB.");
  });

  it("is not started from another row", async () => {
    const { app, question } = await openAt(DIAGNOSTICS);
    await app.type("f");
    expect(question()).toBeNull();
    expect(app.sent("maintenance.reclaim")).toEqual([]);
    expect(app.toastText()).toBe("Select Reclaim space first.");
  });

  it("shows the size of the database after Enter", async () => {
    const { app } = await openAt(RECLAIM);
    await app.press("return");
    expect(app.screen()).toContain("Database 300 MB · 20 MB reclaimable");
  });
});

describe("a question that has to wait for the server", () => {
  const RUN = { id: "r1", goal: "Add the ledger", status: "running", feedback: [], plan: null };
  const team = {
    ...RUN,
    projectId: "p1",
    options: { conductor: { model: "opus-5" }, maxParallel: 2, reviewersPerTask: 1 },
    conductorThreadId: null,
    summary: null,
    failure: null,
    updatedAt: "2026-12-01T10:00:00.000Z",
  };
  const cases = [
    { key: "f", row: RECLAIM, title: "Reclaim space?", hint: "press f on Reclaim space" },
    { key: "s", row: DIAGNOSTICS, title: "Stop this thread?", hint: "press s on Diagnostics" },
  ];

  /** Presses the key on its row; the server answers when `answer` is called. */
  async function pressed({ key, row }: { key: string; row: string }) {
    const held = heldAnswer<void>();
    const opened = await openAt(row, [[child("t1", "Refactor")]], {
      until: held.promise,
      teamRuns: [team],
    });
    const press = () => {
      void opened.app.tap(key, { sequence: key });
      return opened.app.settle();
    };
    await press();
    const answer = async () => {
      held.give();
      await opened.app.settle();
    };
    return { ...opened, press, answer };
  }

  it.each(cases)("leaves the owner's dialog alone when $key is answered late", async (item) => {
    const { app, answer, question } = await pressed(item);
    await app.press("escape");
    await app.type("/teams");
    await app.press("return");
    await app.type("pa long message to the team");
    await answer();
    expect(app.workbench.state().modal).toMatchObject({
      kind: "prompt",
      value: { text: "a long message to the team" },
    });
    expect(question()).toBeNull();
    expect(app.toastText()).toContain(item.hint);
  });

  it.each(cases)("does not ask in the conversation when $key is answered late", async (item) => {
    const { app, answer, question } = await pressed(item);
    await app.press("escape");
    await answer();
    expect(question()).toBeNull();
    expect(app.toastText()).toContain(item.hint);
  });

  it.each(cases)("leaves a dialog of the settings alone when $key is answered", async (item) => {
    const { app, answer, question } = await pressed(item);
    await app.type("n");
    await answer();
    expect(app.workbench.state().modal).toMatchObject({ kind: "form", title: "Pair a device" });
    expect(question()).toBeNull();
    expect(app.toastText()).toContain(item.hint);
  });

  it("does not replace the question that is already there", async () => {
    const [reclaiming, stopping] = cases;
    const { app, answer, question } = await pressed(reclaiming!);
    await app.press("up");
    void app.tap("s", { sequence: "s" });
    await answer();
    expect(question()).toContain(reclaiming!.title);
    expect(app.toastText()).toContain(stopping!.hint);
  });

  it.each(cases)("asks once when $key was pressed twice", async (item) => {
    const { app, press, answer, question } = await pressed(item);
    await press();
    await answer();
    expect(question()).toContain(item.title);
    expect(app.toastText()).toBeUndefined();
  });
});

describe("the diagnostics", () => {
  it("stay on the row once they were loaded", async () => {
    const { app } = await openAt(DIAGNOSTICS, [[child("t1", "Refactor")]]);
    await app.press("return");
    await app.press("escape");
    expect(app.screen()).toContain("thread Refactor (claude)");
    expect(app.screen()).toContain("s stop the first active child");
  });

  it("stop the child that is running now, once the owner has agreed to that one", async () => {
    const { app, agree, question } = await openAt(DIAGNOSTICS, [
      [child("old", "Finished by now")],
      [child("t2", "Write docs"), child("t3", "Other")],
    ]);
    await app.press("return");
    await app.press("escape");
    await app.type("s");
    expect(question()).toContain("Write docs");
    expect(app.sent("maintenance.stopChild")).toEqual([]);
    await agree();
    expect(app.sent("maintenance.stopChild")).toEqual([{ kind: "thread", id: "t2" }]);
  });

  it("say so when nothing is running", async () => {
    const { app, question } = await openAt(DIAGNOSTICS);
    await app.type("s");
    expect(question()).toBeNull();
    expect(app.toastText()).toBe("No active child to stop.");
  });
});
