import type { RuntimeRequest } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { approvalFacts } from "./approvalFacts.js";

const request = (extra: object) =>
  ({
    kind: "approval",
    id: "r",
    subject: "command",
    title: "Run command",
    detail: "npm test",
    options: [],
    openedAt: "2026-12-28T00:00:00.000Z",
    ...extra,
  }) as Extract<RuntimeRequest, { kind: "approval" }>;

describe("approvalFacts", () => {
  it("warns of a folder outside the project and of a command that leaves the sandbox", () => {
    const says = { cwd: "C:\\other", leavesSandbox: true, reason: "Clean \u001b[31mup" };
    expect(approvalFacts(request(says), "C:\\work")).toEqual({
      warnings: ["Runs in C:\\other, outside this project", "Asks to run outside the sandbox"],
      notes: ["Reason given: Clean up"],
    });
  });

  it("only notes a folder of the project, and has nothing to add to a plain command", () => {
    expect(approvalFacts(request({ cwd: "C:\\work\\apps" }), "C:\\work")).toEqual({
      warnings: [],
      notes: ["Runs in C:\\work\\apps"],
    });
    expect(approvalFacts(request({}), "C:\\work")).toEqual({ warnings: [], notes: [] });
  });
});
