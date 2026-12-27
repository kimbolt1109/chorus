import { describe, expect, it } from "vitest";

import {
  joinSections,
  renderCheckOutput,
  renderIssues,
  renderNumbered,
  renderResult,
  renderTask,
  sortIssues,
} from "./promptSections.js";
import type { PlannedTask, ReviewIssue, TaskResult } from "./teamPlan.js";

const task: PlannedTask = {
  id: "add-parser",
  title: "Add the parser",
  brief: "Write src/parser.ts.",
  dependsOn: [],
  area: [],
  kind: "implement",
  difficulty: "easy",
  topology: "solo",
  acceptance: ["Parses an empty file", "Rejects bad input"],
};

describe("joinSections", () => {
  it("joins sections with a blank line and drops null and false entries", () => {
    expect(joinSections(["a", null, "b", false, "c"])).toBe("a\n\nb\n\nc");
  });

  it("drops empty strings", () => {
    expect(joinSections(["a", "", "b"])).toBe("a\n\nb");
  });
});

describe("renderNumbered", () => {
  it("numbers items from one", () => {
    expect(renderNumbered(["x", "y"])).toBe("1. x\n2. y");
  });
});

describe("renderTask", () => {
  it("shows id, title, brief and numbered acceptance items", () => {
    const text = renderTask(task);
    expect(text).toContain("Task add-parser: Add the parser");
    expect(text).toContain("Brief:\nWrite src/parser.ts.");
    expect(text).toContain("1. Parses an empty file");
    expect(text).toContain("2. Rejects bad input");
  });

  it("says the area is not specified when it is empty and lists it otherwise", () => {
    expect(renderTask(task)).toContain("Area: not specified.");
    expect(renderTask({ ...task, area: ["src/a.ts", "src/b.ts"] })).toContain(
      "Area: src/a.ts, src/b.ts.",
    );
  });
});

describe("renderResult", () => {
  it("shows summary, files, checks and open questions", () => {
    const result: TaskResult = {
      summary: "Done",
      filesChanged: ["a.ts"],
      checks: [
        { command: "pnpm test", passed: true },
        { command: "pnpm lint", passed: false, note: "2 errors" },
      ],
      openQuestions: ["Why?"],
    };
    const text = renderResult(result);
    expect(text).toContain("Summary: Done");
    expect(text).toContain("Files changed: a.ts");
    expect(text).toContain("- pnpm test: passed");
    expect(text).toContain("- pnpm lint: failed (2 errors)");
    expect(text).toContain("- Why?");
  });

  it("says none for empty lists", () => {
    const text = renderResult({ summary: "Done", filesChanged: [], checks: [], openQuestions: [] });
    expect(text).toContain("Files changed: none");
    expect(text).toContain("- none reported");
    expect(text).toContain("Open questions: none");
  });
});

describe("sortIssues", () => {
  it("orders blocker, major, minor, nit and keeps given order within a severity", () => {
    const issues: ReviewIssue[] = [
      { severity: "nit", description: "n" },
      { severity: "major", description: "m1" },
      { severity: "blocker", description: "b" },
      { severity: "major", description: "m2" },
    ];
    expect(sortIssues(issues).map((issue) => issue.description)).toEqual(["b", "m1", "m2", "n"]);
  });

  it("does not change the input array", () => {
    const issues: ReviewIssue[] = [
      { severity: "nit", description: "n" },
      { severity: "blocker", description: "b" },
    ];
    sortIssues(issues);
    expect(issues[0]?.description).toBe("n");
  });
});

describe("renderIssues", () => {
  it("shows severity, file and line when present", () => {
    const text = renderIssues([
      { severity: "major", description: "no test" },
      { severity: "blocker", file: "a.ts", line: 3, description: "crash" },
      { severity: "minor", file: "b.ts", description: "naming" },
    ]);
    expect(text).toBe(
      "1. [blocker] a.ts:3 - crash\n2. [major] - no test\n3. [minor] b.ts - naming",
    );
  });
});

describe("renderCheckOutput", () => {
  it("shows the command, the outcome and the output tail in a fence", () => {
    const text = renderCheckOutput({ command: "pnpm test", passed: true, tail: "ok\n" });
    expect(text).toContain("`pnpm test` passed");
    expect(text).toContain("```text\nok\n```");
  });

  it("marks a failed check and a missing tail", () => {
    const text = renderCheckOutput({ command: "pnpm test", passed: false, tail: "  \n" });
    expect(text).toContain("FAILED");
    expect(text).toContain("(no output)");
  });

  it("does not call an excerpt the last output", () => {
    const failed = { command: "x", passed: false, tail: "(3 lines left out)\nend" };
    expect(renderCheckOutput(failed)).toContain("Last output:");
    expect(renderCheckOutput({ ...failed, cut: true })).toContain("Output, shortened:");
    expect(renderCheckOutput({ ...failed, passed: true, cut: true })).toContain("Last output:");
  });

  it("keeps backticks in the tail from closing the fence", () => {
    const text = renderCheckOutput({ command: "x", passed: true, tail: "a\n```\nb" });
    expect(text).toContain("````text");
  });
});
