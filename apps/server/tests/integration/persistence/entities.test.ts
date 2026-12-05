import { ValidationError } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { Store, StoreWriter } from "@/domain/persistence/store.js";

import { BACKENDS, type StoreBackend } from "@tests/support/backends.js";
import {
  aProject,
  aRequest,
  aRequestWithId,
  aRun,
  anAssistantItem,
  aTeamMessage,
  aTeamRun,
  aTeamTask,
  aThread,
} from "@tests/support/entities.js";
import { appErrorFrom } from "@tests/support/thrown.js";

describe.each(BACKENDS)("sqlite store entities (%s)", (_name, createBackend) => {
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

  describe("projects", () => {
    it("returns a stored project unchanged", () => {
      const project = aProject({ checkCommand: "pnpm test" });
      write((tx) => tx.putProject(project));
      expect(store.getProject(project.id)).toEqual(project);
    });

    it("returns null for a project that was never stored", () => {
      expect(store.getProject("nope")).toBeNull();
    });

    it("updates a project in place when it is stored again", () => {
      write((tx) => tx.putProject(aProject({ name: "Old" })));
      write((tx) => tx.putProject(aProject({ name: "New" })));
      expect(store.listProjects().map((project) => project.name)).toEqual(["New"]);
    });

    it("lists projects oldest first", () => {
      write((tx) => {
        tx.putProject(aProject({ id: "b", createdAt: "2026-12-06T11:00:00.000Z" }));
        tx.putProject(aProject({ id: "a", createdAt: "2026-12-06T10:00:00.000Z" }));
      });
      expect(store.listProjects().map((project) => project.id)).toEqual(["a", "b"]);
    });

    it("removes a deleted project", () => {
      write((tx) => tx.putProject(aProject()));
      write((tx) => tx.deleteProject("project-1"));
      expect(store.getProject("project-1")).toBeNull();
    });
  });

  describe("threads", () => {
    it("returns a stored thread unchanged", () => {
      const thread = aThread({ title: "Refactor", pinned: true, archived: true });
      write((tx) => tx.putThread(thread));
      expect(store.getThread(thread.id)).toEqual(thread);
    });

    it("returns null for a thread that was never stored", () => {
      expect(store.getThread("nope")).toBeNull();
    });

    it("leaves archived threads out unless asked", () => {
      write((tx) => {
        tx.putThread(aThread({ id: "live" }));
        tx.putThread(aThread({ id: "old", archived: true }));
      });
      expect(store.listThreads({ includeArchived: false }).map((t) => t.id)).toEqual(["live"]);
      expect(
        store
          .listThreads({ includeArchived: true })
          .map((t) => t.id)
          .sort(),
      ).toEqual(["live", "old"]);
    });

    it("lists only archived threads when archivedOnly is set", () => {
      write((tx) => {
        tx.putThread(aThread({ id: "live" }));
        tx.putThread(aThread({ id: "old", archived: true }));
      });
      const archived = store.listThreads({ includeArchived: true, archivedOnly: true });
      expect(archived.map((thread) => thread.id)).toEqual(["old"]);
    });

    it("filters threads by project", () => {
      write((tx) => {
        tx.putThread(aThread({ id: "t1", projectId: "p1" }));
        tx.putThread(aThread({ id: "t2", projectId: "p2" }));
      });
      const found = store.listThreads({ projectId: "p2", includeArchived: false });
      expect(found.map((thread) => thread.id)).toEqual(["t2"]);
    });

    it("lists the most recently updated thread first", () => {
      write((tx) => {
        tx.putThread(aThread({ id: "stale", updatedAt: "2026-12-06T10:00:00.000Z" }));
        tx.putThread(aThread({ id: "fresh", updatedAt: "2026-12-06T11:00:00.000Z" }));
      });
      expect(store.listThreads({ includeArchived: false }).map((t) => t.id)).toEqual([
        "fresh",
        "stale",
      ]);
    });
  });

  describe("runs, items and requests", () => {
    beforeEach(() => write((tx) => tx.putThread(aThread())));

    it("returns a stored run unchanged", () => {
      const run = aRun({
        status: "failed",
        failure: { class: "unknown", message: "x", retryable: false },
      });
      write((tx) => tx.putRun(run));
      expect(store.getRun(run.id)).toEqual(run);
    });

    it("returns null for a run that was never stored", () => {
      expect(store.getRun("nope")).toBeNull();
    });

    it("returns stored items with the run they belong to", () => {
      write((tx) => {
        tx.putRun(aRun());
        tx.putItem("thread-1", "run-1", anAssistantItem("item-1", "hello"));
      });
      expect(store.listItems(["run-1"])).toEqual([
        { runId: "run-1", item: anAssistantItem("item-1", "hello") },
      ]);
    });

    it("returns no items for an empty run list", () => {
      expect(store.listItems([])).toEqual([]);
    });

    it("returns a stored request by thread and request id", () => {
      const request = aRequest();
      write((tx) => {
        tx.putRun(aRun());
        tx.putRequest(request);
      });
      expect(store.getRequest("thread-1", "req-1")).toEqual(request);
      expect(store.getRequest("thread-1", "other")).toBeNull();
    });

    it("filters requests by status and by run ids", () => {
      write((tx) => {
        tx.putRun(aRun({ id: "run-1", ordinal: 1 }));
        tx.putRun(aRun({ id: "run-2", ordinal: 2 }));
        tx.putRequest(aRequestWithId("a", { runId: "run-1", status: "open" }));
        tx.putRequest(aRequestWithId("b", { runId: "run-1", status: "answered" }));
        tx.putRequest(aRequestWithId("c", { runId: "run-2", status: "open" }));
      });
      const ids = (states: { request: { id: string } }[]): string[] =>
        states.map((state) => state.request.id);

      expect(ids(store.listRequests("thread-1", {}))).toEqual(["a", "b", "c"]);
      expect(ids(store.listRequests("thread-1", { status: "open" }))).toEqual(["a", "c"]);
      expect(ids(store.listRequests("thread-1", { runIds: ["run-1"] }))).toEqual(["a", "b"]);
      expect(ids(store.listRequests("thread-1", { status: "open", runIds: ["run-1"] }))).toEqual([
        "a",
      ]);
      expect(store.listRequests("thread-1", { runIds: [] })).toEqual([]);
    });

    it("updates a request in place when its status changes", () => {
      write((tx) => {
        tx.putRun(aRun());
        tx.putRequest(aRequest());
      });
      write((tx) => tx.putRequest(aRequest({ status: "answered" })));
      expect(store.listRequests("thread-1", { status: "open" })).toEqual([]);
      expect(store.getRequest("thread-1", "req-1")?.status).toBe("answered");
    });
  });

  describe("team runs", () => {
    it("returns a stored team run, its tasks and its messages unchanged", () => {
      const run = aTeamRun();
      const task = aTeamTask();
      const message = aTeamMessage();
      write((tx) => {
        tx.putTeamRun(run);
        tx.putTeamTask(task);
        tx.putTeamMessage(message);
      });
      expect(store.getTeamRun(run.id)).toEqual(run);
      expect(store.listTeamTasks(run.id)).toEqual([task]);
      expect(store.listTeamMessages(run.id, { limit: 10 })).toEqual([message]);
    });

    it("returns null for a team run that was never stored", () => {
      expect(store.getTeamRun("nope")).toBeNull();
    });

    it("updates a team task in place and keeps its list position", () => {
      write((tx) => {
        tx.putTeamRun(aTeamRun());
        tx.putTeamTask(aTeamTask({ id: "first" }));
        tx.putTeamTask(aTeamTask({ id: "second" }));
      });
      write((tx) => tx.putTeamTask(aTeamTask({ id: "first", status: "running" })));
      const tasks = store.listTeamTasks("team-1");
      expect(tasks.map((task) => [task.id, task.status])).toEqual([
        ["first", "running"],
        ["second", "pending"],
      ]);
    });

    it("lists team runs newest first and honours the limit", () => {
      write((tx) => {
        for (const [index, id] of ["a", "b", "c"].entries()) {
          tx.putTeamRun(aTeamRun({ id, createdAt: `2026-12-06T1${index}:00:00.000Z` }));
        }
      });
      expect(store.listTeamRuns({}).map((run) => run.id)).toEqual(["c", "b", "a"]);
      expect(store.listTeamRuns({ limit: 2 }).map((run) => run.id)).toEqual(["c", "b"]);
    });

    it("lists only unfinished team runs when activeOnly is set", () => {
      write((tx) => {
        tx.putTeamRun(
          aTeamRun({ id: "running", status: "running", createdAt: "2026-12-06T10:00:00.000Z" }),
        );
        tx.putTeamRun(
          aTeamRun({
            id: "gate",
            status: "awaiting_plan_approval",
            createdAt: "2026-12-06T11:00:00.000Z",
          }),
        );
        tx.putTeamRun(
          aTeamRun({ id: "done", status: "completed", createdAt: "2026-12-06T12:00:00.000Z" }),
        );
        tx.putTeamRun(
          aTeamRun({ id: "failed", status: "failed", createdAt: "2026-12-06T13:00:00.000Z" }),
        );
        tx.putTeamRun(
          aTeamRun({ id: "stopped", status: "cancelled", createdAt: "2026-12-06T14:00:00.000Z" }),
        );
      });
      expect(store.listTeamRuns({ activeOnly: true }).map((run) => run.id)).toEqual([
        "gate",
        "running",
      ]);
    });

    it("filters team runs by project", () => {
      write((tx) => {
        tx.putTeamRun(aTeamRun({ id: "a", projectId: "p1" }));
        tx.putTeamRun(aTeamRun({ id: "b", projectId: "p2" }));
      });
      expect(store.listTeamRuns({ projectId: "p2" }).map((run) => run.id)).toEqual(["b"]);
    });

    it("returns the last messages oldest first", () => {
      write((tx) => {
        tx.putTeamRun(aTeamRun());
        for (let n = 1; n <= 5; n += 1) {
          tx.putTeamMessage(aTeamMessage({ id: `m${n}`, at: `2026-12-06T10:00:0${n}.000Z` }));
        }
      });
      expect(store.listTeamMessages("team-1", { limit: 3 }).map((m) => m.id)).toEqual([
        "m3",
        "m4",
        "m5",
      ]);
    });
  });

  describe("key-value", () => {
    const NumberBox = z.object({ n: z.number() });

    it("returns a stored value parsed with the given schema", () => {
      write((tx) => tx.setValue("box", { n: 4 }));
      expect(store.getValue("box", NumberBox)).toEqual({ n: 4 });
    });

    it("returns null for a key that was never set", () => {
      expect(store.getValue("missing", NumberBox)).toBeNull();
    });

    it("replaces the value when a key is set again", () => {
      write((tx) => tx.setValue("box", { n: 1 }));
      write((tx) => tx.setValue("box", { n: 2 }));
      expect(store.getValue("box", NumberBox)).toEqual({ n: 2 });
    });

    it("throws an internal error naming the key when the value does not match the schema", () => {
      write((tx) => tx.setValue("box", { n: "four" }));
      const error = appErrorFrom(() => store.getValue("box", NumberBox));
      expect(error.code).toBe("internal");
      expect(error.message).toContain("kv");
      expect(error.message).toContain("box");
    });

    it("rejects a value that cannot be serialized", () => {
      expect(() => write((tx) => tx.setValue("box", undefined))).toThrow(ValidationError);
      expect(store.getValue("box", z.unknown())).toBeNull();
    });
  });
});
