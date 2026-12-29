import { DEFAULT_PREFERENCES, type ThreadItem } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store, StoreWriter } from "@/domain/persistence/store.js";
import { readSnapshot, type StreamSnapshot } from "@/domain/streams/snapshots.js";

import { createStepClock } from "@tests/support/backends.js";
import {
  aProject,
  aProviderEntry,
  aRequestWithId,
  aRun,
  anAssistantItem,
  aTeamMessage,
  aTeamRun,
  aTeamTask,
  aThread,
} from "@tests/support/entities.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";

const OPTIONS = { threadRuns: 3, teamMessages: 2, providers: () => [aProviderEntry()] };

describe("readSnapshot", () => {
  let store: Store;

  const write = (fn: (tx: StoreWriter) => void): void => {
    store.transaction(fn);
  };
  const snapshotOf = (stream: Parameters<typeof readSnapshot>[1]): StreamSnapshot => {
    const snapshot = readSnapshot(store, stream, OPTIONS);
    if (snapshot === null) throw new Error(`no snapshot for ${stream}`);
    return snapshot;
  };

  beforeEach(() => {
    store = openSqliteStore({ path: ":memory:", clock: createStepClock() });
  });
  afterEach(() => store.close());

  describe("shell", () => {
    it("holds every project, the non-archived threads and the providers", () => {
      write((tx) => {
        tx.putProject(aProject({ id: "p1" }));
        tx.putProject(aProject({ id: "p2" }));
        tx.putThread(aThread({ id: "live" }));
        tx.putThread(aThread({ id: "old", archived: true }));
      });
      const { data } = snapshotOf("shell");
      expect(data).toMatchObject({
        projects: [{ id: "p1" }, { id: "p2" }],
        threads: [{ id: "live" }],
        providers: [aProviderEntry()],
      });
    });

    it("holds only the newest 50 team runs, newest first", () => {
      write((tx) => {
        for (let n = 0; n < 53; n += 1) {
          const createdAt = new Date(Date.UTC(2026, 11, 6, 0, n)).toISOString();
          tx.putTeamRun(aTeamRun({ id: `run-${String(n).padStart(2, "0")}`, createdAt }));
        }
      });
      const data = snapshotOf("shell").data;
      if (!("teamRuns" in data)) throw new Error("expected a shell snapshot");
      expect(data.teamRuns).toHaveLength(50);
      expect(data.teamRuns[0]?.id).toBe("run-52");
      expect(data.teamRuns[49]?.id).toBe("run-03");
    });

    it("carries the head seq of the shell stream", () => {
      write((tx) => {
        tx.appendEvent("thread:x", { type: "a" });
        tx.appendEvent("shell", { type: "b" });
      });
      expect(snapshotOf("shell").seq).toBe(2);
    });

    it("works on an empty store", () => {
      expect(readSnapshot(store, "shell", { ...OPTIONS, providers: () => [] })).toEqual({
        seq: 0,
        data: { projects: [], threads: [], teamRuns: [], providers: [] },
      });
    });
  });

  describe("preferences", () => {
    it("holds the saved settings, and the defaults before any were saved", () => {
      expect(snapshotOf("preferences").data).toEqual(DEFAULT_PREFERENCES);
      write((tx) => tx.setValue("preferences", { ...DEFAULT_PREFERENCES, theme: "dark" }));
      expect(snapshotOf("preferences").data).toMatchObject({ theme: "dark" });
    });
  });

  describe("thread", () => {
    function writeRuns(count: number): void {
      write((tx) => {
        tx.putThread(aThread());
        for (let ordinal = 1; ordinal <= count; ordinal += 1) {
          tx.putRun(aRun({ id: `run-${ordinal}`, ordinal }));
          tx.putItem("thread-1", `run-${ordinal}`, anAssistantItem(`item-${ordinal}`));
        }
      });
    }

    it("returns null when the thread does not exist", () => {
      expect(readSnapshot(store, "thread:ghost", OPTIONS)).toBeNull();
    });

    it("ends with a notice that is not stored, when there is one", () => {
      writeRuns(1);
      const item = { id: "n", type: "notice", status: "completed", level: "warning", text: "Full" };
      const unsavedNotice = () => ({ runId: "run-1", item }) as ThreadItem;
      const data = readSnapshot(store, "thread:thread-1", { ...OPTIONS, unsavedNotice })?.data;
      expect(data).toMatchObject({
        items: [{ item: { id: "item-1" } }, { runId: "run-1", item }],
      });
      expect(store.listItems(["run-1"])).toHaveLength(1);
    });

    it("shows that notice instead of a stored one with the same id", () => {
      writeRuns(1);
      const notice = (level: "info" | "warning") =>
        ({ id: "n", type: "notice", status: "completed", level, text: level }) as const;
      write((tx) => tx.putItem("thread-1", "run-1", notice("info")));
      const unsavedNotice = (): ThreadItem => ({ runId: "run-1", item: notice("warning") });
      const data = readSnapshot(store, "thread:thread-1", { ...OPTIONS, unsavedNotice })?.data;
      expect(data).toHaveProperty("items", [
        expect.objectContaining({ item: expect.objectContaining({ id: "item-1" }) }),
        { runId: "run-1", item: notice("warning") },
      ]);
    });

    it("holds the newest runs in ascending order with their items", () => {
      writeRuns(5);
      const { data } = snapshotOf("thread:thread-1");
      expect(data).toMatchObject({
        thread: { id: "thread-1" },
        runs: [{ id: "run-3" }, { id: "run-4" }, { id: "run-5" }],
        hasOlder: true,
      });
      if (!("items" in data)) throw new Error("expected a thread snapshot");
      expect(data.items.map((entry) => entry.runId)).toEqual(["run-3", "run-4", "run-5"]);
    });

    it("reports no older runs when the whole history fits the window", () => {
      writeRuns(3);
      const { data } = snapshotOf("thread:thread-1");
      expect(data).toMatchObject({ hasOlder: false });
      if (!("runs" in data)) throw new Error("expected a thread snapshot");
      expect(data.runs).toHaveLength(3);
    });

    it("holds the requests of the window plus every open request from older runs", () => {
      writeRuns(5);
      write((tx) => {
        tx.putRequest(aRequestWithId("old-open", { runId: "run-1", status: "open" }));
        tx.putRequest(aRequestWithId("old-done", { runId: "run-1", status: "answered" }));
        tx.putRequest(aRequestWithId("new-open", { runId: "run-5", status: "open" }));
        tx.putRequest(aRequestWithId("new-done", { runId: "run-4", status: "answered" }));
      });
      const { data } = snapshotOf("thread:thread-1");
      if (!("requests" in data)) throw new Error("expected a thread snapshot");
      const ids = data.requests.map((state) => state.request.id).sort();
      expect(ids).toEqual(["new-done", "new-open", "old-open"]);
    });

    it("lists a request once when it is both in the window and open", () => {
      writeRuns(1);
      write((tx) => tx.putRequest(aRequestWithId("both", { runId: "run-1", status: "open" })));
      const { data } = snapshotOf("thread:thread-1");
      if (!("requests" in data)) throw new Error("expected a thread snapshot");
      expect(data.requests).toHaveLength(1);
    });

    it("carries the head seq of the thread stream", () => {
      writeRuns(1);
      write((tx) => {
        tx.appendEvent("thread:thread-1", { type: "a" });
        tx.appendEvent("shell", { type: "b" });
      });
      expect(snapshotOf("thread:thread-1").seq).toBe(1);
    });

    it("holds an empty window for a thread without runs", () => {
      write((tx) => tx.putThread(aThread()));
      expect(snapshotOf("thread:thread-1").data).toMatchObject({
        runs: [],
        items: [],
        requests: [],
        hasOlder: false,
      });
    });
  });

  describe("team", () => {
    it("returns null when the team run does not exist", () => {
      expect(readSnapshot(store, "team:ghost", OPTIONS)).toBeNull();
    });

    it("holds the run, its tasks and only the latest messages", () => {
      write((tx) => {
        tx.putTeamRun(aTeamRun());
        tx.putTeamTask(aTeamTask({ id: "t1" }));
        tx.putTeamTask(aTeamTask({ id: "t2" }));
        for (let n = 1; n <= 4; n += 1) {
          tx.putTeamMessage(aTeamMessage({ id: `m${n}`, at: `2026-12-06T10:00:0${n}.000Z` }));
        }
        tx.appendEvent("team:team-1", { type: "message.added" });
      });
      const { seq, data } = snapshotOf("team:team-1");
      expect(seq).toBe(1);
      expect(data).toMatchObject({
        run: { id: "team-1" },
        tasks: [{ id: "t1" }, { id: "t2" }],
        messages: [{ id: "m3" }, { id: "m4" }],
      });
    });
  });
});
