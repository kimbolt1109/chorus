import type { Run, Thread, TurnInput } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";

import { fileRestoreNotice } from "./sessionNotices.js";
import { emitThreadUpsert } from "./threadRecovery.js";
import { persistFlushedItem } from "./threadTurnEvents.js";

const QUOTE_LIMIT = 80;
/** A command of the CLI, such as /compact, only works at the very start of a message. */
const CLI_COMMAND = /^\/[a-z][\w:-]*(\s|$)/i;

/** Says in the thread that its files were put back to where `run` began, and owes the provider a note. */
export function recordFileRestore(
  {
    unitOfWork,
    clock,
    newId,
  }: { unitOfWork: UnitOfWork; clock: () => string; newId: () => string },
  run: Run,
  last: Run,
): void {
  unitOfWork.run((tx) => {
    const thread = tx.getThread(run.threadId);
    if (thread === null) return;
    const updated: Thread = {
      ...thread,
      fileRestores: [
        ...(thread.fileRestores ?? []),
        { toOrdinal: run.ordinal, afterOrdinal: last.ordinal },
      ],
      pendingNote: noteFor(run),
      updatedAt: clock(),
    };
    tx.putThread(updated);
    emitThreadUpsert(tx, updated);
  });
  persistFlushedItem(unitOfWork, run.threadId, last.id, fileRestoreNotice(newId(), run.ordinal));
}

function noteFor({ ordinal, input }: Run): string {
  const words = input.text.replace(/[\s\p{Cc}]+/gu, " ").trim();
  const start = words.length > QUOTE_LIMIT ? `${words.slice(0, QUOTE_LIMIT)}…` : words;
  const which = start === "" ? `turn ${ordinal}` : `turn ${ordinal}, which began "${start}"`;
  return `The owner put the files back to their state before ${which}. Commits were not undone. Check the files before you rely on earlier changes.`;
}

/** The note the provider still has to be told, unless this message could not carry it. */
export function owedNote(
  store: Pick<Store, "getThread">,
  threadId: string,
  input: TurnInput,
): string | null {
  if (CLI_COMMAND.test(input.text)) return null;
  return store.getThread(threadId)?.pendingNote ?? null;
}

export function markNoteTold(unitOfWork: UnitOfWork, threadId: string, note: string): void {
  unitOfWork.run((tx) => {
    const thread = tx.getThread(threadId);
    if (thread === null || thread.pendingNote !== note) return;
    const updated: Thread = { ...thread, pendingNote: undefined };
    tx.putThread(updated);
    emitThreadUpsert(tx, updated);
  });
}

interface Applied {
  run: Run;
  before: Applied | null;
}

/**
 * The turns whose file changes are not in the files any more. A later restore can bring back what
 * an earlier one undid, so the files are followed through every turn and every restore.
 */
export function undoneRuns(thread: Thread, runs: readonly Run[]): Set<string> {
  const restores = [...(thread.fileRestores ?? [])];
  if (restores.length === 0) return new Set();
  const atStart = new Map<number, Applied | null>();
  let files: Applied | null = null;
  const restoreBefore = (ordinal: number): void => {
    while (restores[0] !== undefined && restores[0].afterOrdinal < ordinal) {
      files = atStart.get(restores[0].toOrdinal) ?? null;
      restores.shift();
    }
  };
  for (const run of runs) {
    restoreBefore(run.ordinal);
    atStart.set(run.ordinal, files);
    files = { run, before: files };
  }
  restoreBefore(Infinity);
  const undone = new Set(runs.map(({ id }) => id));
  for (let applied: Applied | null = files; applied !== null; applied = applied.before) {
    undone.delete(applied.run.id);
  }
  return undone;
}
