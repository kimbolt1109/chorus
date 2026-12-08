# Chorus v2, Wave 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store the usage that Wave 1 can read, finish the server-side ports of Switchboard and
Orca Timer, and give the real app the v2 colours, fonts and shapes.

**Architecture:** Same as the master plan. Everything here sits behind ports and is not yet reachable
from the UI; the RPC contract comes in Wave 3, from the orchestrator.

**Tech Stack:** As the master plan.

**Spec:** `docs/superpowers/specs/2026-12-08-chorus-v2-design.md`. Master plan:
`docs/superpowers/plans/2026-12-09-chorus-v2.md`. Its sections **Global Constraints** and **How this
plan is carried out** apply to every task here and are not repeated.

## Review Focus

1. The OpenCode database is open in OpenCode while Chorus reads it: Chorus opens it read-only, never
   writes, and a busy database is retried, then reported, never forced. Pinned in Task 5.
2. A usage row arrives twice (a forked Claude session, or a message written again with a larger
   count): the stored row is the latest one and totals count it once. Pinned in Task 6.
3. A record file disappears between listing and reading: the scan goes on and reports one failed
   file. Pinned in Task 6.
4. A tool's settings file starts with a byte-order mark, or does not exist yet: the adapter removes
   the mark before patching, creates a missing file, and always backs up an existing one first.
   Pinned in Task 7.
5. The console helper is missing (not compiled on this PC): the console adapter says how to rebuild
   it, and the composite adapter above it keeps offering the other terminals. This is the owner's
   existing, tested behaviour (the composite test "keeps working when one source fails"). Task 8's
   step 3 asked the console adapter itself to return an empty list; that contradicted the owner's
   test, so the step was dropped and the logic kept.

---

### Task 5 (H): OpenCode usage reader

Spec 11.1. Reads OpenCode's own database and returns counts, through the port Task 1 defined.

**Files:**

- Create: `apps/server/src/infrastructure/usage/opencodeUsageReader.ts`
- Create: `apps/server/src/infrastructure/usage/opencodeUsageReader.test.ts`

**Interfaces:**

- Consumes: `ExternalUsageReader`, `ExternalUsageRow`, `UsageFileCursor`, `UsageFileRead` from
  `@/domain/usage/externalUsage.js` (read that file first).
- Produces: `class OpencodeUsageReader implements ExternalUsageReader` with
  `constructor(options: { dataDir: string })`. `source` is `"opencode"`.

Facts about the database (`<dataDir>/opencode.db`, SQLite), checked on this PC:

- Table `message`: `id TEXT`, `session_id TEXT`, `time_created INTEGER` (milliseconds),
  `time_updated INTEGER`, `data TEXT` (JSON).
- Table `session`: `id TEXT`, `directory TEXT` (the working folder), and other columns not needed.
- In `data`, an assistant message has `role: "assistant"`, `modelID`, `providerID`, `cost` (a
  number) and `tokens: { input, output, reasoning, cache: { read, write } }`. Confirm these key
  names against the real database before coding by printing KEY NAMES ONLY from one row; never
  print or store a message's text.

Behaviour:

- `listFiles()` returns `[<dataDir>/opencode.db]`, or `[]` when the file does not exist.
- `readFile(path, previous)` opens the database with `new DatabaseSync(path, { readOnly: true })`
  from `node:sqlite`, reads messages whose `time_updated` is greater than the number stored in
  `previous.carry` (all messages when `previous` is null), joins `session` for `directory`, and
  closes the database. The new `cursor.carry` is the largest `time_updated` seen, as a string.
  `cursor.offset` is 0; `size` and `mtimeMs` come from `stat`.
- One row per assistant message that has `tokens`: `sessionId` = `session_id`, `messageKey` = the
  message `id`, `at` = `new Date(time_created).toISOString()`, `model` = `modelID` (or `"unknown"`),
  `projectPath` = the session's `directory` or null, `inputTokens` = `tokens.input`,
  `outputTokens` = `tokens.output + tokens.reasoning`, `reasoningTokens` = `tokens.reasoning`,
  `cacheReadTokens` = `tokens.cache.read`, `cacheWriteTokens` = `tokens.cache.write`,
  `reportedCostUsd` = `cost` when it is a number, else null, `startedByChorus` = false. Missing
  numbers count as 0.
