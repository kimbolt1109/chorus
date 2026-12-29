import type { Run, Thread, TurnInput } from "@chorus/core";

import type { RestoreResult } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { StoreWrites } from "@/domain/streams/unitOfWork.js";
import { quotedLength } from "@/lib/commandLine.js";
import { oneLine } from "@/lib/oneLine.js";

import { brokenRestoreNotice, fileRestoreNotice } from "./sessionNotices.js";
import { emitThreadUpsert } from "./threadRecovery.js";
import { persistFlushedItem } from "./threadTurnEvents.js";

const QUOTE_LIMIT = 80;
/** A command of the CLI, such as /compact, only works at the very start of a message. */
const CLI_COMMAND = /^\/[a-z][\w:-]*(\s|$)/i;

/**
 * Says in the thread that its files were put back to where `run` began and that `copy` is the commit
 * with the files as they were, and owes the provider a note. `result` is what the restore did about
 * links to folders, or why it broke off.
 */
export function recordFileRestore(
  {
    unitOfWork,
    clock,
    newId,
  }: { unitOfWork: StoreWrites; clock: () => string; newId: () => string },
  run: Run,
  last: Run,
  copy: string,
  result: RestoreResult | { brokeOff: string },
): void {
  const isBroken = "brokeOff" in result;
  unitOfWork.run((tx) => {
    const thread = tx.getThread(run.threadId);
    if (thread === null) return;
    const updated: Thread = {
      ...thread,
      // Which changes a restore that broke off took away is not known, so no turn counts as undone.
      ...(isBroken
        ? {}
        : {
            fileRestores: [
              ...(thread.fileRestores ?? []),
              { toOrdinal: run.ordinal, afterOrdinal: last.ordinal },
            ],
          }),
      pendingNote: noteFor(run, isBroken),
      updatedAt: clock(),
    };
    tx.putThread(updated);
    emitThreadUpsert(tx, updated);
  });
  const notice =
    "brokeOff" in result
      ? brokenRestoreNotice(newId(), run.ordinal, copy, result.brokeOff)
      : fileRestoreNotice(newId(), run.ordinal, copy, result);
  persistFlushedItem(unitOfWork, run.threadId, last.id, notice);
}

function noteFor({ ordinal, input }: Run, brokeOff: boolean): string {
  const start = oneLine(input.text, QUOTE_LIMIT);
  const which = start === "" ? `turn ${ordinal}` : `turn ${ordinal}, which began "${start}"`;
  const what = brokeOff
    ? `The owner tried to put the files back to their state before ${which}, but that broke off, so some of them may have changed.`
    : `The owner put the files back to their state before ${which}.`;
  return `${what} Commits were not undone. Check the files before you rely on earlier changes.`;
}

interface OwedNote {
  note: string | null;
  /** The note as it goes in front of the message. */
  lead: string;
}
const NOTHING_OWED: OwedNote = { note: null, lead: "" };

/** The note the provider still has to be told, unless this message cannot carry it: a later one will. */
export function owedNote(
  store: Pick<Store, "getThread">,
  threadId: string,
  { text }: TurnInput,
  textLimit = Infinity,
): OwedNote {
  const note = store.getThread(threadId)?.pendingNote ?? null;
  if (note === null || CLI_COMMAND.test(text)) return NOTHING_OWED;
  const lead = `${note}\n\n`;
  return quotedLength(lead + text) > textLimit ? NOTHING_OWED : { note, lead };
}

export function markNoteTold(unitOfWork: StoreWrites, threadId: string, note: string): void {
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
 * an earlier one undid, so the files are followed through every turn and every restore. The turns
 * have to be given in the order they ran.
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
