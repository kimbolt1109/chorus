import type { TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import { anAssistantItem, aRun, aTeamTask } from "@tests/support/entities.js";

import { lastWordsOf } from "./lastWords.js";

type Todo = Extract<TurnItem, { type: "todo_list" }>["entries"][number];

const todos = (...entries: Todo[]): TurnItem => ({
  id: "todo",
  status: "completed",
  type: "todo_list",
  entries,
});

/** A thread whose runs, newest first, hold these items. */
function threadOf(...runs: TurnItem[][]) {
  return {
    listRuns: () => runs.map((_, at) => aRun({ id: `run-${at}` })),
    listItemsOfType: (runId: string, type: string) =>
      runs[Number(runId.slice(4))]!.filter((item) => item.type === type),
  } as unknown as Pick<Store, "listRuns" | "listItemsOfType">;
}

const task = aTeamTask({ activeThreadId: "worker" });

describe("the last words of a failed worker", () => {
  it("are all it said in its last run, and its open to-dos", () => {
    const store = threadOf([
      anAssistantItem("a", "FINDING: the header is optional."),
      todos({ text: "Old list", status: "pending" }),
      todos({ text: "Read it", status: "completed" }, { text: "Totals", status: "in_progress" }),
      anAssistantItem("b", "Now the totals line."),
    ]);
    expect(lastWordsOf(store, task)).toEqual({
      lastWords: "FINDING: the header is optional.\n\nNow the totals line.",
      openTodos: ["Totals"],
    });
  });

  it("come from the last run that has any", () => {
    const store = threadOf([], [anAssistantItem("a", "LEFT: the footer.")]);
    expect(lastWordsOf(store, task)).toEqual({ lastWords: "LEFT: the footer." });
    expect(lastWordsOf(threadOf([], []), task)).toBeNull();
    expect(lastWordsOf(store, aTeamTask({ activeThreadId: null }))).toBeNull();
  });

  it("leave out its result block and what its own helpers said", () => {
    const helper = { ...anAssistantItem("h", "From a helper"), parentItemId: "call" };
    const block = '```chorus-result\n{"summary":"x"}\n```';
    const store = threadOf([helper, anAssistantItem("a", `All done.\n\n${block}`)]);
    expect(lastWordsOf(store, task)).toEqual({ lastWords: "All done." });
    const result = { summary: "Wrote alpha", filesChanged: [], checks: [], openQuestions: [] };
    const onlyBlock = threadOf([anAssistantItem("a", block)]);
    expect(lastWordsOf(onlyBlock, { ...task, result })).toEqual({ lastWords: "Wrote alpha" });
  });

  it("keep the end of a long reply", () => {
    const store = threadOf([anAssistantItem("a", `${"word ".repeat(2_000)}LEFT: the footer.`)]);
    const { lastWords = "" } = lastWordsOf(store, task) ?? {};
    expect(lastWords).toMatch(/LEFT: the footer\.$/);
    expect(lastWords.length).toBeLessThan(1_550);
  });
});