- A row whose `data` is not valid JSON adds 1 to `skippedLines` and is passed over.
- If opening or reading fails because the database is busy or locked, retry up to 3 times, 200 ms
  apart, then throw `ProviderError`-free: rethrow the original error. Never open it writable.

- [ ] **Step 1: Write the failing tests**

Each test builds a small database in a `mkdtemp` folder with `node:sqlite` (create the two tables
with the columns above, insert made-up rows) and removes it afterwards.

```ts
it("returns no files when the database does not exist", async () => {});
it("maps an assistant message to an ExternalUsageRow", async () => {
  // tokens {input:10, output:20, reasoning:5, cache:{read:300, write:40}}, cost 0.0123,
  // modelID "deepseek-v4.1-flash", session directory "C:\\work\\demo", time_created 1764583200000
  // -> inputTokens 10, outputTokens 25, reasoningTokens 5, cacheReadTokens 300, cacheWriteTokens 40,
  //    reportedCostUsd 0.0123, model "deepseek-v4.1-flash", projectPath "C:\\work\\demo",
  //    at "2025-12-01T10:00:00.000Z", source "opencode", startedByChorus false
});
it("ignores user messages and assistant messages without tokens", async () => {});
it("returns only messages updated since the last pass", async () => {
  // read once; update one message's data and time_updated; insert a new one;
  // read with the returned cursor -> exactly those two rows
});
it("counts a message with broken JSON as skipped", async () => {});
it("treats missing token numbers as zero and a missing cost as null", async () => {});
it("does not change the database file", async () => {
  // the file's bytes are identical before and after two reads
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @chorus/server exec vitest run src/infrastructure/usage/opencodeUsageReader.test.ts`
Expected: FAIL, cannot find `./opencodeUsageReader.js`.

- [ ] **Step 3: Implement `OpencodeUsageReader`**, then run the file again. Expected: 7 passed.

- [ ] **Step 4: Check against the real database, numbers only**

A one-off `node` command (nothing written to the repo): messages read, rows, skipped, total tokens,
total reported cost. Put the five numbers in the report.

- [ ] **Step 5: Finish**

The master plan's "Every worker ends with" commands. Commit message:
`feat(server): read OpenCode usage records`.

### Task 6 (S): Store external usage and scan for it

Spec 11.2 and 11.3. Adds two tables and a scanner that feeds them from any `ExternalUsageReader`.
Not wired into the app yet.

**Files:**

- Modify: `apps/server/src/domain/persistence/store.ts` (four new methods on the `Store` port)
- Modify: `apps/server/src/infrastructure/persistence/migrations.ts` (one new migration, added
  after the last existing one; existing migrations are not edited)
- Modify: the SQLite store implementation that implements `Store` (find it from
  `apps/server/src/infrastructure/persistence/sqliteStore.ts`), plus any in-memory or fake `Store`
  used by tests, so every implementation still satisfies the port
- Create: `apps/server/src/domain/usage/externalUsageScanner.ts`
- Create: `apps/server/src/domain/usage/externalUsageScanner.test.ts`
- Create or extend: the store's own test file, for the four new methods

**Interfaces:**

- Consumes: the types in `@/domain/usage/externalUsage.js`.
- Produces (on `Store`):

```ts
/** Inserts rows; a row with the same source and messageKey replaces the stored one. */
upsertExternalUsage(rows: readonly ExternalUsageRow[]): void;
/** Rows with `at` on or after `sinceIso`, oldest first; all rows when null. */
listExternalUsage(sinceIso: string | null): ExternalUsageRow[];
getUsageFileCursor(source: ExternalUsageSource, path: string): UsageFileCursor | null;
saveUsageFileCursor(source: ExternalUsageSource, cursor: UsageFileCursor): void;
```

- Produces (in `externalUsageScanner.ts`):

```ts
export interface UsageScanReport {
  source: ExternalUsageSource;
  filesListed: number;
  filesRead: number;
  filesFailed: number;
  rowsWritten: number;
  skippedLines: number;
}
export interface UsageScanStore {
  upsertExternalUsage(rows: readonly ExternalUsageRow[]): void;
  getUsageFileCursor(source: ExternalUsageSource, path: string): UsageFileCursor | null;
  saveUsageFileCursor(source: ExternalUsageSource, cursor: UsageFileCursor): void;
}
export class ExternalUsageScanner {
  constructor(deps: {
    readers: readonly ExternalUsageReader[];
    store: UsageScanStore;
    /** Called between files so a long scan never holds the event loop. Defaults to setImmediate. */
    pause?: () => Promise<void>;
  });
  /** One pass over every reader. A second call while one is running returns the running pass. */
  scan(): Promise<UsageScanReport[]>;
}
```

