import type { TeamTask } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { visibleWidth } from "@/ui/ansi.js";

import { openQuestionLines } from "./openQuestions.js";

function task(title: string, openQuestions: string[] | null): TeamTask {
  const result =
    openQuestions === null ? null : { summary: "s", filesChanged: [], checks: [], openQuestions };
  return { planned: { title }, result } as unknown as TeamTask;
}

describe("openQuestionLines", () => {
  it("is empty when no worker asked anything", () => {
    expect(openQuestionLines([task("A", null), task("B", []), task("C", [" "])], 60)).toEqual([]);
  });

  it("names the task of each question and wraps to the column", () => {
    const lines = openQuestionLines(
      [task("Store entries", ["May the ledger file drop its BOM?\nI assumed yes."])],
      30,
    );
    expect(lines).toEqual([
      "Questions from workers:",
      "  Store entries",
      "  · May the ledger file drop",
      "    its BOM?",
      "    I assumed yes.",
      "",
    ]);
    expect(lines.every((line) => visibleWidth(line) <= 30)).toBe(true);
  });

  it("shows at most five questions of one task and counts the rest", () => {
    const many = Array.from({ length: 7 }, (_, index) => `q${index + 1}?`);
    const lines = openQuestionLines([task("A", many), task("B", ["last?"])], 60);
    expect(lines).toContain("  · q5?");
    expect(lines).not.toContain("  · q6?");
    expect(lines).toContain("  · last?");
    expect(lines).toContain("  … 2 more, in the workers' threads");
  });

  it("cuts a question that would fill the column", () => {
    const lines = openQuestionLines([task("A", ["word ".repeat(200)])], 40);
    expect(lines).toHaveLength(9);
    expect(lines.at(-2)).toBe("    …");
  });

  it("leaves room for the task list below, however many questions there are", () => {
    const tasks = Array.from({ length: 12 }, (_, index) => task(`Task ${index}`, ["a?", "b?"]));
    const lines = openQuestionLines(tasks, 60);
    expect(lines.length).toBeLessThanOrEqual(15);
    const shown = lines.filter((line) => line.startsWith("  · ")).length;
    expect(lines).toContain(`  … ${24 - shown} more, in the workers' threads`);
  });
});
