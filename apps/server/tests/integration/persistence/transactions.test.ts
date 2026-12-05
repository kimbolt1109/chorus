import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store } from "@/domain/persistence/store.js";

import { BACKENDS, type StoreBackend } from "@tests/support/backends.js";
import { aProject, aThread } from "@tests/support/entities.js";
import { appErrorFrom } from "@tests/support/thrown.js";

describe.each(BACKENDS)("sqlite store transactions (%s)", (_name, createBackend) => {
  let backend: StoreBackend;
  let store: Store;

  beforeEach(() => {
    backend = createBackend();
    store = backend.open();
  });
  afterEach(() => backend.dispose());

  it("returns the callback result and commits its writes", () => {
    const count = store.transaction((tx) => {
      tx.putProject(aProject());
      return tx.listProjects().length;
    });
    expect(count).toBe(1);
    expect(store.getProject("project-1")).not.toBeNull();
  });

  it("leaves no rows and no events when the callback throws", () => {
    expect(() =>
      store.transaction((tx) => {
        tx.putProject(aProject());
        tx.putThread(aThread());
        tx.appendEvent("shell", { type: "project.upserted" });
        throw new Error("boom");
      }),
    ).toThrow("boom");

    expect(store.listProjects()).toEqual([]);
    expect(store.listThreads({ includeArchived: true })).toEqual([]);
    expect(store.headSeq("shell")).toBe(0);
    expect(store.readEvents("shell", 0, { maxEvents: 10, maxBytes: 1_000_000 }).events).toEqual([]);
  });

  it("hands out the same seq again after a rollback, leaving no gap", () => {
    expect(() =>
      store.transaction((tx) => {
        tx.appendEvent("shell", { type: "lost" });
        throw new Error("boom");
      }),
    ).toThrow("boom");
    const event = store.transaction((tx) => tx.appendEvent("shell", { type: "kept" }));
    expect(event.seq).toBe(1);
  });

  it("stays usable after a rollback", () => {
    expect(() =>
      store.transaction(() => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    store.transaction((tx) => tx.putProject(aProject()));
    expect(store.listProjects()).toHaveLength(1);
  });

  it("rejects a callback that returns a promise and rolls its writes back", () => {
    const error = appErrorFrom(() =>
      store.transaction(async (tx) => {
        tx.putProject(aProject());
      }),
    );
    expect(error.code).toBe("internal");
    expect(error.message).toContain("synchronous");
    expect(store.listProjects()).toEqual([]);
  });

  it("rejects a nested transaction and rolls the outer one back", () => {
    const error = appErrorFrom(() =>
      store.transaction((tx) => {
        tx.putProject(aProject());
        store.transaction(() => 1);
      }),
    );
    expect(error.message).toContain("nested");
    expect(store.listProjects()).toEqual([]);
  });
});
