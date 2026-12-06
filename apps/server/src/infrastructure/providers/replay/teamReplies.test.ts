import {
  extractFencedBlock,
  JudgeBlockSchema,
  parseTeamBlock,
  TaskResultSchema,
  TeamPlanSchema,
  VerdictBlockSchema,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  buildTeamPlan,
  fencedBlock,
  fixReply,
  judgeReply,
  planReply,
  resultReply,
  summaryReply,
  verdictReply,
} from "./teamReplies.js";

describe("buildTeamPlan", () => {
  it("builds a plan that validates against TeamPlanSchema", () => {
    expect(TeamPlanSchema.safeParse(buildTeamPlan("Add retries")).success).toBe(true);
  });

  it("makes the second task depend on the first with non-overlapping areas", () => {
    const [first, second] = buildTeamPlan("Add retries").tasks;
    expect(second?.dependsOn).toEqual([first?.id]);
    expect(first?.area.filter((area) => second?.area.includes(area))).toEqual([]);
  });

  it("clips very long goals so the plan stays within the schema limits", () => {
    const plan = buildTeamPlan("x".repeat(50_000));
    expect(TeamPlanSchema.safeParse(plan).success).toBe(true);
  });

  it("stays deterministic for the same goal", () => {
    expect(buildTeamPlan("Same goal")).toEqual(buildTeamPlan("Same goal"));
  });
});

describe("fencedBlock", () => {
  it("uses a fence longer than any backtick run inside the body", () => {
    const block = fencedBlock("chorus-verdict", { summary: "```code``` inside" });
    expect(block.startsWith("````chorus-verdict\n")).toBe(true);
    expect(block.endsWith("\n````")).toBe(true);
  });
});

describe("team replies", () => {
  it("plan reply carries a block that parses as a TeamPlan", () => {
    expect(parseTeamBlock(planReply("Add retries"), "chorus-plan", TeamPlanSchema).ok).toBe(true);
  });

  it("result reply carries a block that parses as a TaskResult", () => {
    expect(parseTeamBlock(resultReply("outline"), "chorus-result", TaskResultSchema)).toMatchObject(
      {
        ok: true,
        value: { filesChanged: ["outline.txt"] },
      },
    );
  });

  it("verdict reply carries a passing block that parses as a VerdictBlock", () => {
    expect(parseTeamBlock(verdictReply(), "chorus-verdict", VerdictBlockSchema)).toMatchObject({
      ok: true,
      value: { decision: "pass", score: 90 },
    });
  });

  it("judge reply carries a block that parses as a JudgeBlock naming the winner", () => {
    expect(parseTeamBlock(judgeReply("claude-a"), "chorus-judge", JudgeBlockSchema)).toMatchObject({
      ok: true,
      value: { winner: "claude-a" },
    });
  });

  it("fix reply reports a schema-valid result for the same task file", () => {
    expect(parseTeamBlock(fixReply("outline"), "chorus-result", TaskResultSchema)).toMatchObject({
      ok: true,
      value: { filesChanged: ["outline.txt"] },
    });
  });

  it("summary reply is markdown with the three requested sections and no block", () => {
    const reply = summaryReply("Add retries");
    for (const heading of ["## What changed", "## What was verified", "## Open risks"]) {
      expect(reply).toContain(heading);
    }
    for (const tag of ["chorus-plan", "chorus-result", "chorus-verdict", "chorus-judge"] as const) {
      expect(extractFencedBlock(reply, tag)).toBeNull();
    }
  });
});
