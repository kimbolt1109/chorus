import { existsSync, readdirSync, utimesSync } from "node:fs";
import { dirname } from "node:path";

import type { Attachment } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { AttachmentUses } from "@/domain/attachments/attachmentUses.js";
import type { Store } from "@/domain/persistence/store.js";
import { FileAttachmentStore } from "@/infrastructure/attachments/fileAttachmentStore.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import {
  aProject,
  aRun,
  aScheduledTask,
  aTeamMessage,
  aTeamRun,
  aTeamTask,
  aThread,
  aWorkflow,
} from "@tests/support/entities.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

const HOUR_MS = 60 * 60 * 1000;
const T0 = Date.parse("2026-12-06T10:00:00.000Z");

/** Mulberry32: the same numbers for the same seed, so a failing sequence can be run again. */
function randomFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296) * below);
  };
}

/** Threads, prompts and uploads over a real database and folder, with the uses kept beside them. */
class World {
  now = T0;
  readonly store: Store;
  readonly files: FileAttachmentStore;
  readonly uses: AttachmentUses;
  readonly uploads: Attachment[] = [];
  /** What each live thread was given, or continues from the thread it was forked from. */
  readonly threads = new Map<string, Set<string>>();
  readonly named = new Set<string>();
  readonly sending = new Map<Promise<unknown>, { ids: string[]; finish: () => void }>();
  private nextId = 0;

  constructor() {
    this.store = openSqliteStore({
      path: ":memory:",
      clock: () => new Date(this.now).toISOString(),
    });
    this.files = new FileAttachmentStore({ dataDir: createTempDir("chorus uploads ") });
    this.uses = new AttachmentUses({ store: this.store, files: this.files });
    this.store.transaction((tx) => tx.putProject(aProject()));
  }

  id(kind: string): string {
    return `${kind}-${(this.nextId += 1)}`;
  }

  async upload(): Promise<Attachment> {
    const saved = await this.files.save({
      name: "notes.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode(`file ${this.uploads.length}`),
    });
    const at = new Date(this.now);
    utimesSync(saved.path, at, at);
    utimesSync(`${saved.path}.meta.json`, at, at);
    this.uploads.push(saved);
    return saved;
  }

  addThread(parentId: string | null = null): string {
    const id = this.id("thread");
    const parent = parentId === null ? null : { threadId: parentId, kind: "fork" as const };
    this.store.transaction((tx) => tx.putThread(aThread({ id, parent })));
    this.threads.set(id, new Set(parentId === null ? [] : this.threads.get(parentId)));
    return id;
  }

  addRun(threadId: string, attachments: Attachment[], status: "queued" | "completed"): string {
    const id = this.id("run");
    const ordinal = (this.store.listRuns(threadId, { limit: 1 })[0]?.ordinal ?? 0) + 1;
    const input = { text: "look at this", attachments };
    this.store.transaction((tx) => tx.putRun(aRun({ id, threadId, ordinal, status, input })));
    return id;
  }

  /** A message that is still on its way until `finish` is called. */
  startSending(threadId: string, attachments: Attachment[], steer: boolean): void {
    const ids = attachments.map(({ id }) => id);
    let finish = (): void => undefined;
    const arrived = new Promise<void>((resolve) => (finish = resolve));
    const sent: Promise<unknown> = this.uses
      .sendTo(threadId, attachments, async () => {
        await arrived;
        if (this.store.getThread(threadId) === null) throw new Error("the thread is gone");
        if (!steer) return { runId: this.addRun(threadId, attachments, "queued") };
        const running = this.store.listRuns(threadId, { limit: 1 })[0]?.id;
        return { runId: running ?? this.addRun(threadId, [], "completed") };
      })
      .then(
        () => ids.forEach((id) => this.threads.get(threadId)?.add(id)),
        () => undefined,
      )
      .then(() => this.sending.delete(sent));
    this.sending.set(sent, { ids, finish });
  }

  async finishSending(): Promise<void> {
    const [first] = this.sending;
    if (first === undefined) return;
    first[1].finish();
    await first[0];
  }

  deleteThreads(threadIds: string[]): void {
    const deleteFiles = this.uses.beforeDelete(threadIds);
    this.store.transaction((tx) => threadIds.forEach((id) => tx.deleteThread(id)));
    threadIds.forEach((id) => this.threads.delete(id));
    deleteFiles();
  }

  /** Puts the path of a file in the words of something that is not a chat message. */
  nameInPrompt(kind: number, path: string): void {
    const text = `Read this first:\n${path}`;
    this.store.transaction((tx) => {
      tx.putTeamRun(aTeamRun({ id: "team-1" }));
      if (kind === 0) tx.putScheduledTask(aScheduledTask({ id: this.id("task"), prompt: text }));
      if (kind === 1) tx.putTeamRun(aTeamRun({ id: this.id("team"), goal: text }));
      if (kind === 2)
        tx.putTeamTask(
          aTeamTask({ id: this.id("task"), planned: { ...aTeamTask().planned, brief: text } }),
        );
      if (kind === 3) tx.putTeamMessage(aTeamMessage({ id: this.id("message"), text }));
      if (kind === 4) tx.putWorkflow(aWorkflow({ id: this.id("flow"), description: text }));
    });
    if (kind === 5) {
      this.store.saveTimer({
        id: this.id("timer"),
        message: text,
        targets: ["thread:thread-1"],
        trigger: { type: "in", delayMs: HOUR_MS },
        state: "scheduled",
        fireAt: null,
        createdAt: new Date(this.now).toISOString(),
        deliveredAt: null,
        deliveries: [],
        error: null,
      });
    }
  }

