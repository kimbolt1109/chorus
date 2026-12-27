import { endOfText, LAST_WORDS_CHARS, type LastWords, type TeamTask } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";

/** A turn that failed for a passing reason is tried again, and those runs can be without a word. */
const RUNS_LOOKED_AT = 5;
const TODOS_KEPT = 10;
const TODO_CHARS = 200;

/** The reply format an agent ends with says nothing the words before it do not. */
const CLOSING_BLOCK = /```chorus-[a-z]+\n[\s\S]*$/;

/**
 * What the worker of a failed task said last and had not done yet by its own list; null when it
 * never said anything. The words are an agent's own and nobody checked them.
 */
export function lastWordsOf(
  store: Pick<Store, "listRuns" | "listItemsOfType">,
  task: Pick<TeamTask, "activeThreadId" | "result">,
): LastWords | null {
  if (task.activeThreadId === null) return null;
  for (const run of store.listRuns(task.activeThreadId, { limit: RUNS_LOOKED_AT })) {
    const own = <Item extends { parentItemId?: string }>(items: Item[]) =>
      items.filter((item) => item.parentItemId === undefined);
    const said = own(store.listItemsOfType(run.id, "assistant_message"))
      .map(({ text }) => text.trim())
      .filter((text) => text !== "")
      .join("\n\n");
    if (said === "") continue;
    const words = said.replace(CLOSING_BLOCK, "").trim() || (task.result?.summary ?? "");
    const todos = (own(store.listItemsOfType(run.id, "todo_list")).at(-1)?.entries ?? [])
      .filter(({ status, text }) => status !== "completed" && text.trim() !== "")
      .slice(0, TODOS_KEPT)
      .map(({ text }) => text.trim().slice(0, TODO_CHARS));
    return {
      ...(words === "" ? {} : { lastWords: endOfText(words, LAST_WORDS_CHARS) }),
      ...(todos.length === 0 ? {} : { openTodos: todos }),
    };
  }
  return null;
}
