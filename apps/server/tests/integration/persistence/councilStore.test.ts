import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  AppError,
  applyCouncilEvent,
  ValidationError,
  type Council,
  type CouncilEvent,
} from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  MIGRATIONS,
  readSchemaVersion,
} from "@/infrastructure/persistence/migrations.js";
import {
  openSqliteCouncilStore,
  type SqliteCouncilStore,
} from "@/infrastructure/persistence/sqliteCouncilStore.js";

import { fileBackend } from "@tests/support/backends.js";

/** The version a database had before the council tables existed. */
const VERSION_BEFORE_COUNCILS = 6;

function aCouncil(overrides: Partial<Council> = {}): Council {
  return {
    id: "council-1",
    projectId: "project-1",
    groupId: null,
    question: "Should the cache survive a restart?",
    context: null,
    format: "council",
    status: "answering",
    round: 1,
    maxVerificationRounds: 2,
    seats: [
      {
        seatId: "seat-voice-a",
        label: "A",
        role: "voice",
        model: { profileId: "profile-a", model: "model-a" },
        lens: null,
        threadId: null,
        status: "pending",
        absentReason: null,
      },
      {
        seatId: "seat-chair",
        label: "Chair",
        role: "chair",
        model: { profileId: "profile-b", model: "model-b", effort: "high" },
        lens: null,
        threadId: null,
        status: "pending",
        absentReason: null,
      },
    ],
    plan: null,
    answers: [],
    critiques: [],
    verifications: [],
    decision: null,
    error: null,
    createdAt: "2026-12-09T10:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

function created(council: Council): CouncilEvent {
  return { type: "council.created", council };
}

function statusEvent(status: Council["status"], at: string): CouncilEvent {
  return { type: "council.status", status, at };
}

/** Appends a creation event for the council, the way the service starts one. */
function begin(store: SqliteCouncilStore, council: Council): void {
  store.appendEvent(council.id, created(council), council);
}

function advance(store: SqliteCouncilStore, state: Council, event: CouncilEvent): Council {
  const next = applyCouncilEvent(state, event);
  if (next === null) throw new Error("the event did not produce a state");
  store.appendEvent(state.id, event, next);
  return next;
}

describe("sqlite council store", () => {
  let directory: string;
  let path: string;
  let store: SqliteCouncilStore;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "chorus-council-"));
    path = join(directory, "state.sqlite");
    store = openSqliteCouncilStore({ path });
  });
  afterEach(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("returns null and no events for a council that was never stored", () => {
    expect(store.getCouncil("missing")).toBeNull();
    expect(store.listEvents("missing")).toEqual([]);
    expect(store.listCouncils()).toEqual([]);
  });

  it("stores the event and the reduced state together", () => {
    const council = aCouncil();
    begin(store, council);
    const advanced = advance(
      store,
      council,
      statusEvent("cross_checking", "2026-12-09T10:05:00.000Z"),
    );

    expect(store.getCouncil("council-1")).toEqual(advanced);
    expect(store.getCouncil("council-1")?.status).toBe("cross_checking");
    expect(store.listEvents("council-1")).toEqual([
      created(council),
      statusEvent("cross_checking", "2026-12-09T10:05:00.000Z"),
    ]);
  });

  it("keeps the event order and the original creation time across appends", () => {
    const council = aCouncil();
    begin(store, council);
    let state = council;
    for (const [index, status] of (["cross_checking", "deciding", "decided"] as const).entries()) {
      state = advance(store, state, statusEvent(status, `2026-12-09T10:0${index + 1}:00.000Z`));
    }

    expect(store.listEvents("council-1").map((event) => event.type)).toEqual([
      "council.created",
      "council.status",
      "council.status",
      "council.status",
    ]);
    const stored = store.getCouncil("council-1");
    expect(stored?.createdAt).toBe("2026-12-09T10:00:00.000Z");
    expect(stored?.updatedAt).toBe("2026-12-09T10:03:00.000Z");
    expect(stored?.status).toBe("decided");
  });

  it("keeps the event streams of different councils apart", () => {
    const first = aCouncil({ id: "council-1" });
    const second = aCouncil({ id: "council-2" });
    begin(store, first);
    begin(store, second);
    advance(store, second, statusEvent("deciding", "2026-12-09T10:06:00.000Z"));

    expect(store.listEvents("council-1")).toHaveLength(1);
    expect(store.listEvents("council-2")).toHaveLength(2);
  });

  it("lists councils newest first", () => {
    begin(store, aCouncil({ id: "oldest", createdAt: "2026-12-09T09:00:00.000Z" }));
    begin(store, aCouncil({ id: "newest", createdAt: "2026-12-09T11:00:00.000Z" }));
    begin(store, aCouncil({ id: "middle", createdAt: "2026-12-09T10:00:00.000Z" }));

    expect(store.listCouncils().map((council) => council.id)).toEqual([
      "newest",
      "middle",
      "oldest",
    ]);
  });

  it("filters the list by project, and by no project with null", () => {
    begin(
      store,
      aCouncil({ id: "a", projectId: "project-1", createdAt: "2026-12-09T09:00:00.000Z" }),
    );
    begin(
      store,
      aCouncil({ id: "b", projectId: "project-2", createdAt: "2026-12-09T10:00:00.000Z" }),
    );
    begin(store, aCouncil({ id: "c", projectId: null, createdAt: "2026-12-09T11:00:00.000Z" }));
    begin(
      store,
      aCouncil({ id: "d", projectId: "project-1", createdAt: "2026-12-09T12:00:00.000Z" }),
    );

    expect(store.listCouncils("project-1").map((council) => council.id)).toEqual(["d", "a"]);
    expect(store.listCouncils(null).map((council) => council.id)).toEqual(["c"]);
    expect(store.listCouncils().map((council) => council.id)).toEqual(["d", "c", "b", "a"]);
    expect(store.listCouncils("unknown")).toEqual([]);
  });

  it("refuses a state that belongs to another council and writes nothing", () => {
    const council = aCouncil({ id: "council-1" });

    expect(() => store.appendEvent("council-2", created(council), council)).toThrow(
      ValidationError,
    );
    expect(store.listEvents("council-2")).toEqual([]);
    expect(store.getCouncil("council-1")).toBeNull();
  });

  it("writes neither the event nor the state when the state write fails", () => {
    const council = aCouncil();
    begin(store, council);

    const raw = new DatabaseSync(path);
    try {
      raw.exec(
        `CREATE TRIGGER block_council_writes BEFORE UPDATE ON councils
         BEGIN SELECT RAISE(ABORT, 'blocked for the test'); END`,
      );
    } finally {
      raw.close();
    }

    const next = applyCouncilEvent(council, statusEvent("deciding", "2026-12-09T10:07:00.000Z"));
    if (next === null) throw new Error("the event did not produce a state");
    expect(() =>
      store.appendEvent("council-1", statusEvent("deciding", "2026-12-09T10:07:00.000Z"), next),
    ).toThrow(/blocked for the test/);

    expect(store.listEvents("council-1")).toEqual([created(council)]);
    expect(store.getCouncil("council-1")).toEqual(council);
  });

  it("refuses to read a stored state that fails the contract's schema", () => {
    begin(store, aCouncil());

    const raw = new DatabaseSync(path);
    try {
      raw.exec(`UPDATE councils SET state_json = '{"id":"council-1"}' WHERE id = 'council-1'`);
    } finally {
      raw.close();
    }

    expect(() => store.getCouncil("council-1")).toThrow(AppError);
    expect(() => store.listCouncils()).toThrow(AppError);
  });

  it("refuses to read a stored event that fails the contract's schema", () => {
    begin(store, aCouncil());

    const raw = new DatabaseSync(path);
    try {
      raw.exec(`UPDATE council_events SET event_json = '{"type":"council.exploded"}'`);
    } finally {
      raw.close();
    }

    expect(() => store.listEvents("council-1")).toThrow(AppError);
  });

  it("keeps councils and events after the store is reopened", () => {
    const council = aCouncil();
    begin(store, council);
    const decided = advance(store, council, statusEvent("decided", "2026-12-09T10:09:00.000Z"));
    store.close();

    store = openSqliteCouncilStore({ path });
    expect(store.getCouncil("council-1")).toEqual(decided);
    expect(store.listEvents("council-1")).toHaveLength(2);
    advance(store, decided, statusEvent("failed", "2026-12-09T10:10:00.000Z"));
    expect(store.listEvents("council-1")).toHaveLength(3);
  });

  it("shares one database file with the main store", () => {
    const backend = fileBackend();
    try {
      const main = backend.open();
      const councils = openSqliteCouncilStore({ path: backend.path });
      begin(councils, aCouncil());
      main.transaction((tx) => tx.appendEvent("shell", { type: "after-council" }));
      expect(councils.getCouncil("council-1")).not.toBeNull();
      expect(main.headSeq("shell")).toBe(1);
      councils.close();
      backend.close(main);
    } finally {
      backend.dispose();
    }
  });

  it("adds the two tables to a database from before councils existed, keeping its rows", () => {
    const backend = fileBackend();
    try {
      const raw = new DatabaseSync(backend.path);
      try {
        applyMigrations(raw, MIGRATIONS.slice(0, VERSION_BEFORE_COUNCILS));
        raw.exec(
          `INSERT INTO events (stream, at, type, payload_json)
           VALUES ('shell', '2026-12-06T12:00:00.000Z', 'project.upserted', '{}')`,
        );
        const tables = raw
          .prepare(`SELECT name FROM sqlite_master WHERE name IN ('councils', 'council_events')`)
          .all();
        expect(tables).toEqual([]);
        expect(readSchemaVersion(raw)).toBe(VERSION_BEFORE_COUNCILS);
      } finally {
        raw.close();
      }

      const upgraded = openSqliteCouncilStore({ path: backend.path });
      begin(upgraded, aCouncil());
      expect(upgraded.getCouncil("council-1")).toEqual(aCouncil());
      upgraded.close();

      const main = backend.open();
      expect(main.headSeq("shell")).toBe(1);
      backend.close(main);

      const check = new DatabaseSync(backend.path);
      try {
        expect(readSchemaVersion(check)).toBe(MIGRATIONS.length);
      } finally {
        check.close();
      }
    } finally {
      backend.dispose();
    }
  });
});

describe("sqlite council store and token usage", () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "chorus-council-usage-"));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("keeps a council's usage across a reopen of the database", () => {
    const path = join(directory, "state.sqlite");
    const first = openSqliteCouncilStore({ path });
    const council = aCouncil();
    begin(first, council);
    const spent = advance(first, council, {
      type: "council.usage.recorded",
      inputTokens: 1200,
      outputTokens: 340,
      at: "2026-12-09T10:05:00.000Z",
    });
    first.close();

    const reopened = openSqliteCouncilStore({ path });
    try {
      expect(reopened.getCouncil(council.id)?.usage).toEqual({
        inputTokens: 1200,
        outputTokens: 340,
      });
      expect(reopened.getCouncil(council.id)).toEqual(spent);
      expect(reopened.listEvents(council.id)).toHaveLength(2);
    } finally {
      reopened.close();
    }
  });
});