  usedIds(): Set<string> {
    return new Set([
      ...[...this.threads.values()].flatMap((ids) => [...ids]),
      ...[...this.sending.values()].flatMap(({ ids }) => ids),
      ...this.named,
    ]);
  }

  missing(): string[] {
    const used = this.usedIds();
    return this.uploads
      .filter(({ id, path }) => used.has(id) && !existsSync(path))
      .map(({ id }) => id);
  }

  close(): void {
    this.store.close();
  }
}

describe("which uploaded files are still used", () => {
  let world: World;
  afterEach(() => {
    world.close();
    removeTempDirs();
  });

  it("never deletes an attachment in use, whatever is sent, forked, deleted or reclaimed", async () => {
    let deletedInUseChecks = 0;
    for (let seed = 1; seed <= 30; seed += 1) {
      world = new World();
      const below = randomFrom(seed);
      const pick = <T>(items: readonly T[]): T | undefined => items[below(items.length || 1)];
      const steps: string[] = [];
      for (let step = 0; step < 40; step += 1) {
        const thread = pick([...world.threads.keys()]) ?? world.addThread();
        const chosen = [pick(world.uploads), pick(world.uploads)].filter(
          (upload) => upload !== undefined && existsSync(upload.path),
        ) as Attachment[];
        const attachments = [...new Set(chosen)];
        const choice = below(12);
        steps.push(`${choice}:${thread}:${attachments.map(({ id }) => id.slice(0, 4)).join()}`);
        if (choice <= 1) await world.upload();
        else if (choice === 2) world.addThread();
        else if (choice === 3) world.addThread(thread);
        else if (choice === 4) {
          world.addRun(thread, attachments, below(2) === 0 ? "queued" : "completed");
          attachments.forEach(({ id }) => world.threads.get(thread)?.add(id));
        } else if (choice === 5) world.startSending(thread, attachments, below(2) === 0);
        else if (choice === 6) await world.finishSending();
        else if (choice <= 8) {
          const others = [...world.threads.keys()].filter((id) => id !== thread && below(6) === 0);
          world.deleteThreads([thread, ...others]);
        } else if (choice === 9) world.now += below(40) * HOUR_MS;
        else if (choice === 10) world.uses.reclaim(world.now, below(3) === 0);
        else if (attachments[0] !== undefined && below(3) === 0) {
          world.nameInPrompt(below(6), attachments[0].path);
          world.named.add(attachments[0].id);
        }
        expect(world.missing(), `seed ${seed}, steps ${steps.join(" ")}`).toEqual([]);
        deletedInUseChecks += world.usedIds().size;
      }
      while (world.sending.size > 0) await world.finishSending();

      // And nothing is kept for good: with the chats gone, only named files are left.
      world.deleteThreads([...world.threads.keys()]);
      world.now += 25 * HOUR_MS;
      world.uses.reclaim(world.now, false);
      const left = world.files.list().map(({ id }) => id);
      expect(left.sort(), `seed ${seed}`).toEqual([...world.named].sort());
      world.close();
      world = new World();
    }
    expect(deletedInUseChecks).toBeGreaterThan(1_000);
  }, 120_000);

  it("keeps a fork's files until the fork is deleted too", async () => {
    world = new World();
    const parent = world.addThread();
    const file = await world.upload();
    world.addRun(parent, [file], "completed");
    const fork = world.addThread(parent);
    const forkOfFork = world.addThread(fork);

    world.deleteThreads([fork]);
    world.deleteThreads([parent]);
    expect(existsSync(file.path)).toBe(true);
    expect(world.uses.reclaim(world.now + 48 * HOUR_MS, false)).toEqual({ files: 0, bytes: 0 });

    world.deleteThreads([forkOfFork]);
    expect(readdirSync(dirname(file.path))).toEqual([]);
  });

  it("keeps a file that a running turn took, which no stored message names", async () => {
    world = new World();
    const thread = world.addThread();
    world.addRun(thread, [], "completed");
    const file = await world.upload();
    world.startSending(thread, [file], true);
    await world.finishSending();
    world.now += 48 * HOUR_MS;

    world.uses.reclaim(world.now, false);
    expect(existsSync(file.path)).toBe(true);
    world.deleteThreads([thread]);
    expect(existsSync(file.path)).toBe(false);
  });

  it("counts before it deletes, and leaves an upload of the last day alone", async () => {
    world = new World();
    const old = await world.upload();
    world.now += 23 * HOUR_MS;
    const young = await world.upload();
    const bytes = world.files.list().find(({ id }) => id === old.id)?.bytes;
    world.now += 2 * HOUR_MS;

    expect(world.uses.reclaim(world.now, true)).toEqual({ files: 1, bytes });
    expect(existsSync(old.path)).toBe(true);
    expect(world.uses.reclaim(world.now, false)).toEqual({ files: 1, bytes });
    expect(world.files.list().map(({ id }) => id)).toEqual([young.id]);
  });
});
