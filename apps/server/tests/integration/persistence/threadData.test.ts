import type { TurnItem } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store, StoreWriter } from "@/domain/persistence/store.js";

import { BACKENDS, type StoreBackend } from "@tests/support/backends.js";
import { aRequestWithId, aRun, anAssistantItem, aThread } from "@tests/support/entities.js";

describe.each(BACKENDS)("sqlite store thread data (%s)", (_name, createBackend) => {
  let backend: StoreBackend;
  let store: Store;

  const write = (fn: (tx: StoreWriter) => void): void => {
    store.transaction(fn);
  };

  beforeEach(() => {
    backend = createBackend();
    store = backend.open();
  });
  afterEach(() => backend.dispose());

  describe("thread delete cascade", () => {
    beforeEach(() => {
      write((tx) => {
        for (const threadId of ["doomed", "kept"]) {
          tx.putThread(aThread({ id: threadId }));
          tx.putRun(aRun({ id: `${threadId}-run`, threadId }));
          tx.putItem(threadId, `${threadId}-run`, anAssistantItem(`${threadId}-item`));
          tx.putRequest(aRequestWithId(`${threadId}-req`, { threadId, runId: `${threadId}-run` }));
        }
      });
    });

    it("deletes the runs, items and requests of a deleted thread", () => {
      write((tx) => tx.deleteThread("doomed"));
      expect(store.getThread("doomed")).toBeNull();
      expect(store.getRun("doomed-run")).toBeNull();
      expect(store.listItems(["doomed-run"])).toEqual([]);
      expect(store.listRequests("doomed", {})).toEqual([]);
    });

    it("keeps the data of other threads when one thread is deleted", () => {
      write((tx) => tx.deleteThread("doomed"));
      expect(store.getRun("kept-run")).not.toBeNull();
      expect(store.listItems(["kept-run"])).toHaveLength(1);
      expect(store.listRequests("kept", {})).toHaveLength(1);
    });

    it("keeps a thread's runs and items when the thread is stored again", () => {
      write((tx) => tx.putThread(aThread({ id: "kept", title: "Renamed" })));
      expect(store.getRun("kept-run")).not.toBeNull();
      expect(store.listItems(["kept-run"])).toHaveLength(1);
      expect(store.listRequests("kept", {})).toHaveLength(1);
    });

    it("rejects a run whose thread does not exist", () => {
      expect(() => write((tx) => tx.putRun(aRun({ id: "orphan", threadId: "ghost" })))).toThrow(
        /FOREIGN KEY/,
      );
      expect(store.getRun("orphan")).toBeNull();
    });

    it("rejects an item whose run does not exist", () => {
      expect(() => write((tx) => tx.putItem("kept", "ghost-run", anAssistantItem("item")))).toThrow(
        /FOREIGN KEY/,
      );
    });
  });

  describe("items", () => {
    beforeEach(() => {
      write((tx) => {
        tx.putThread(aThread());
        tx.putRun(aRun({ id: "run-1", ordinal: 1 }));
        tx.putRun(aRun({ id: "run-2", ordinal: 2 }));
      });
    });

    it("keeps the first insertion position when an item is stored again", () => {
      write((tx) => {
        tx.putItem("thread-1", "run-1", anAssistantItem("a", "first draft", true));
        tx.putItem("thread-1", "run-1", anAssistantItem("b"));
      });
      write((tx) => tx.putItem("thread-1", "run-1", anAssistantItem("a", "final text")));

      const items = store.listItems(["run-1"]);
      expect(items.map((entry) => entry.item.id)).toEqual(["a", "b"]);
      expect(items[0]?.item).toMatchObject({ text: "final text", streaming: false });
    });

    it("orders items by run ordinal first, whatever order the run ids are given in", () => {
      write((tx) => {
        tx.putItem("thread-1", "run-2", anAssistantItem("late"));
        tx.putItem("thread-1", "run-1", anAssistantItem("early"));
      });
      const items = store.listItems(["run-2", "run-1"]);
      expect(items.map((entry) => [entry.runId, entry.item.id])).toEqual([
        ["run-1", "early"],
        ["run-2", "late"],
      ]);
    });

    it("keeps the same item id in different runs apart", () => {
      write((tx) => {
        tx.putItem("thread-1", "run-1", anAssistantItem("shared", "one"));
        tx.putItem("thread-1", "run-2", anAssistantItem("shared", "two"));
      });
      const items = store.listItems(["run-1", "run-2"]);
      expect(items.map((entry) => entry.item)).toMatchObject([{ text: "one" }, { text: "two" }]);
    });

    it("lists only the items of the requested runs", () => {
      write((tx) => {
        tx.putItem("thread-1", "run-1", anAssistantItem("a"));
        tx.putItem("thread-1", "run-2", anAssistantItem("b"));
      });
      expect(store.listItems(["run-2"]).map((entry) => entry.item.id)).toEqual(["b"]);
    });

    it("lists the items of one type in a run, whatever the others say", () => {
      const edit = (id: string): TurnItem => ({
        id,
        type: "file_change",
        status: "completed",
        changes: [{ path: `${id}.ts`, kind: "modify" }],
      });
      const quoted = JSON.stringify(edit("quoted"));
      write((tx) => {
        tx.putItem("thread-1", "run-1", edit("first"));
        tx.putItem("thread-1", "run-1", anAssistantItem("said", quoted));
        tx.putItem("thread-1", "run-1", edit("second"));
        tx.putItem("thread-1", "run-2", edit("elsewhere"));
      });
      expect(store.listItemsOfType("run-1", "file_change")).toEqual([
        edit("first"),
        edit("second"),
      ]);
      expect(store.listItemsOfType("run-1", "todo_list")).toEqual([]);
    });
  });

  describe("run paging", () => {
    beforeEach(() => {
      write((tx) => {
        tx.putThread(aThread());
        tx.putThread(aThread({ id: "other" }));
        for (let ordinal = 1; ordinal <= 5; ordinal += 1) {
          tx.putRun(aRun({ id: `run-${ordinal}`, ordinal }));
        }
        tx.putRun(aRun({ id: "other-run", threadId: "other", ordinal: 1 }));
      });
    });

    it("lists the newest runs first", () => {
      expect(store.listRuns("thread-1", { limit: 3 }).map((run) => run.ordinal)).toEqual([5, 4, 3]);
    });

    it("pages backwards from beforeOrdinal", () => {
      const page = store.listRuns("thread-1", { beforeOrdinal: 3, limit: 5 });
      expect(page.map((run) => run.ordinal)).toEqual([2, 1]);
    });

    it("returns every run when the limit exceeds the history", () => {
      expect(store.listRuns("thread-1", { limit: 50 })).toHaveLength(5);
    });

    it("returns nothing for a thread without runs", () => {
      expect(store.listRuns("nope", { limit: 5 })).toEqual([]);
    });

    it("tells the last ordinal of one thread, and 0 for a thread without runs", () => {
      expect(["thread-1", "other", "nope"].map((id) => store.lastRunOrdinal(id))).toEqual([
        5, 1, 0,
      ]);
    });

    it("rejects two runs with the same ordinal in one thread", () => {
      expect(() => write((tx) => tx.putRun(aRun({ id: "dupe", ordinal: 5 })))).toThrow(/UNIQUE/);
    });
  });
});
