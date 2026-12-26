import type { TeamTask } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { visibleWidth } from "@/ui/ansi.js";

import { openQuestionLines } from "./openQuestions.js";

function task(title: string, openQuestions: string[] | null): TeamTask {
  const result =
    openQuestions === null ? null : { summary: "s", filesChanged: [], checks: [], openQuestions };
  return { planned: { title }, result } as unknown as TeamTask;
}

const ROOMY = 40;

describe("openQuestionLines", () => {
  it("is empty when no worker asked anything", () => {
    const tasks = [task("A", null), task("B", []), task("C", [" "])];
    expect(openQuestionLines(tasks, 60, ROOMY)).toEqual([]);
    expect(openQuestionLines(tasks, 60, 0)).toEqual([]);
  });

  it("names the task of each question and wraps to the column", () => {
    const lines = openQuestionLines(
      [task("Store entries", ["May the ledger file drop its BOM?\nI assumed yes."])],
      30,
      ROOMY,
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
    const lines = openQuestionLines([task("A", many), task("B", ["last?"])], 60, ROOMY);
    expect(lines).toContain("  · q5?");
    expect(lines).not.toContain("  · q6?");
    expect(lines).toContain("  · last?");
    expect(lines).toContain("  … 2 more, in the workers' threads");
  });

  it("cuts a question that would fill the column", () => {
    const lines = openQuestionLines([task("A", ["word ".repeat(200)])], 40, ROOMY);
    expect(lines).toHaveLength(9);
    expect(lines.at(-2)).toBe("    …");
  });

  it("leaves room for the task list below, however many questions there are", () => {
    const tasks = Array.from({ length: 12 }, (_, index) => task(`Task ${index}`, ["a?", "b?"]));
    const lines = openQuestionLines(tasks, 60, ROOMY);
    expect(lines.length).toBeLessThanOrEqual(15);
    const shown = lines.filter((line) => line.startsWith("  · ")).length;
    expect(lines).toContain(`  … ${24 - shown} more, in the workers' threads`);
  });

  it("never takes more lines than there are, and always says how much was asked", () => {
    const tasks = [task("A", ["word ".repeat(60), "b?"]), task("B", ["c?"]), task("C", ["d?"])];
    for (let room = 6; room <= 20; room += 1) {
      const lines = openQuestionLines(tasks, 40, room);
      expect(lines.length).toBeLessThanOrEqual(room);
      expect(lines).toContain("  A");
      const shown = lines.filter((line) => line.startsWith("  · ")).length;
      if (shown < 4) expect(lines).toContain(`  … ${4 - shown} more, in the workers' threads`);
    }
    for (const room of [5, 1, 0, -3]) {
      expect(openQuestionLines(tasks, 40, room)).toEqual([
        "Questions from workers: 4, in the workers' threads",
      ]);
    }
  });
});