Tables (names and columns are fixed):

- `external_usage`: `source TEXT`, `message_key TEXT`, `session_id TEXT`, `at TEXT`, `model TEXT`,
  `project_path TEXT NULL`, `input_tokens INTEGER`, `output_tokens INTEGER`,
  `cache_read_tokens INTEGER`, `cache_write_tokens INTEGER`, `reasoning_tokens INTEGER`,
  `reported_cost_usd REAL NULL`, `started_by_chorus INTEGER`; primary key `(source, message_key)`;
  an index on `at`.
- `external_usage_files`: `source TEXT`, `path TEXT`, `size INTEGER`, `mtime_ms REAL`,
  `offset INTEGER`, `carry TEXT NULL`; primary key `(source, path)`.

Rules: the cursor of a file is saved only after that file's rows are stored. A file whose
`readFile` throws counts in `filesFailed`, its cursor is left as it was, and the scan continues.
Rows are written in batches of at most 500.

- [ ] **Step 1: Write the failing store tests** (in the store's existing test style):

```ts
it("stores external usage rows and returns them oldest first", () => {});
it("replaces a row that has the same source and message key", () => {
  // upsert outputTokens 5, then the same key with 20 -> one row, 20
});
it("keeps rows with the same message key from different sources apart", () => {});
it("returns only rows on or after the given time", () => {});
it("saves and returns a file cursor, and replaces it on the next save", () => {});
it("returns null for a file with no cursor", () => {});
```

- [ ] **Step 2: Run them (FAIL), add the migration and the four methods, run them (PASS).**

Run the store's test file with `pnpm --filter @chorus/server exec vitest run <its path>`.

- [ ] **Step 3: Write the failing scanner tests** with fake readers and an in-memory `UsageScanStore`:

```ts
it("reads every listed file and stores its rows", async () => {});
it("passes each file's saved cursor to the reader and saves the new one", async () => {});
it("saves the cursor after the rows, never before", async () => {
  // a store whose upsert throws once: the cursor for that file is not saved
});
it("goes on when one file fails and reports it", async () => {
  // reader.readFile throws for one of three files -> filesRead 2, filesFailed 1,
  // that file's cursor unchanged
});
it("goes on when one reader's listing fails", async () => {});
it("writes rows in batches of at most 500", async () => {
  // a file with 1,201 rows -> upsert called 3 times: 500, 500, 201
});
it("pauses between files", async () => {
  // 3 files -> pause called at least 2 times
});
it("returns the running pass when scan is called again before it ends", async () => {});
it("adds skipped lines into the report", async () => {});
```

- [ ] **Step 4: Run them (FAIL), implement `ExternalUsageScanner`, run them (PASS).**

Run: `pnpm --filter @chorus/server exec vitest run src/domain/usage/externalUsageScanner.test.ts`

- [ ] **Step 5: Finish**

The master plan's "Every worker ends with" commands. Commit message:
`feat(server): store and scan external usage`.

### Task 7 (H): Bring Switchboard's file adapters into the server

Spec 19.1 and 19.3. Task 2 brought the pure patchers. This task brings the code that reads and
writes each tool's settings file. Nothing is wired into the app yet.

**Source (read only, never edit):** `C:\Side projects\api\apps\api\src\infrastructure\` and
`C:\Side projects\api\apps\api\src\domain\ports.ts`.

**Files:**

- Create: `apps/server/src/domain/backends/backendPorts.ts` (from `domain/ports.ts`)
- Create: `apps/server/src/infrastructure/backends/atomicFile.ts` and its test (from `atomicFile.ts`
  and its test, if the source has one)
- Create: `apps/server/src/infrastructure/backends/claudeBackendAdapter.ts` (from `claudeAdapter.ts`)
- Create: `apps/server/src/infrastructure/backends/codexBackendAdapter.ts` (from `codexAdapter.ts`)
- Create: `apps/server/src/infrastructure/backends/opencodeBackendAdapter.ts` (from `opencodeAdapter.ts`)
- Create: `apps/server/src/infrastructure/backends/qwenBackendAdapter.ts` (from `qwenAdapter.ts`)
- Create: `apps/server/src/infrastructure/backends/envConflictDetector.ts` (from `envConflictDetector.ts`)
- Create: `apps/server/src/infrastructure/backends/backendAdapters.test.ts` (new)
- Copy each source test file that exists next to these sources, under the matching new name

Do not copy `stateStore.ts`, `endpointProber.ts` or `processRunner.ts` (later tasks).

**Interfaces:**

- Consumes: the files Task 2 created under `apps/server/src/domain/backends/` (the patchers, the
  model, the validation).
- Produces: the same exported classes and functions as the source, with the renames below.

Adapt exactly as Task 2 did: apply Task 2's rename table (`ProviderProfile` → `Backend`, `CliId` →
`BackendCliId`, and the rest; read it in the master plan); import the patchers from
`@/domain/backends/<file>.js`; local imports get a `.js` suffix; errors come from `@chorus/core`
(read `packages/core/src/errors.ts`; where the source throws its own `AppError`, use the closest
core class and keep the message); logging uses `getLogger` from `@/lib/logger.js`. If a source file
reads `process.env`, do not copy that read: add a constructor option for the value instead, and say
so in the report (environment variables are read only in `src/config.ts`). Every adapter takes the
user's home folder as a constructor option, so tests can point it at a temp folder.

- [ ] **Step 1: Copy and adapt the files** as described.

- [ ] **Step 2: Add `backendAdapters.test.ts`**

Each test uses a fresh `mkdtemp` folder as the home folder.

```ts
it("creates the settings file when it does not exist", async () => {
  // for the Claude adapter: apply a backend with an empty home -> the file exists and holds the
  // backend's base URL
});
it("backs up an existing settings file once, before the first change", async () => {
  // write a settings file; apply a backend twice -> exactly one backup file, holding the ORIGINAL text
});
it("keeps keys it does not own", async () => {
  // settings with "hooks": {"x": 1} -> after applying a backend, hooks is still {"x": 1}
});
it("reads a settings file that starts with a byte-order mark", async () => {
  // the file text is "\uFEFF" + '{"hooks":{"x":1}}' -> applying a backend succeeds, hooks is kept,
  // and the written file does not start with the mark
});
it("restores the official account settings", async () => {
  // apply a backend, then switch back to official -> the backend's base URL is gone
});
```

Use the method names the copied adapters export. The byte-order-mark test needs one small change
in `atomicFile.ts` or the adapters' read path: remove a leading `\uFEFF` after reading. That is the
only logic change allowed in this task; name the line in the report.

- [ ] **Step 3: Run**

Run: `pnpm --filter @chorus/server exec vitest run src/infrastructure/backends src/domain/backends`
Expected: all pass.

- [ ] **Step 4: Finish**

The master plan's "Every worker ends with" commands. Commit message:
`feat(server): add backend file adapters from Switchboard`.

### Task 8 (H): Bring Orca Timer's targets into the server

Spec 20.1 and 20.3. Task 3 brought the timer engine. This task brings the code that lists terminals
and sends text to them, and the small Windows helper's source. Nothing is wired into the app yet.

**Source (read only, never edit):** `C:\Side projects\orca messages\src\infrastructure\`,
`C:\Side projects\orca messages\native\win-console-helper.cs`,
`C:\Side projects\orca messages\scripts\build-native.js`, and `src\lib\paths.ts` for how the helper
is found.

**Files:**

- Create: `apps/server/src/infrastructure/timers/orcaTerminal.ts` and `.test.ts`
- Create: `apps/server/src/infrastructure/timers/universalTerminal.ts` and `.test.ts`
- Create: `apps/server/src/infrastructure/timers/compositeTerminal.ts` and `.test.ts`
- Create: `apps/server/native/win-console-helper.cs` (copied byte for byte)
- Create: `scripts/build-native.mjs` (from `build-native.js`, as an ES module)

Do not copy `timerStore.ts` (timers will be stored in SQLite by a later task).

**Interfaces:**

- Consumes: the types and ports in `@/domain/timers/timerModel.js` (from Task 3).
- Produces: the source's exported classes and functions, unchanged in name:
  `OrcaTerminalAdapter`, `findActiveHandle`, `UniversalTerminalAdapter`, `UNIVERSAL_HANDLE_PREFIX`,
  `parseUniversalHandle`, `CompositeTerminalAdapter`, and whatever else the three files export.

Adapt exactly as Task 3 did: local imports get a `.js` suffix; the timer types come from
`@/domain/timers/timerModel.js`; errors come from `@chorus/core` (read `packages/core/src/errors.ts`;
where the source throws its own `AppError`, use the closest core class and keep the message text).
Two more changes, and only these:

1. The source finds the helper through `@/lib/paths` (`nativeHelperPath`). Here, the path of the
   compiled helper is a constructor option of `UniversalTerminalAdapter` (`helperPath: string`), and
   so is the path of the `orca` command for `OrcaTerminalAdapter` if the source reads it from
   config. No file in this task reads `process.env`; where the source does, take the value as a
   constructor option and say so in the report.
2. `scripts/build-native.mjs` compiles `apps/server/native/win-console-helper.cs` into
   `apps/server/dist/native/win-console-helper.exe`, and exits 0 with a one-line notice when the C#
   compiler is not found, as the source does.

- [ ] **Step 1: Copy and adapt the files** as described. Keep every comment.

- [ ] **Step 2: Bring the three test files**, adapted the same way. No test is dropped: count the
      `it(` calls in the three source test files and in yours; the totals must match before step 3.

- [ ] **Step 3: Add one test** to `universalTerminal.test.ts`:

```ts
it("offers no consoles and does not throw when the helper is missing", async () => {
  // helperPath points at a file that does not exist -> listTerminals() resolves to []
});
```

If the copied code already behaves this way the test passes as written. If it throws instead,
report that with the output and do not change the logic.

- [ ] **Step 4: Run**

Run: `pnpm --filter @chorus/server exec vitest run src/infrastructure/timers`
Expected: all pass. Then run `node scripts/build-native.mjs` once and report its one line of output
(the helper compiled, or the compiler was not found). Do not commit anything under `dist/`.

- [ ] **Step 5: Finish**

The master plan's "Every worker ends with" commands, plus
`pnpm exec prettier --check scripts/build-native.mjs`. Commit message:
`feat(server): add timer targets from Orca Timer`.

### Task 9 (S): Give the real app the v2 colours, fonts and shapes

Spec 7.6. The app's styles are plain CSS driven by tokens in `apps/web/src/ui/tokens.css`. This
task changes the VALUES of those tokens to the v2 look and bundles the two fonts. It does not move
or redesign any screen; layouts stay. After it, the whole app is blue-on-ice in Manrope, with pill
buttons and no glass, and every test still passes.

**Read first:** `docs/design/v2/tokens.css` (the new values), `docs/design/v2/LEDGER.md`,
`docs/design/v2/shots/thread-light.png` and `today-light.png` (the target feel), then
`apps/web/src/ui/tokens.css` (the tokens the app uses today) and
`docs/adr/017-apple-color-grade-and-glass-chrome.md` (how tokens resolve by `light-dark()`).

**Files:**

- Modify: `apps/web/package.json`, `pnpm-lock.yaml` (two font packages, below)
- Modify: `apps/web/src/ui/tokens.css`
- Modify: the app's entry stylesheet or `main.tsx` (to import the two font packages)
- Modify: CSS files under `apps/web/src/` only where they use `backdrop-filter`, a literal colour,
  a literal `border-radius`, or a `font-family` that bypasses the tokens
- Modify: `apps/web/index.html` and `apps/web/public/manifest.webmanifest` (theme colours)
- Modify: `apps/desktop/src/main.ts` and `main.test.ts` (the window background shown before first
  paint)
- Modify: tests only where they assert a colour or font value this task changes on purpose

**Steps:**

- [ ] **Step 1: Add the fonts**

Run: `pnpm add --filter @chorus/web @fontsource-variable/manrope@^5.3.2 @fontsource-variable/geist-mono@^5.3.1`
Import both once at the app's entry (`import "@fontsource-variable/manrope";` and
`import "@fontsource-variable/geist-mono";`). No font is loaded from the network.

- [ ] **Step 2: Re-value the tokens**

Keep every existing token NAME in `apps/web/src/ui/tokens.css` (the app's CSS and the tests depend
on them) and give each the v2 value that plays the same role. Use this mapping; a token not listed
keeps its role and takes the nearest v2 value, and the report lists each such choice.

| Role in the app today                       | v2 value                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| page background                             | `--paper` `light-dark(#e6eefc, #141622)`                                                          |
| sunken or inset background, inputs          | `--paper-2` `light-dark(#d8e5fa, #181d2b)`                                                        |
| raised surface, cards, panels, sidebar      | `--surface` `light-dark(#f8faff, #1e2538)`                                                        |
| strong inset, tracks                        | `--surface-3` `light-dark(#cfe0fa, #28324c)`                                                      |
| primary text                                | `--ink` `light-dark(#141b2d, #f9fbff)`                                                            |
| secondary text                              | `--ink-2` `light-dark(#3b4a68, #c5d0e6)`                                                          |
| muted text                                  | `--ink-3` `light-dark(#4a5875, #a3b1c8)`                                                          |
| borders, dividers                           | `--line` `light-dark(rgb(49 64 91 / 0.12), rgb(255 255 255 / 0.09))`                              |
| accent, links, focus                        | `--blue` `light-dark(#2358a6, #9fbff2)`                                                           |
| accent hover or pressed                     | `--blue-press` `light-dark(#1b4687, #82a7e2)`                                                     |
| text on accent                              | `--on-blue` `light-dark(#ffffff, #0a1a2b)`                                                        |
| accent tints (selected, hover washes)       | `--blue-tint`, `--blue-tint-2` from `docs/design/v2/tokens.css`                                   |
| success, danger, warning and their tints    | the green, red and warning pairs from `docs/design/v2/tokens.css`                                 |
| Claude, Codex, Antigravity provider colours | the voice colours from `docs/design/v2/tokens.css` (solid variants where a flat colour is needed) |
| chrome and floating "material" tokens       | solid `--surface`; no transparency                                                                |
| the blur or filter token                    | `none`                                                                                            |
| shadows                                     | `--shadow-raised`, `--shadow-float`, `--shadow-sheet` from `docs/design/v2/tokens.css`            |
| radii small / medium / large                | 10 / 14 / 20; pills 999                                                                           |
| sans font stack                             | `"Manrope Variable", "Manrope", "Pretendard", system-ui, "Segoe UI", sans-serif`                  |
| mono font stack                             | `"Geist Mono Variable", "Geist Mono", ui-monospace, "Cascadia Mono", Consolas, monospace`         |

Also add the v2 token names themselves (`--paper`, `--ink`, `--blue` and the rest, copied from
`docs/design/v2/tokens.css`) so later tasks can use them directly. Keep
`color-scheme: light dark` and the `data-theme` rules as they are.

- [ ] **Step 3: Remove glass**

Delete every `backdrop-filter` and `-webkit-backdrop-filter` declaration under `apps/web/src/`.
Floating layers keep a solid surface and their shadow.

- [ ] **Step 4: Buttons and inputs take Trim's shape**

In the shared primitives only (`apps/web/src/ui/controls/Button.css`, `Input.css`, `Pill.css`,
`Segmented.css`, `Tabs.css`): buttons become pills (`border-radius: 999px`), font weight 700;
inputs sit on the sunken background with no border and radius 14, focus is a 2 px inset ring in the
accent. Do not change any control's height or padding in this task.

- [ ] **Step 5: Colours outside CSS**

Set `theme-color` in `apps/web/index.html` to `#e6eefc` (light) and `#141622` (dark), the manifest's
`background_color` and `theme_color` to `#e6eefc`, and the window background in
`apps/desktop/src/main.ts` to `#e6eefc` / `#141622`, updating `main.test.ts` to those two values
(this is the intended change of that test).

- [ ] **Step 6: Run everything for the web app and the desktop shell**

```bash
pnpm run build
pnpm --filter @chorus/web run lint
pnpm --filter @chorus/web run test
pnpm --filter @chorus/desktop run test
pnpm --filter @chorus/web exec playwright test
```

Expected: all pass. A test may change only if it asserted a colour, font or radius value that this
task changes on purpose; list each changed assertion and why. A menu or tooltip that ends up under
another layer is a bug to fix at its cause, not in the test.

- [ ] **Step 7: Show it**

Start the built server in demo mode and save screenshots at 1440x900, light and dark, of `/?demo`,
`/t/replay-harness?demo`, `/team/event-stream?demo`, `/usage?demo` and `/settings/providers?demo`
into `docs/design/v2/shots/retoken/`. (A script that does this for the old look exists as a model:
ask the orchestrator's brief for its path.) Look at them yourself: text must be readable on every
surface in both themes; report anything that looks wrong, with the file name.

- [ ] **Step 8: Finish**

`pnpm exec prettier --check` on the files you changed, then commit:
`feat(web): v2 colours, fonts and shapes`.
