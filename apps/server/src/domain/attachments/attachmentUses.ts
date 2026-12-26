import type { Attachment, Thread } from "@chorus/core";
import { z } from "zod";

import type { Store, StoreReader } from "@/domain/persistence/store.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import type { AttachmentFilesPort } from "./attachmentPort.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A younger upload may belong to a message that is still being written. */
const UNSENT_UPLOAD_MS = DAY_MS;

/**
 * What a thread uses beyond its own messages: files sent into a turn that was already running, and
 * for a fork the files of the threads it continues, once those are deleted.
 */
const HELD_KEY = "attachments.heldByThread";
const HeldSchema = z.record(z.string(), z.array(z.string()));

export interface AttachmentUsesPort {
  /** Runs `send`; until it is done its attachments count as used. */
  during<T>(attachments: readonly Attachment[], send: () => Promise<T>): Promise<T>;
  /** The same for a message to an existing thread, which may join a turn already running. */
  sendTo<T extends { runId: string }>(
    threadId: string,
    attachments: readonly Attachment[],
    send: () => Promise<T>,
  ): Promise<T>;
  /** Call before threads are deleted; call the result afterwards to delete what only they used. */
  beforeDelete(threadIds: readonly string[]): () => void;
  /** Counts, or deletes, the uploads older than a day that nothing uses. */
  reclaim(now: number, dryRun: boolean): { files: number; bytes: number };
}

export interface AttachmentUsesDeps {
  store: Store;
  files: AttachmentFilesPort;
  logger?: Logger;
}

/** Knows which uploaded files are still used, and deletes only the others. */
export class AttachmentUses implements AttachmentUsesPort {
  private readonly store: Store;
  private readonly files: AttachmentFilesPort;
  private readonly logger: Logger;
  private readonly sending = new Map<string, number>();

  constructor(deps: AttachmentUsesDeps) {
    this.store = deps.store;
    this.files = deps.files;
    this.logger = deps.logger ?? getLogger("attachments");
  }

  async during<T>(attachments: readonly Attachment[], send: () => Promise<T>): Promise<T> {
    for (const { id } of attachments) this.sending.set(id, (this.sending.get(id) ?? 0) + 1);
    try {
      return await send();
    } finally {
      for (const { id } of attachments) {
        const left = (this.sending.get(id) ?? 1) - 1;
        if (left === 0) this.sending.delete(id);
        else this.sending.set(id, left);
      }
    }
  }

  sendTo<T extends { runId: string }>(
    threadId: string,
    attachments: readonly Attachment[],
    send: () => Promise<T>,
  ): Promise<T> {
    return this.during(attachments, async () => {
      const result = await send();
      // A turn already running takes the message without storing it as a run of its own.
      const stored = this.store.getRun(result.runId)?.input.attachments ?? [];
      const unrecorded = attachments.filter(({ id }) => !stored.some((other) => other.id === id));
      this.hold(
        [threadId],
        unrecorded.map(({ id }) => id),
      );
      return result;
    });
  }

  beforeDelete(threadIds: readonly string[]): () => void {
    const used = threadIds.map((threadId) => ({ threadId, ids: this.usedInHistory(threadId) }));
    const passOn = (): void => {
      for (const { threadId, ids } of used) this.hold(this.forksOf(threadId), [...ids]);
    };
    passOn();
    return () => {
      // Again, for a fork made while the thread was closing.
      passOn();
      this.dropDeletedHolders();
      const candidates = new Set(used.flatMap(({ ids }) => [...ids]));
      for (const id of this.unusedOf(candidates)) this.tryRemove(id);
    };
  }

  reclaim(now: number, dryRun: boolean): { files: number; bytes: number } {
    if (!dryRun) this.dropDeletedHolders();
    const old = this.files.list().filter((file) => now - file.uploadedAtMs > UNSENT_UPLOAD_MS);
    const unused = this.unusedOf(new Set(old.map(({ id }) => id)));
    const removed = old.filter(({ id }) => {
      return unused.has(id) && (dryRun || this.tryRemove(id));
    });
    return {
      files: removed.length,
      bytes: removed.reduce((total, file) => total + file.bytes, 0),
    };
  }

  private unusedOf(ids: ReadonlySet<string>): Set<string> {
    const mentioned = this.store.findMentionedIds(ids);
    return new Set([...ids].filter((id) => !mentioned.has(id) && !this.sending.has(id)));
  }

  private tryRemove(id: string): boolean {
    try {
      this.files.remove(id);
      return true;
    } catch (error) {
      this.logger.warn("an unused attachment could not be deleted", { id, error });
      return false;
    }
  }

  /** The files of the thread's own messages and of every thread it was forked from. */
  private usedInHistory(threadId: string): Set<string> {
    const held = readHeld(this.store);
    const ids = new Set<string>();
    const seen = new Set<string>();
    let current: Thread | null = this.store.getThread(threadId);
    while (current !== null && !seen.has(current.id)) {
      seen.add(current.id);
      for (const id of held[current.id] ?? []) ids.add(id);
      for (const run of this.store.listRuns(current.id, { limit: Number.MAX_SAFE_INTEGER })) {
        for (const { id } of run.input.attachments) ids.add(id);
      }
      current =
        current.parent?.kind === "fork" ? this.store.getThread(current.parent.threadId) : null;
    }
    return ids;
  }

  private forksOf(threadId: string): string[] {
    return this.store
      .listThreads({ includeArchived: true })
      .filter(({ parent }) => parent?.kind === "fork" && parent.threadId === threadId)
      .map(({ id }) => id);
  }

  private hold(threadIds: readonly string[], ids: readonly string[]): void {
    if (threadIds.length === 0 || ids.length === 0) return;
    this.store.transaction((tx) => {
      const held = readHeld(tx);
      for (const threadId of threadIds) {
        held[threadId] = [...new Set([...(held[threadId] ?? []), ...ids])];
      }
      tx.setValue(HELD_KEY, held);
    });
  }

  private dropDeletedHolders(): void {
    this.store.transaction((tx) => {
      const held = readHeld(tx);
      const kept = Object.entries(held).filter(([threadId]) => tx.getThread(threadId) !== null);
      if (kept.length < Object.keys(held).length) {
        tx.setValue(HELD_KEY, Object.fromEntries(kept));
      }
    });
  }
}

function readHeld(store: Pick<StoreReader, "getValue">): Record<string, string[]> {
  return store.getValue(HELD_KEY, HeldSchema) ?? {};
}
