import { describe, expect, it } from "vitest";

import { filesOfTask, nameFiles, renderMergedTasks, type MergedTask } from "./mergedTasks.js";

const merged = (id: string, count = 5): MergedTask => ({
  id,
  title: `Title of ${id}`,
  files: {
    paths: Array.from({ length: count }, (_, at) => `packages/server/src/${id}/module${at}.ts`),
    total: count,
  },
});

describe("the files of a merged task", () => {
  it("come from git, and from the worker's report only where git was not asked", () => {
    const result = { filesChanged: ["claimed.ts"] };
    const file = { path: "real.ts", added: 1, removed: 0 };
    const changed = { files: [file], total: 7, added: 7, removed: 0 };
    expect(filesOfTask({ changed, result })).toEqual({ paths: ["real.ts"], total: 7 });
    expect(filesOfTask({ result })).toEqual({ paths: ["claimed.ts"], total: 1 });
    expect(filesOfTask({ result: null })).toEqual({ paths: [], total: 0 });
  });

  it("are named up to a number, and the rest counted", () => {
    expect(nameFiles({ paths: ["a", "b", "c"], total: 9 }, 2)).toBe("a, b and 7 more");
    expect(nameFiles({ paths: ["a", "b"], total: 2 }, 2)).toBe("a, b");
    expect(nameFiles({ paths: ["a\n- b"], total: 1 }, 2)).toBe("a - b");
    expect(nameFiles({ paths: [], total: 0 }, 2)).toBe("");
  });
});

describe("renderMergedTasks", () => {
  it("gives each task one line with at most three files", () => {
    const text = renderMergedTasks([merged("a", 1), merged("b", 5), merged("c", 0)], 4_000);
    expect(text.split("\n")).toEqual([
      "- a (Title of a): packages/server/src/a/module0.ts",
      "- b (Title of b): packages/server/src/b/module0.ts, packages/server/src/b/module1.ts, packages/server/src/b/module2.ts and 2 more",
      "- c (Title of c)",
    ]);
  });

  it("shortens the oldest first when there is no room for every file", () => {
    const tasks = Array.from({ length: 30 }, (_, at) => merged(`task-${at}`));
    const text = renderMergedTasks(tasks, 4_000);
    const lines = text.split("\n");
    expect(text.length).toBeLessThanOrEqual(4_000);
    expect(lines).toHaveLength(30);
    const withFiles = lines.map((line) => line.includes("module0"));
    expect(withFiles[0]).toBe(false);
    expect(withFiles.at(-1)).toBe(true);
    expect(withFiles.lastIndexOf(false)).toBeLessThan(withFiles.indexOf(true));
  });

  it("counts the oldest when not even their titles fit, and never goes past its size", () => {
    const tasks = Array.from({ length: 30 }, (_, at) => merged(`task-${at}`));
    for (const maxChars of [100, 300, 700]) {
      const text = renderMergedTasks(tasks, maxChars);
      expect(text.length).toBeLessThanOrEqual(maxChars);
      expect(text).toMatch(/^- and \d+ earlier ones\n/);
      expect(text).toContain("task-29");
    }
    expect(renderMergedTasks([], 100)).toBe("");
  });
});
