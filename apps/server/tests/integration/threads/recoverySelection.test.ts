import { DatabaseSync } from "node:sqlite";

import {
  RunStatusSchema,
  type Run,
  type RunStatus,
  type Thread,
  type ThreadStatus,
} from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Store, StoreWriter } from "@/domain/persistence/store.js";
import { StreamHub } from "@/domain/streams/streamHub.js";
import { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import {
  cancelOpenRequests,
  isActiveThreadStatus,
  listAllRunsAscending,
  recoverThreadsOnStartup,
  settleOpenItems,
  threadStreamKey,
} from "@/domain/threads/threadRecovery.js";

import {
  createStepClock,
  fileBackend,
  memoryBackend,
  type StoreBackend,
} from "@tests/support/backends.js";
import { anAssistantItem, aRequestWithId, aRun, aThread } from "@tests/support/entities.js";

const THREAD_STATUSES: ThreadStatus[] = ["idle", "starting", "running", "waiting", "stopped"];
const REQUEST_STATUSES = ["open", "answered", "cancelled"] as const;
const LIMITS = { maxEvents: 10_000, maxBytes: 100_000_000 };

/** The same rules without the indexed queries: it reads every run of every thread. */
function recoverByReadingEveryRun(store: Store, work: UnitOfWork, clock: () => string): void {
  const active: ReadonlySet<RunStatus> = new Set(["queued", "running", "waiting"]);
  const threads = store.listThreads({ includeArchived: true });
  for (const thread of [...threads].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const ended = listAllRunsAscending(store, thread.id).filter((run) => !active.has(run.status));
    for (const run of ended.sort((a, b) => (a.id < b.id ? -1 : 1))) {
      work.run((tx) => settleOpenItems(tx, thread.id, run.id, "interrupted"));
    }
  }
  for (const thread of threads) {
    const runs = listAllRunsAscending(store, thread.id).filter((run) => active.has(run.status));
    const openRequests = store.listRequests(thread.id, { status: "open" });
    const hadAgents = (thread.agentsAtWork ?? 0) > 0;
    const threadNeedsRecovery =
      isActiveThreadStatus(thread.status) || thread.queuedCount > 0 || hadAgents;
    if (!threadNeedsRecovery && runs.length === 0 && openRequests.length === 0) continue;

    const now = clock();
    const failure = {
      class: "transport_error" as const,
      message: "Interrupted because the server restarted before the turn finished",
      code: "server_restarted",
      retryable: true,
    };
    work.run((tx) => {
      const latest = tx.getThread(thread.id);
      if (latest === null) return;
      const stream = threadStreamKey(latest.id);
      cancelOpenRequests(tx, latest.id, now);
      for (const run of runs) {
        settleOpenItems(tx, latest.id, run.id, "interrupted");
        const settled: Run = {
          ...run,
          status: "interrupted",
          failure: run.failure ?? failure,
          endedAt: run.endedAt ?? now,
        };
        tx.putRun(settled);
        tx.appendEvent(stream, { type: "run.upserted", run: settled } as { type: string });
      }
      const wasActive = isActiveThreadStatus(latest.status);
      const recovered: Thread = {
        ...latest,
        status: wasActive ? "stopped" : latest.status,
        queuedCount: 0,
        ...(hadAgents ? { agentsAtWork: 0 } : {}),
        lastError: wasActive ? failure : latest.lastError,
        updatedAt: now,
      };
      tx.putThread(recovered);
      const event = { type: "thread.upserted", thread: recovered };
      tx.appendEvent(stream, event);
      if (!recovered.archived) tx.appendEvent("shell", event);
    });
  }
}

function seededRandom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

/** Up to eight threads in any state, each with runs, items and requests in any state. */
function seedRandomly(tx: StoreWriter, seed: number): void {
  const below = seededRandom(seed);
  const pick = <T>(values: readonly T[]): T => values[below(values.length)] as T;
  const threads = 1 + below(8);
  for (let t = 0; t < threads; t += 1) {
    const threadId = `thread-${t}`;
    tx.putThread(
      aThread({
        id: threadId,
        status: pick(THREAD_STATUSES),
        archived: below(4) === 0,
        queuedCount: below(3) === 0 ? 1 + below(3) : 0,
        ...(below(3) === 0 ? { agentsAtWork: below(3) } : {}),
        updatedAt: `2026-12-06T10:00:0${below(10)}.000Z`,
      }),
    );
    // Finished runs are likelier than the others, as they are in a real database.
    const runs = below(12);
    for (let ordinal = 1; ordinal <= runs; ordinal += 1) {
      const id = `${threadId}-run-${ordinal}`;
      const status = below(2) === 0 ? "completed" : pick(RunStatusSchema.options);
      tx.putRun(aRun({ id, threadId, ordinal, status, endedAt: null }));
      const items = below(4);
      for (let i = 0; i < items; i += 1) {
        const item = anAssistantItem(`item-${i}`);
        tx.putItem(threadId, id, { ...item, status: pick(["running", "pending", "completed"]) });
      }
      if (below(3) === 0) {
        const status = pick(REQUEST_STATUSES);
        tx.putRequest(aRequestWithId(`${id}-request`, { threadId, runId: id, status }));
      }
    }
  }
}

function everythingIn(store: Store): unknown {
  const threads = store.listThreads({ includeArchived: true }).map((thread) => {
    const runs = listAllRunsAscending(store, thread.id);
    return {
      thread,
      runs,
      items: store.listItems(runs.map((run) => run.id)),
      requests: store.listRequests(thread.id, {}),
      events: store.readEvents(threadStreamKey(thread.id), 0, LIMITS).events,
    };
  });
  return { threads, shell: store.readEvents("shell", 0, LIMITS).events };
}

function unitOfWorkOn(store: Store): UnitOfWork {
  return new UnitOfWork(store, new StreamHub({ store, snapshot: () => null, limits: LIMITS }));
}

describe("which runs startup recovery settles", () => {
  const backends: StoreBackend[] = [];

  function open(backend: StoreBackend): Store {
    backends.push(backend);
    return backend.open();
  }

  afterEach(() => {
    for (const backend of backends.splice(0)) backend.dispose();
  });

  it("settles exactly what reading every run settled, on 200 random databases", () => {
    let settled = 0;
    for (let seed = 1; seed <= 200; seed += 1) {
      const [now, before] = [open(memoryBackend()), open(memoryBackend())];
      for (const store of [now, before]) store.transaction((tx) => seedRandomly(tx, seed));

      recoverThreadsOnStartup(now, unitOfWorkOn(now), createStepClock(100));
      recoverByReadingEveryRun(before, unitOfWorkOn(before), createStepClock(100));

      expect(everythingIn(now), `seed ${seed}`).toEqual(everythingIn(before));
      settled += now.readDbStats().eventCount;
      for (const backend of backends.splice(0)) backend.dispose();
    }
    expect(settled).toBeGreaterThan(1000);
  }, 60_000);

  it("settles the unfinished runs of a long history without reading a finished one", () => {
    const store = open(memoryBackend());
    const unfinished: [string, RunStatus][] = [
      ["thread-3-run-40", "running"],
      ["thread-7-run-39", "waiting"],
      ["thread-7-run-40", "queued"],
      ["thread-9-run-1", "queued"],
    ];
    store.transaction((tx) => {
      for (let t = 0; t < 20; t += 1) {
        const threadId = `thread-${t}`;
        tx.putThread(aThread({ id: threadId }));
        for (let ordinal = 1; ordinal <= 40; ordinal += 1) {
          const id = `${threadId}-run-${ordinal}`;
          const status = new Map(unfinished).get(id);
          // A finished run without a mode cannot be read, so reading any of them would be noted.
          const run = aRun({ id, threadId, ordinal, status: status ?? "completed" });
          tx.putRun(status === undefined ? ({ ...run, mode: undefined } as unknown as Run) : run);
        }
      }
    });
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    recoverThreadsOnStartup(store, unitOfWorkOn(store), createStepClock(100));

    stderr.mockRestore();
    expect(store.unreadableRowCount()).toBe(0);
    expect(unfinished.map(([id]) => store.getRun(id)?.status)).toEqual(
      unfinished.map(() => "interrupted"),
    );
  });

  it("finds unfinished runs and items through indexes an older build can live with", () => {
    const backend = fileBackend();
    const store = open(backend);
    const prepared = vi.spyOn(DatabaseSync.prototype, "prepare");
    store.listUnfinishedRuns();
    store.listRunsWithUnfinishedItems();
    const statements = prepared.mock.calls.map(([sql]) => sql);
    prepared.mockRestore();
    backend.close(store);
    const db = new DatabaseSync(backend.path);
    const indexes = () =>
      db
        .prepare("SELECT name FROM sqlite_master WHERE name LIKE '%_unfinished' ORDER BY name")
        .all()
        .map((row) => row["name"]);
    try {
      expect(indexes()).toEqual(["items_unfinished", "runs_unfinished"]);
      expect(statements).toHaveLength(2);
      const plans = statements.flatMap((sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all());
      expect(plans.map((step) => step["detail"])).toEqual([
        expect.stringMatching(/^SCAN runs USING INDEX runs_unfinished/),
        expect.stringMatching(/^SCAN items USING (COVERING )?INDEX items_unfinished/),
      ]);
      // Builds without the index know version 7 and refuse any higher one.
      expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 7 });

      // A database from such a build has no index yet and may hold a row that is not even JSON.
      db.exec("DROP INDEX runs_unfinished; DROP INDEX items_unfinished");
      db.exec(`INSERT INTO threads VALUES ('t', '', 0, '', '{}')`);
      db.exec(`INSERT INTO runs VALUES ('r', 't', 1, '{not json')`);
      db.exec(`INSERT INTO items VALUES ('r', 'i', 't', 1, '{not json')`);
      const reopened = backend.open();
      expect(reopened.listUnfinishedRuns()).toEqual([]);
      expect(reopened.listRunsWithUnfinishedItems()).toEqual([]);
      expect(indexes()).toEqual(["items_unfinished", "runs_unfinished"]);
    } finally {
      db.close();
    }
  });
});
