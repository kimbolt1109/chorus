import { DatabaseSync } from "node:sqlite";

import { AppError, TimerSchema, type Timer } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { StoredBackend, StoredBackendSelection } from "@/domain/backends/storedBackend.js";
import type { ExternalUsageRow } from "@/domain/usage/externalUsage.js";
import {
  applyMigrations,
  MIGRATIONS,
  readSchemaVersion,
} from "@/infrastructure/persistence/migrations.js";
import type { Store } from "@/domain/persistence/store.js";

import { BACKENDS, fileBackend, type StoreBackend } from "@tests/support/backends.js";

/** The version a database had before the tables of this file existed. */
const VERSION_BEFORE_V2_TABLES = 5;

function aBackend(overrides: Partial<StoredBackend> = {}): StoredBackend {
  return {
    id: "backend-1",
    cli: "codex",
    name: "Example gateway",
    baseUrl: "https://gateway.example.test/v1",
    modelName: "example-model",
    maxContextLength: 200_000,
    options: { codexWireApi: "responses" },
    tokenCipher: "cipher-text-1",
    createdAt: "2026-12-09T10:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

function aSelection(overrides: Partial<StoredBackendSelection> = {}): StoredBackendSelection {
  return {
    cli: "codex",
    mode: "custom",
    backendId: "backend-1",
    officialSnapshot: '{"model":"official-model"}',
    updatedAt: "2026-12-09T11:00:00.000Z",
    ...overrides,
  };
}

function aTimer(overrides: Partial<Timer> = {}): Timer {
  return {
    id: "timer-1",
    message: "Continue with the next step",
    targets: ["thread:thread-1"],
    trigger: { type: "limit_reset", profileId: "profile-1" },
    state: "scheduled",
    fireAt: null,
    createdAt: "2026-12-09T10:00:00.000Z",
    deliveredAt: null,
    deliveries: [],
    error: null,
    ...overrides,
  };
}

function anExternalRow(): ExternalUsageRow {
  return {
    source: "claude_code",
    sessionId: "session-1",
    messageKey: "msg-1:req-1",
    at: "2026-12-06T12:00:00.000Z",
    model: "claude-sonnet-5-5",
    projectPath: "C:/work/example",
    inputTokens: 100,
    outputTokens: 5,
    cacheReadTokens: 40,
    cacheWriteTokens: 10,
    reasoningTokens: 0,
    reportedCostUsd: null,
    startedByChorus: false,
  };
}

describe.each(BACKENDS)("v2 tables (%s)", (_name, createBackend) => {
  let backend: StoreBackend;
  let store: Store;

  beforeEach(() => {
    backend = createBackend();
    store = backend.open();
  });
  afterEach(() => backend.dispose());

  describe("provider sessions", () => {
    it("records a provider session once and lists its id", () => {
      store.recordProviderSession({
        source: "claude_code",
        sessionId: "session-1",
        threadId: "thread-1",
        at: "2026-12-09T09:00:00.000Z",
      });
      store.recordProviderSession({
        source: "claude_code",
        sessionId: "session-1",
        threadId: "thread-2",
        at: "2026-12-09T15:00:00.000Z",
      });

      expect(store.listProviderSessionIds("claude_code")).toEqual(["session-1"]);
      expect(store.earliestProviderSessionAt()).toBe("2026-12-09T09:00:00.000Z");
    });

    it("keeps the first time when a later session is recorded before an earlier one", () => {
      store.recordProviderSession({
        source: "codex",
        sessionId: "late",
        threadId: "thread-1",
        at: "2026-12-09T15:00:00.000Z",
      });
      store.recordProviderSession({
        source: "opencode",
        sessionId: "early",
        threadId: "thread-2",
        at: "2026-12-08T08:00:00.000Z",
      });

      expect(store.earliestProviderSessionAt()).toBe("2026-12-08T08:00:00.000Z");
    });

    it("keeps session ids of different tools apart", () => {
      store.recordProviderSession({
        source: "claude_code",
        sessionId: "same-id",
        threadId: "thread-1",
        at: "2026-12-09T09:00:00.000Z",
      });
      store.recordProviderSession({
        source: "codex",
        sessionId: "same-id",
        threadId: "thread-2",
        at: "2026-12-09T09:00:01.000Z",
      });
      store.recordProviderSession({
        source: "codex",
        sessionId: "codex-only",
        threadId: "thread-3",
        at: "2026-12-09T09:00:02.000Z",
      });

      expect(store.listProviderSessionIds("claude_code")).toEqual(["same-id"]);
      expect(store.listProviderSessionIds("codex").sort()).toEqual(["codex-only", "same-id"]);
      expect(store.listProviderSessionIds("opencode")).toEqual([]);
    });

    it("returns null for the earliest session when none was recorded", () => {
      expect(store.earliestProviderSessionAt()).toBeNull();
      expect(store.listProviderSessionIds("claude_code")).toEqual([]);
    });
  });

  describe("backends", () => {
    it("saves, lists, replaces and removes a backend", () => {
      const first = aBackend({ id: "b1", createdAt: "2026-12-09T10:00:00.000Z" });
      const second = aBackend({
        id: "b2",
        name: "Second",
        maxContextLength: null,
        options: {},
        tokenCipher: null,
        createdAt: "2026-12-09T09:00:00.000Z",
      });

      store.saveBackend(first);
      store.saveBackend(second);

      expect(store.listBackends()).toEqual([second, first]);
      expect(store.getBackend("b1")).toEqual(first);
      expect(store.getBackend("missing")).toBeNull();

      const replaced = { ...first, name: "Renamed", tokenCipher: "cipher-text-2" };
      store.saveBackend(replaced);
      expect(store.listBackends()).toEqual([second, replaced]);
      expect(store.getBackend("b1")).toEqual(replaced);

      store.removeBackend("b1");
      expect(store.getBackend("b1")).toBeNull();
      expect(store.listBackends()).toEqual([second]);
    });

    it("lists backends oldest first by creation time", () => {
      store.saveBackend(aBackend({ id: "c", createdAt: "2026-12-09T12:00:00.000Z" }));
      store.saveBackend(aBackend({ id: "a", createdAt: "2026-12-09T10:00:00.000Z" }));
      store.saveBackend(aBackend({ id: "b", createdAt: "2026-12-09T11:00:00.000Z" }));

      expect(store.listBackends().map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    });

    it("round-trips a backend's options object", () => {
      const options = { qwenProtocol: "anthropic", qwenAuthType: "api-key", note: 'quote " and é' };
      store.saveBackend(aBackend({ cli: "qwen", options }));

      expect(store.getBackend("backend-1")?.options).toEqual(options);
    });

    it("removing a backend that does not exist changes nothing", () => {
      store.saveBackend(aBackend());
      store.removeBackend("missing");
      expect(store.listBackends()).toHaveLength(1);
    });
  });

  describe("backend selections", () => {
    it("saves and returns a selection per tool", () => {
      expect(store.getBackendSelection("codex")).toBeNull();

      store.saveBackendSelection(aSelection());
      store.saveBackendSelection(
        aSelection({ cli: "claude", mode: "official", backendId: null, officialSnapshot: null }),
      );

      expect(store.getBackendSelection("codex")).toEqual(aSelection());
      expect(store.getBackendSelection("claude")).toEqual(
        aSelection({ cli: "claude", mode: "official", backendId: null, officialSnapshot: null }),
      );
      expect(store.getBackendSelection("qwen")).toBeNull();
    });

    it("replaces the selection of a tool on the next save", () => {
      store.saveBackendSelection(aSelection());
      store.saveBackendSelection(
        aSelection({ mode: "official", backendId: null, updatedAt: "2026-12-09T12:00:00.000Z" }),
      );

      expect(store.getBackendSelection("codex")).toEqual(
        aSelection({ mode: "official", backendId: null, updatedAt: "2026-12-09T12:00:00.000Z" }),
      );
    });

    it("puts a tool back on its official account when its selected backend is removed", () => {
      store.saveBackend(aBackend({ id: "backend-1", cli: "codex" }));
      store.saveBackend(aBackend({ id: "backend-2", cli: "claude" }));
      store.saveBackendSelection(aSelection({ cli: "codex", backendId: "backend-1" }));
      store.saveBackendSelection(aSelection({ cli: "claude", backendId: "backend-2" }));

      store.removeBackend("backend-1");

      expect(store.getBackendSelection("codex")).toMatchObject({
        mode: "official",
        backendId: null,
        officialSnapshot: '{"model":"official-model"}',
      });
      expect(store.getBackendSelection("claude")).toEqual(
        aSelection({ cli: "claude", backendId: "backend-2" }),
      );
    });
  });

  describe("timers", () => {
    it("saves, lists oldest first, replaces and removes a timer", () => {
      const later = aTimer({
        id: "timer-later",
        createdAt: "2026-12-09T11:00:00.000Z",
        trigger: { type: "in", delayMs: 60_000 },
        fireAt: "2026-12-09T11:01:00.000Z",
      });
      const earlier = aTimer({
        id: "timer-earlier",
        createdAt: "2026-12-09T09:00:00.000Z",
        state: "partial",
        deliveredAt: "2026-12-09T09:30:00.000Z",
        targets: ["thread:thread-1", "orca:terminal-2"],
        deliveries: [
          { handle: "thread:thread-1", status: "sent", error: null },
          { handle: "orca:terminal-2", status: "failed", error: "terminal closed" },
        ],
        error: "one target failed",
      });

      store.saveTimer(later);
      store.saveTimer(earlier);

      expect(store.listTimers()).toEqual([earlier, later]);
      expect(store.getTimer("timer-later")).toEqual(later);
      expect(store.getTimer("missing")).toBeNull();

      const sent = { ...later, state: "sent" as const, deliveredAt: "2026-12-09T11:01:00.000Z" };
      store.saveTimer(sent);
      expect(store.listTimers()).toEqual([earlier, sent]);

      store.removeTimer("timer-later");
      expect(store.getTimer("timer-later")).toBeNull();
      expect(store.listTimers()).toEqual([earlier]);
    });

    it("keeps a timer with a limit_reset trigger and no fire time", () => {
      const waiting = aTimer({ trigger: { type: "limit_reset", profileId: "profile-9" } });
      store.saveTimer(waiting);

      expect(store.getTimer("timer-1")).toEqual(waiting);
      expect(store.getTimer("timer-1")?.fireAt).toBeNull();
    });

    it("returns timers that pass the contract's schema", () => {
      store.saveTimer(aTimer({ id: "a", createdAt: "2026-12-09T09:00:00.000Z" }));
      store.saveTimer(
        aTimer({
          id: "b",
          createdAt: "2026-12-09T10:00:00.000Z",
          trigger: { type: "at", time: "23:30" },
          fireAt: "2026-12-09T23:30:00.000Z",
          state: "failed",
          error: "no target accepted the message",
        }),
      );

      const timers = store.listTimers();
      expect(timers).toHaveLength(2);
      for (const timer of timers) expect(TimerSchema.parse(timer)).toEqual(timer);
    });
  });
});

describe("file database v2 tables", () => {
  it("keeps sessions, backends, selections and timers after the store is reopened", () => {
    const backend = fileBackend();
    try {
      const first = backend.open();
      first.recordProviderSession({
        source: "opencode",
        sessionId: "session-1",
        threadId: "thread-1",
        at: "2026-12-09T09:00:00.000Z",
      });
      first.saveBackend(aBackend());
      first.saveBackendSelection(aSelection());
      first.saveTimer(aTimer());
      backend.close(first);

      const second = backend.open();
      expect(second.listProviderSessionIds("opencode")).toEqual(["session-1"]);
      expect(second.earliestProviderSessionAt()).toBe("2026-12-09T09:00:00.000Z");
      expect(second.getBackend("backend-1")).toEqual(aBackend());
      expect(second.getBackendSelection("codex")).toEqual(aSelection());
      expect(second.getTimer("timer-1")).toEqual(aTimer());
    } finally {
      backend.dispose();
    }
  });

  it("stores the token only in the token_cipher column", () => {
    const backend = fileBackend();
    try {
      const store = backend.open();
      store.saveBackend(aBackend({ tokenCipher: "cipher-text-1" }));

      const raw = new DatabaseSync(backend.path);
      try {
        const rows = raw.prepare("SELECT * FROM backends").all();
        expect(rows).toHaveLength(1);
        const row = rows[0];
        expect(row?.["token_cipher"]).toBe("cipher-text-1");
        const others = Object.entries(row ?? {}).filter(([column]) => column !== "token_cipher");
        expect(others.length).toBeGreaterThan(0);
        for (const [column, value] of others) {
          expect(String(value), column).not.toContain("cipher-text-1");
        }
      } finally {
        raw.close();
      }
    } finally {
      backend.dispose();
    }
  });

  it("refuses to read a stored timer that fails the contract's schema", () => {
    const backend = fileBackend();
    try {
      const store = backend.open();
      store.saveTimer(aTimer());

      const raw = new DatabaseSync(backend.path);
      try {
        raw.exec(`UPDATE timers SET state = 'exploded' WHERE id = 'timer-1'`);
      } finally {
        raw.close();
      }

      expect(() => store.getTimer("timer-1")).toThrow(AppError);
      expect(() => store.listTimers()).toThrow(AppError);
    } finally {
      backend.dispose();
    }
  });

  it("upgrades a database from the previous version and keeps its rows", () => {
    const backend = fileBackend();
    try {
      const previous = MIGRATIONS.slice(0, VERSION_BEFORE_V2_TABLES);
      const raw = new DatabaseSync(backend.path);
      try {
        applyMigrations(raw, previous);
        raw.exec(
          `INSERT INTO events (stream, at, type, payload_json)
           VALUES ('shell', '2026-12-06T12:00:00.000Z', 'project.upserted', '{}')`,
        );
        raw.exec(
          `INSERT INTO external_usage (source, message_key, session_id, at, model, project_path,
             input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
             reported_cost_usd, started_by_chorus)
           VALUES ('claude_code', 'msg-1:req-1', 'session-1', '2026-12-06T12:00:00.000Z',
             'claude-sonnet-5-5', 'C:/work/example', 100, 5, 40, 10, 0, NULL, 0)`,
        );
        const tables = raw
          .prepare(
            `SELECT name FROM sqlite_master
             WHERE name IN ('provider_sessions', 'backends', 'backend_selections', 'timers')`,
          )
          .all();
        expect(tables).toEqual([]);
        expect(readSchemaVersion(raw)).toBe(VERSION_BEFORE_V2_TABLES);
      } finally {
        raw.close();
      }

      const store = backend.open();
      expect(store.headSeq("shell")).toBe(1);
      expect(store.listExternalUsage(null)).toEqual([anExternalRow()]);
      store.recordProviderSession({
        source: "claude_code",
        sessionId: "session-1",
        threadId: "thread-1",
        at: "2026-12-09T09:00:00.000Z",
      });
      store.saveBackend(aBackend());
      store.saveBackendSelection(aSelection());
      store.saveTimer(aTimer());
      expect(store.listProviderSessionIds("claude_code")).toEqual(["session-1"]);
      expect(store.listBackends()).toEqual([aBackend()]);
      expect(store.listTimers()).toEqual([aTimer()]);
      backend.close(store);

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
