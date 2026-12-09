import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import { needsYouCount, needsYouItems } from "./needsYou";

describe("needsYouItems", () => {
  it("is empty without a snapshot", () => {
    expect(needsYouItems(null)).toEqual([]);
    expect(needsYouCount(null)).toBe(0);
  });

  it("lists waiting threads newest first, then plans, then results", () => {
    const { shell } = createDemoData();
    const run = shell.teamRuns[0];
    if (!run) throw new Error("No demo team run");
    const withRuns = {
      ...shell,
      teamRuns: [
        { ...run, id: "merge", status: "awaiting_final_approval" as const },
        { ...run, id: "plan", status: "awaiting_plan_approval" as const },
        { ...run, id: "busy", status: "running" as const },
      ],
    };
    const items = needsYouItems(withRuns);
    expect(items.map((item) => (item.kind === "thread" ? item.thread.id : item.run.id))).toEqual([
      "replay-harness",
      "harbor-guides",
      "ledger-totals",
      "plan",
      "merge",
    ]);
    expect(needsYouCount(withRuns)).toBe(5);
  });

  it("leaves out archived and snoozed threads", () => {
    const { shell } = createDemoData();
    const hidden = shell.threads.map((thread) =>
      thread.status === "waiting" ? { ...thread, archived: true } : thread,
    );
    expect(needsYouCount({ ...shell, threads: hidden, teamRuns: [] })).toBe(0);
    const snoozed = shell.threads.map((thread) =>
      thread.status === "waiting" ? { ...thread, lifecycle: "snoozed" as const } : thread,
    );
    expect(needsYouCount({ ...shell, threads: snoozed, teamRuns: [] })).toBe(0);
  });
});
