import type { Run, ThreadItem, ThreadSnapshot } from "@chorus/core";

/** One item per run: drawn rows are kept by item, so a new one each frame would be drawn again. */
const inputItems = new WeakMap<Run, ThreadItem>();

function inputItem(run: Run): ThreadItem {
  const known = inputItems.get(run);
  if (known !== undefined) return known;
  const { text, attachments } = run.input;
  // The ID the server gives this message when it stores it itself.
  const id = `${run.id}:input`;
  const entry: ThreadItem = {
    runId: run.id,
    item: { id, type: "user_message", status: "completed", text, attachments },
  };
  inputItems.set(run, entry);
  return entry;
}

/**
 * A turn's items with the message that began it in front. Few providers send that message back, so
 * it is taken from the run, unless an item already repeats it. A turn that still waits in the queue
 * has nothing to show yet.
 */
export function withOwnMessage(run: Run, items: readonly ThreadItem[]): readonly ThreadItem[] {
  const { text, attachments } = run.input;
  const isEmpty = text.trim() === "" && attachments.length === 0;
  if (isEmpty || (run.status === "queued" && items.length === 0)) return items;
  const hasIt = items.some(
    ({ item }) =>
      item.type === "user_message" &&
      (item.id === `${run.id}:input` || item.text.trim() === text.trim()),
  );
  return hasIt ? items : [inputItem(run), ...items];
}

export function itemsByRun(items: readonly ThreadItem[]): Map<string, ThreadItem[]> {
  const byRun = new Map<string, ThreadItem[]>();
  for (const entry of items) {
    const list = byRun.get(entry.runId);
    if (list === undefined) byRun.set(entry.runId, [entry]);
    else list.push(entry);
  }
  return byRun;
}

/** Every item of a thread in the order it is drawn, the owner's own messages included. */
export function transcriptItems({ runs, items }: ThreadSnapshot): ThreadItem[] {
  const byRun = itemsByRun(items);
  const known = new Set(runs.map(({ id }) => id));
  return [
    ...items.filter(({ runId }) => !known.has(runId)),
    ...[...runs]
      .sort((a, b) => a.ordinal - b.ordinal)
      .flatMap((run) => withOwnMessage(run, byRun.get(run.id) ?? [])),
  ];
}
