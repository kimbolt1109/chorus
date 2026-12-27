import { describe, expect, it } from "vitest";

import { openQuestionsOf, openQuestionsSection } from "./openQuestions.js";
import { buildSummaryPrompt } from "./prompts.js";
import { teamTask } from "./team.fixtures.js";

const asking = (id: string, openQuestions: string[], status: "merged" | "skipped" = "merged") =>
  teamTask(id, status, {
    result: { summary: `Did ${id}`, filesChanged: [], checks: [], openQuestions },
  });

describe("the open questions of a run", () => {
  it("are listed by task, word for word, without empty ones", () => {
    const tasks = [asking("a", ["May alpha.txt\n  drop the BOM?", " "]), asking("b", [])];
    const { title } = tasks[0]!.planned;
    expect(openQuestionsSection(tasks)).toBe(
      `## Questions the agents left open\n- ${title}: May alpha.txt drop the BOM?`,
    );
    expect(openQuestionsSection([tasks[1]!])).toBe("");
  });

  it("stop at five per task, and leave out work that is not in the result", () => {
    const many = asking(
      "a",
      Array.from({ length: 9 }, (_, at) => `Q${at}?`),
    );
    const section = openQuestionsSection([many, asking("b", ["Not merged?"], "skipped")]);
    expect(section).toContain("Q4?");
    expect(section).not.toContain("Q5?");
    expect(section).toContain("4 more, in its thread");
    expect(section).not.toContain("Not merged?");
    expect(openQuestionsOf(asking("b", ["Not merged?"], "skipped"))).toEqual([]);
  });

  it("are given to the conductor, who is told that they follow its summary", () => {
    const input = {
      goal: "Ship",
      tasks: [{ title: "A", status: "merged", summary: "Did a" }],
      checkOutput: null,
    };
    const openQuestions = openQuestionsSection([asking("a", ["Drop the BOM?"])]);
    const prompt = buildSummaryPrompt({ ...input, openQuestions });
    expect(prompt).toContain("Drop the BOM?");
    expect(prompt).toMatch(/do not repeat them/i);
    expect(buildSummaryPrompt(input)).not.toMatch(/questions/i);
  });
});
