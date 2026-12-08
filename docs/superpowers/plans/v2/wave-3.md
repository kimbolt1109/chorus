# Chorus v2, Wave 3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the stored usage into the totals the Usage page needs, and add the tables that
backends, timers and the "via Chorus" share are stored in.

**Architecture:** Same as the master plan. The shared contract for this wave is already in
`packages/core` (`usage/usageSummary.ts`, `backends/backendContract.ts`, `timers/timerContract.ts`).
Workers do not change `packages/core`.

**Tech Stack:** As the master plan.

**Spec:** `docs/superpowers/specs/2026-12-08-chorus-v2-design.md`. Master plan:
`docs/superpowers/plans/2026-12-09-chorus-v2.md`. Its sections **Global Constraints** and **How this
plan is carried out** apply to every task here and are not repeated.

## Review Focus

1. A model has no price: its tokens still count, its value is left out, and its name is listed. It
   is never priced at zero without saying so. Pinned in Task 10.
2. OpenCode records a cost of 0 for every message on this PC: a recorded cost of 0 means "not
   recorded", and the price table is used. Pinned in Task 10.
3. A day boundary: a record at 23:59 local time and one at 00:01 fall on different days, whatever
   the time zone of the record's timestamp. Pinned in Task 10.
4. A database made by v0.1.2 or by Wave 2 opens after the new migration with every existing row
   intact. Pinned in Task 11.
5. A backend's token: the store holds only its encrypted form, and no method returns it in the
   clear. Pinned in Task 11.

---

### Task 10 (S): Usage summary service

Spec 11.2 and 11.4. A pure function that turns usage rows into the `UsageSummary` the contract
defines. Nothing is wired into the app yet.

**Files:**

- Create: `apps/server/src/domain/usage/usageSummary.ts`
- Create: `apps/server/src/domain/usage/usageSummary.test.ts`
- Modify: `apps/server/src/domain/usage/modelPricing.ts` (one new function; nothing existing changes)
- Modify: `apps/server/src/domain/usage/modelPricing.test.ts` (tests for the new function only)

**Interfaces:**

- Consumes: `UsageSummary`, `UsageSummaryRange`, `UsageAmounts`, `UsageScanState`, `UsageSourceId`,
  `emptyUsageAmounts`, `addUsageAmounts`, `ModelPrice` from `@chorus/core` (read
  `packages/core/src/usage/usageSummary.ts` first); `ExternalUsageRow`, `ExternalUsageSource` from
  `@/domain/usage/externalUsage.js`; `UsageRecord` from `@/domain/persistence/store.js`.
- Produces (in `modelPricing.ts`):

```ts
/** The price for a model, or null when neither the owner nor the table has one. */
export function findModelPrice(
  model: string,
  providerKind: string,
  customPrices: Record<string, ModelPrice>,
): ModelPrice | null;
```

`priceForModel` stays exactly as it is (the old Usage page still uses it).

- Produces (in `usageSummary.ts`):

```ts
export interface UsageSummaryInput {
  range: UsageSummaryRange;
  now: Date;
  /** Every stored row; the function applies the range itself. */
  rows: readonly ExternalUsageRow[];
  /** Chorus's own records, used only for tools that keep none (Antigravity). */
  chorusRecords: readonly UsageRecord[];
  /** Native session ids of sessions Chorus started, per tool. */
  chorusSessionIds: Readonly<Record<ExternalUsageSource, ReadonlySet<string>>>;
  /** Since when `chorusSessionIds` is complete (ISO), or null when it is empty. */
  ledgerSince: string | null;
  customPrices: Record<string, ModelPrice>;
  projects: ReadonlyArray<{ id: string; path: string }>;
  lastReadAt: Readonly<Partial<Record<ExternalUsageSource, string | null>>>;
  scan: UsageScanState;
  /** The local calendar day of an instant, as YYYY-MM-DD. Defaults to the machine's time zone. */
  dayOf?: (at: Date) => string;
}
export function summarizeUsage(input: UsageSummaryInput): UsageSummary;
```

Rules (each has a test below):

1. Range: `today` starts at the first instant whose `dayOf` equals `dayOf(now)`; `7d`, `30d`, `90d`
   start that many times 24 hours before `now`; `all` has no start. A row counts when its `at` is on
   or after the start.
