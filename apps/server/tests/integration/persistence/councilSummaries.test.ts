import { DatabaseSync } from "node:sqlite";

import { CouncilSummarySchema, type Council } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CouncilPageRequest, CouncilStore } from "@/domain/council/councilPorts.js";
import { InMemoryCouncilStore } from "@/domain/council/councilService.js";
import {
  openSqliteCouncilStore,
  type SqliteCouncilStore,
} from "@/infrastructure/persistence/sqliteCouncilStore.js";
import { UnreadableRows } from "@/infrastructure/persistence/unreadableRows.js";

import { fileBackend, type StoreBackend } from "@tests/support/backends.js";
import { aCouncil } from "@tests/support/councils.js";
import { recordingLogger } from "@tests/support/loggers.js";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 9, 10, minute)).toISOString();

function begin(store: CouncilStore, overrides: Partial<Council>): void {
  const council = aCouncil(overrides);
  store.appendEvent(council.id, { type: "council.created", council }, council);
}

/** Every page of the list, as the ids it holds. */
function pages(store: CouncilStore, request: CouncilPageRequest): string[][] {
  const found: string[][] = [];
  let cursor: string | undefined;
  do {
    const page = store.listCouncilSummaries({ ...request, ...(cursor && { cursor }) });
    found.push(page.councils.map((council) => council.id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return found;
}

describe("the list of councils", () => {
  let backend: StoreBackend;
  let sqlite: SqliteCouncilStore;
  const { logger, entries } = recordingLogger();

  beforeEach(() => {
    entries.length = 0;
    backend = fileBackend();
    sqlite = openSqliteCouncilStore({
      path: backend.path,
      unreadableRows: new UnreadableRows(logger),
    });
  });
  afterEach(() => {
    sqlite.close();
    backend.dispose();
  });

  describe.each([
    ["sqlite", () => sqlite],
    ["memory", () => new InMemoryCouncilStore()],
  ])("in the %s store", (_name, open) => {
    it("pages from the newest to the oldest, each council once", () => {
      const store = open();
      for (let n = 1; n <= 5; n += 1) begin(store, { id: `c${n}`, createdAt: at(n) });
      expect(pages(store, { limit: 2 })).toEqual([["c5", "c4"], ["c3", "c2"], ["c1"]]);
      expect(pages(store, { limit: 5 })).toEqual([["c5", "c4", "c3", "c2", "c1"]]);
    });

    it("lists one project, or the councils without one", () => {
      const store = open();
      begin(store, { id: "a", projectId: "p1", createdAt: at(1) });
      begin(store, { id: "b", projectId: null, createdAt: at(2) });
      begin(store, { id: "c", projectId: "p1", createdAt: at(3) });
      expect(pages(store, { projectId: "p1", limit: 1 })).toEqual([["c"], ["a"]]);
      expect(pages(store, { projectId: null, limit: 1 })).toEqual([["b"]]);
      expect(pages(store, { projectId: "unknown", limit: 1 })).toEqual([[]]);
    });

    it("cuts a long question and leaves the answers out", () => {
      const store = open();
      begin(store, { question: "🙂".repeat(300) });
      const [summary] = store.listCouncilSummaries({ limit: 1 }).councils;
      expect(summary?.question).toBe(`${"🙂".repeat(199)}…`);
      expect(CouncilSummarySchema.strict().parse(summary)).toEqual(summary);
      expect(summary?.seats).toEqual([
        { role: "voice", model: { profileId: "profile-a", model: "model-a" } },
        { role: "voice", model: { profileId: "profile-b", model: "model-b" } },
      ]);
    });
  });

  it("pages councils that were created at the same moment", () => {
    for (const id of ["a", "b", "c"]) begin(sqlite, { id, createdAt: at(1) });
    expect(pages(sqlite, { limit: 1 })).toEqual([["c"], ["b"], ["a"]]);
  });

  it("goes on past councils it cannot read", () => {
    for (let n = 1; n <= 5; n += 1) begin(sqlite, { id: `c${n}`, createdAt: at(n) });
    const db = new DatabaseSync(backend.path);
    db.exec(`UPDATE councils SET state_json = '{not json' WHERE id = 'c4'`);
    db.exec(
      `UPDATE councils SET state_json = json_set(state_json, '$.format', 'from-2028') WHERE id = 'c3'`,
    );
    db.close();
    expect(pages(sqlite, { limit: 2 })).toEqual([["c5"], ["c2"], ["c1"]]);
    expect(entries.map((entry) => entry.fields?.["rowId"])).toEqual(["c4", "c3"]);
  });
});