2. `totalTokens` = input + output + cache read + cache write. Reasoning is part of output and is not
   added again.
3. Value of a row: `reportedCostUsd` when it is greater than 0; otherwise the price from
   `findModelPrice(model, kind, customPrices)` applied per million tokens: input at
   `inputPerMillion`, output at `outputPerMillion`, cache read at `cachedInputPerMillion`, cache
   write at `cacheWritePerMillion ?? inputPerMillion`. `kind` is `"claude"` for `claude_code`,
   `"codex"` for `codex`, `"acp"` for `opencode` and for Antigravity. With no price the row's value
   is null and the model goes into `unpricedModels` (each name once, sorted).
4. A group's `valueUsd` is the sum of the values that exist, or null when none exists (this is what
   `addUsageAmounts` does).
5. A row is "via Chorus" when `startedByChorus` is true or its `sessionId` is in
   `chorusSessionIds[row.source]`.
6. `bySource` has one entry per tool that has rows in range, in the order claude_code, codex,
   opencode, with `coverage.detail` `"per_message"`, `since` = the date of that tool's oldest row
   among ALL rows (not only the range), `lastReadAt` from the input, and `viaChorusExactSince` =
   `ledgerSince`.
7. Antigravity: `chorusRecords` whose `providerKind` is `"acp"` and whose `profileId` contains
   `"agy"` or `"antigravity"` (case-insensitive) become its amounts (input = `inputTokens` minus
   `cachedInputTokens`, never below 0; cache read = `cachedInputTokens`; output = `outputTokens`),
   all of it via Chorus, `coverage.detail` `"chorus_only"`, sessions = distinct `threadId`. With no
   such records in range there is no Antigravity entry.
8. `byDay` lists every day in range that has usage, oldest first, keyed by `dayOf(new Date(at))`.
9. `byModel` groups by source and model, largest `totalTokens` first. `byProject` groups by
   `projectPath` (rows without one are left out), largest first, with `projectId` set when a
   project's path equals the row's path or is a parent folder of it, compared without regard to
   case or to `/` versus `\`.
10. `totals` adds every source; `sessions` counts distinct source + session pairs; `activeDays` is
    the length of `byDay`; `totals.viaChorus` adds the via-Chorus amounts.
11. The result passes `UsageSummarySchema.parse`.

- [ ] **Step 1: Write the failing tests for `findModelPrice`**

```ts
it("returns the owner's custom price first", () => {});
it("returns the table's price for a known model", () => {
  // use a model name the existing table matches; read the table for one
});
it("returns null for a model nobody has a price for", () => {
  expect(findModelPrice("made-up-model-9", "acp", {})).toBeNull();
});
it("leaves priceForModel returning a zero price for an unknown model", () => {
  // the existing behaviour, unchanged
});
```

Run `pnpm --filter @chorus/server exec vitest run src/domain/usage/modelPricing.test.ts` (FAIL),
implement, run again (PASS).

- [ ] **Step 2: Write the failing tests for `summarizeUsage`**

Use a fixed `now` of `2026-12-09T12:00:00.000Z`, `dayOf` = the UTC date unless the test says
otherwise, and made-up rows built by a small local helper.

```ts
it("returns an empty, valid summary when there are no rows", () => {});
it("counts a row inside the range and leaves out one before it", () => {
  // range "7d": a row 6 days ago counts, a row 8 days ago does not
});
it("starts today at local midnight", () => {
  // dayOf shifts by +9 hours (Seoul): now 2026-12-09T12:00Z is 21:00 on the 9th;
  // a row at 2026-12-08T15:30Z (00:30 on the 9th) counts, one at 2026-12-08T14:30Z does not
});
it("puts rows either side of local midnight on different days", () => {});
it("adds input, output, cache read and cache write into the total, and not reasoning twice", () => {
  // input 10, output 20 (5 of it reasoning), cache read 300, cache write 40 -> totalTokens 370
});
it("prices a row from the custom price, with cache write at the input price when none is set", () => {
  // price {inputPerMillion: 2, outputPerMillion: 10, cachedInputPerMillion: 0.2}
  // input 1,000,000 output 1,000,000 cacheRead 1,000,000 cacheWrite 1,000,000 -> 2 + 10 + 0.2 + 2 = 14.2
});
it("uses the cache-write price when one is set", () => {
  // cacheWritePerMillion 2.5 -> 14.7
});
it("uses a recorded cost when it is above zero", () => {
  // reportedCostUsd 0.5 -> value 0.5 whatever the price table says
});
it("treats a recorded cost of zero as not recorded", () => {
  // reportedCostUsd 0 with a custom price -> the priced value, not 0
});
it("leaves an unpriced model out of the value and lists it once", () => {
  // two rows of "made-up-model-9": tokens counted, valueUsd null, unpricedModels ["made-up-model-9"]
});
it("keeps a group's value when only some of its models have a price", () => {});
it("marks rows via Chorus by the record's own flag or by session id", () => {
  // one row startedByChorus, one whose sessionId is in chorusSessionIds.claude_code, one neither
  // -> viaChorus holds the first two only; totals hold all three
});
it("does not match a session id from another tool", () => {});
it("lists tools in the order claude_code, codex, opencode with their oldest date", () => {
  // since comes from all rows, even those outside the range
});
it("builds Antigravity from Chorus's own records only", () => {
  // a record with providerKind "acp", profileId "agy": inputTokens 100, cachedInputTokens 30,
  // outputTokens 7 -> input 70, cacheRead 30, output 7, all via Chorus, detail "chorus_only"
});
it("has no Antigravity entry without such records", () => {});
it("groups by model, largest first", () => {});
it("groups by project folder and names the Chorus project it belongs to", () => {
  // project {id:"p1", path:"C:\\work\\demo"}; rows with projectPath "c:/work/demo/packages/a" and
  // "C:\\work\\demo" -> both projectId "p1"; a row elsewhere -> projectId null
});
it("counts sessions as distinct tool and session pairs, and active days as days with usage", () => {});
it("passes the contract's schema", () => {
  // UsageSummarySchema.parse(summarizeUsage(...)) does not throw for a mixed input
});
```

- [ ] **Step 3: Run them (FAIL), implement `summarizeUsage`, run them (PASS).**

Run: `pnpm --filter @chorus/server exec vitest run src/domain/usage/usageSummary.test.ts`

- [ ] **Step 4: Finish**

The master plan's "Every worker ends with" commands. Commit message:
`feat(server): summarise usage across tools`.

### Task 11 (S): Tables and stores for the session ledger, backends and timers

Spec 11.2 rule 2, 19.3 rule 1 and 20.3 rule 1. One migration and three small stores. Everything
that follows in the backend and timer streams builds on these, so this task runs before them.

**Files:**

- Modify: `apps/server/src/infrastructure/persistence/migrations.ts` (one new migration appended)
- Modify: `apps/server/src/domain/persistence/store.ts` (new methods on `Store`, listed below)
- Modify: `apps/server/src/infrastructure/persistence/sqliteStore.ts`
- Create: `apps/server/src/infrastructure/persistence/sqliteSessionLedger.ts`
- Create: `apps/server/src/infrastructure/persistence/sqliteBackends.ts`
- Create: `apps/server/src/infrastructure/persistence/sqliteTimers.ts`
- Create: `apps/server/src/domain/backends/storedBackend.ts` (the two types below)
- Create: `apps/server/tests/integration/persistence/v2Tables.test.ts`

Follow the pattern Task 6 used for `external_usage` (read `sqliteExternalUsage.ts`, the migration
before yours and `tests/integration/persistence/externalUsage.test.ts`).

**Interfaces:**

- Consumes: `ExternalUsageSource` from `@/domain/usage/externalUsage.js`; `BackendCli`,
  `BackendSelection`, `Timer` from `@chorus/core` (read `packages/core/src/backends/backendContract.ts`
  and `packages/core/src/timers/timerContract.ts`).
- Produces (in `storedBackend.ts`):

```ts
import type { BackendCli } from "@chorus/core";

/** A backend as stored. The token is kept only in encrypted form. */
export interface StoredBackend {
  id: string;
  cli: BackendCli;
  name: string;
  baseUrl: string;
  modelName: string;
  maxContextLength: number | null;
  /** The per-tool option fields of the contract, as one object. */
  options: Record<string, string>;
  /** The token encrypted for this Windows user, or null when none was given. */
  tokenCipher: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Which backend a tool uses everywhere, and the official settings to put back. */
export interface StoredBackendSelection {
  cli: BackendCli;
  mode: "official" | "custom";
  backendId: string | null;
  /** The tool's official model settings saved before the first switch, as JSON text. */
  officialSnapshot: string | null;
  updatedAt: string;
}
```

- Produces (on `Store`):

```ts
/** Remembers that Chorus started this session. Recording the same session again changes nothing. */
recordProviderSession(entry: {
  source: ExternalUsageSource;
  sessionId: string;
  threadId: string;
  at: string;
}): void;
listProviderSessionIds(source: ExternalUsageSource): string[];
/** When the first session was recorded, or null when none was. */
earliestProviderSessionAt(): string | null;

listBackends(): StoredBackend[];
getBackend(id: string): StoredBackend | null;
/** Inserts, or replaces the backend with the same id. */
saveBackend(backend: StoredBackend): void;
removeBackend(id: string): void;
getBackendSelection(cli: BackendCli): StoredBackendSelection | null;
saveBackendSelection(selection: StoredBackendSelection): void;

listTimers(): Timer[];
getTimer(id: string): Timer | null;
/** Inserts, or replaces the timer with the same id. */
saveTimer(timer: Timer): void;
removeTimer(id: string): void;
```

Tables (names and columns are fixed):

- `provider_sessions`: `source TEXT`, `session_id TEXT`, `thread_id TEXT`, `first_seen_at TEXT`;
  primary key `(source, session_id)`.
- `backends`: `id TEXT PRIMARY KEY`, `cli TEXT`, `name TEXT`, `base_url TEXT`, `model_name TEXT`,
  `max_context_length INTEGER NULL`, `options TEXT` (JSON object), `token_cipher TEXT NULL`,
  `created_at TEXT`, `updated_at TEXT`.
- `backend_selections`: `cli TEXT PRIMARY KEY`, `mode TEXT`, `backend_id TEXT NULL`,
  `official_snapshot TEXT NULL`, `updated_at TEXT`.
- `timers`: `id TEXT PRIMARY KEY`, `message TEXT`, `targets TEXT` (JSON array), `trigger TEXT` (JSON
  object), `state TEXT`, `fire_at TEXT NULL`, `created_at TEXT`, `delivered_at TEXT NULL`,
  `deliveries TEXT` (JSON array), `error TEXT NULL`.

`listTimers` returns timers ordered by `created_at`, oldest first, each one passing
`TimerSchema.parse`. `listBackends` orders by `created_at`. Removing a backend that a selection
points at sets that selection to `mode: "official"`, `backendId: null` in the same transaction.

- [ ] **Step 1: Write the failing tests** in `v2Tables.test.ts`, against both the memory and the
      file backend, as `externalUsage.test.ts` does:

```ts
it("upgrades a database from the previous version and keeps its rows", () => {
  // build a file database at MIGRATIONS.slice(0, -1), insert an event and an external_usage row,
  // open it with the store -> both rows are still there and user_version is MIGRATIONS.length
});
it("records a provider session once and lists its id", () => {
  // record the same source + sessionId twice with different times -> one id listed,
  // earliestProviderSessionAt() is the FIRST time
});
it("keeps session ids of different tools apart", () => {});
it("returns null for the earliest session when none was recorded", () => {});
it("saves, lists, replaces and removes a backend", () => {});
it("stores the token only in the token_cipher column", () => {
  // save a backend with tokenCipher "cipher-text-1"; read the raw row with SQL:
  // no column other than token_cipher contains "cipher-text-1"
});
it("round-trips a backend's options object", () => {});
it("saves and returns a selection per tool", () => {});
it("puts a tool back on its official account when its selected backend is removed", () => {});
it("saves, lists oldest first, replaces and removes a timer", () => {
  // use a Timer with a limit_reset trigger and fireAt null, and one with deliveries
});
it("returns timers that pass the contract's schema", () => {});
```

- [ ] **Step 2: Run them (FAIL), add the migration, the three files and the methods, run them
      (PASS).**

Run: `pnpm --filter @chorus/server exec vitest run tests/integration/persistence`

- [ ] **Step 3: Finish**

The master plan's "Every worker ends with" commands. Commit message:
`feat(server): tables for the session ledger, backends and timers`.
