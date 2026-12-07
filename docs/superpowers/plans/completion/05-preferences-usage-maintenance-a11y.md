# Stream 05: Editable Keybindings, Usage History, Maintenance, Accessibility & Final Polish

**Scope:** Add persistent editable keybindings with `when` context evaluation, persistent per-turn usage history (`/usage` page + `/usage-limits` command + custom pricing), Maintenance & Diagnostics (`Settings → Maintenance` + `Settings → About` licenses), remaining activity & WCAG accessibility surfaces (tool display modes, screen-reader `aria-live` announcements, window-title status prefix, `F6` focus cycling, `Mod+F` find-in-thread, `Mod+[`/`Mod+]` history navigation, colorblind diff mode, panel motion duration), and Vite bundle chunk splitting.
**Depends on:** Stream 04
**SQLite migrations:** **Migration #3** (`MIGRATIONS[2]`, `user_version = 3`)

---

## Existing Files to Read First

- **Core:**
  - `packages/core/src/preferences.ts`
  - `packages/core/src/protocol/rpc.ts`
  - `packages/core/src/provider/turnItems.ts` (`TokenUsageSchema`)
- **Server:**
  - `apps/server/src/infrastructure/persistence/migrations.ts`
  - `apps/server/src/domain/persistence/store.ts`
  - `apps/server/src/infrastructure/persistence/sqliteStore.ts`
  - `apps/server/src/infrastructure/persistence/sqliteReader.ts`
  - `apps/server/src/infrastructure/persistence/sqliteWriter.ts`
  - `apps/server/src/domain/threads/threadTurnEvents.ts`
  - `apps/server/src/domain/threads/threadSessionManager.ts`
  - `apps/server/src/domain/terminals/terminalService.ts`
  - `apps/server/src/lib/logger.ts`
  - `apps/server/src/api/rpcRouter.ts`
  - `apps/server/src/index.ts`
- **Web & Desktop:**
  - `apps/web/src/features/palette/useShortcut.ts`
  - `apps/web/src/lib/keyboard.ts`
  - `apps/web/src/features/settings/SettingsView.tsx`
  - `apps/web/src/features/settings/PreferencesSection.tsx`
  - `apps/web/src/features/shell/AppShell.tsx`
  - `apps/web/src/features/shell/Sidebar.tsx`
  - `apps/web/src/features/shell/RouteContent.tsx`
  - `apps/web/src/features/routing/routes.ts`
  - `apps/web/src/features/thread/ThreadView.tsx`
  - `apps/web/src/features/thread/RunBlock.tsx`
  - `apps/web/src/features/thread/TranscriptItem.tsx`
  - `apps/web/src/features/thread/Composer.tsx`
  - `apps/web/src/features/thread/composerMenus.ts`
  - `apps/web/src/ui/tokens.css`
  - `apps/web/src/ui/display/Diff.css`
  - `apps/web/vite.config.ts`
  - `apps/desktop/src/main.ts`

---

## Part A: `@chorus/core` Contract Changes

### A.1 `packages/core/src/preferences.ts`

Extend `PreferencesSchema` — **EVERY** new field MUST have `.default(...)` so databases created before Stream 05 decode cleanly, AND add matching defaults to `DEFAULT_PREFERENCES`:

```ts
export const ModelPriceSchema = z.object({
  inputPerMillion: z.number().nonnegative(),
  outputPerMillion: z.number().nonnegative(),
  cachedInputPerMillion: z.number().nonnegative().default(0),
});
export type ModelPrice = z.infer<typeof ModelPriceSchema>;

export const ToolDisplayModeSchema = z.enum(["all", "hide_successful", "hide_all", "zen"]);
export type ToolDisplayMode = z.infer<typeof ToolDisplayModeSchema>;

export const AnnouncementModeSchema = z.enum(["status", "status_and_messages", "everything"]);
export type AnnouncementMode = z.infer<typeof AnnouncementModeSchema>;

export const PerformanceProfileSchema = z.enum(["balanced", "performance", "battery"]);
export type PerformanceProfile = z.infer<typeof PerformanceProfileSchema>;
```

New fields on `PreferencesSchema`:

- `keybindings: z.record(z.string(), z.string().nullable()).default({})` (commandId → custom chord like `"Mod+Shift+P"` or `null` for unbound)
- `toolDisplay: ToolDisplayModeSchema.default("all")`
- `announcements: AnnouncementModeSchema.default("status")`
- `windowTitlePrefix: z.boolean().default(true)`
- `diffLayout: z.enum(["unified", "split"]).default("unified")`
- `diffHideWhitespace: z.boolean().default(false)`
- `colorblindDiff: z.boolean().default(false)`
- `panelMotionMs: z.number().int().min(0).max(400).default(160)`
- `autoSettleDays: z.number().int().min(0).max(365).default(7)`
- `keepThreadsWithPr: z.boolean().default(true)`
- `boringSidebar: z.boolean().default(false)`
- `workingSection: z.boolean().default(true)`
- `performanceProfile: PerformanceProfileSchema.default("balanced")`
- `usageRetentionDays: z.number().int().min(1).max(365).default(92)`
- `customPrices: z.record(z.string(), ModelPriceSchema).default({})`

### A.2 Usage & Maintenance Schemas + RPCs (`packages/core/src/protocol/rpc.ts`)

1. Add schemas (export from `@chorus/core`):
   - `UsageRangeSchema = z.enum(["24h", "7d", "30d", "90d"])`
   - `UsageBreakdownRowSchema`: `{ profileId: string, providerKind: string, model: string, turns: number, inputTokens: number, outputTokens: number, cachedInputTokens: number, estimatedCostUsd: number }`
   - `UsageDayBucketSchema`: `{ day: string, turns: number, inputTokens: number, outputTokens: number, cachedInputTokens: number, estimatedCostUsd: number }`
   - `UsageHistorySchema`: `{ range: UsageRange, totalTurns: number, totalInputTokens: number, totalOutputTokens: number, totalCachedInputTokens: number, cacheHitRate: number, estimatedCostUsd: number, byModel: UsageBreakdownRow[], byDay: UsageDayBucket[] }`
   - `ActiveChildProcessSchema`: `{ kind: "thread" | "terminal", id: string, label: string, profileId: string | null }`
   - `LogEntrySchema`: `{ t: string, level: string, name: string, msg: string }`
   - `MaintenanceDiagnosticsSchema`: `{ uptimeSeconds: number, memoryRssBytes: number, memoryHeapUsedBytes: number, dbSizeBytes: number, dbReclaimableBytes: number, eventCount: number, usageRecordCount: number, activeChildren: ActiveChildProcess[], recentLogs: LogEntry[] }`
   - `ReclaimResultSchema`: `{ dryRun: boolean, prunedEvents: number, prunedUsageRecords: number, beforeBytes: number, afterBytes: number, reclaimedBytes: number }`
2. Add RPC methods:
   - `"usage.history"`: `{ range: UsageRangeSchema }` → `UsageHistorySchema`
   - `"maintenance.diagnostics"`: `Empty` → `MaintenanceDiagnosticsSchema`
   - `"maintenance.reclaim"`: `{ dryRun: z.boolean().default(false), pruneEventsOlderThanDays: z.number().int().min(1).max(365).default(30) }` → `ReclaimResultSchema`
   - `"maintenance.stopChild"`: `{ kind: z.enum(["thread", "terminal"]), id: id }` → `Ok`

---

## Part B: `apps/server` Implementation

### B.1 SQLite Migration #3 (`apps/server/src/infrastructure/persistence/migrations.ts`)

Append **entry index 2** (`user_version = 3`) to `MIGRATIONS` (NEVER edit entries 0 or 1!):

```sql
CREATE TABLE usage_records (
  id TEXT PRIMARY KEY,
  recorded_at TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  provider_kind TEXT NOT NULL,
  model TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cached_input_tokens INTEGER NOT NULL
);
CREATE INDEX usage_records_by_time ON usage_records (recorded_at);
CREATE INDEX usage_records_by_profile ON usage_records (profile_id, recorded_at);
```

### B.2 Store Extensions (`store.ts`, `sqliteStore.ts`, `sqliteReader.ts`, `sqliteWriter.ts`)

1. Add `UsageRecord` interface to `store.ts` (matching columns above).
2. `StoreReader`:
   - `listUsageRecords(sinceIso: string): UsageRecord[]`
   - `readDbStats(): { sizeBytes: number; reclaimableBytes: number; eventCount: number; usageRecordCount: number }` (using `PRAGMA page_count`, `PRAGMA freelist_count`, `PRAGMA page_size`, `SELECT COUNT(*) FROM events`, `SELECT COUNT(*) FROM usage_records`).
3. `StoreWriter`:
   - `putUsageRecord(record: UsageRecord): void` (`INSERT INTO usage_records ... ON CONFLICT (id) DO UPDATE SET ...`).
   - `pruneUsageRecords(olderThanIso: string): number` (`DELETE FROM usage_records WHERE recorded_at < ?`).
4. `Store`:
   - `vacuum(): void` (runs `VACUUM` outside a transaction; throws `AppError("internal")` if called inside a transaction).

### B.3 Automatic Usage Recording (`threadTurnEvents.ts` + `domain/usage/usageHistoryService.ts`)

1. In `apps/server/src/domain/threads/threadTurnEvents.ts` inside `settleActiveTurn`:
   - Whenever `!outcome.skipPersist` AND `finalTokens !== null`:
     - Inside the existing settlement `unitOfWork.run((tx) => { ... })`, write a `usage_records` row (`id: active.runId`, `recordedAt: now`, `profileId: thread.profileId`, `providerKind`, `model: active.model.model`, `threadId: thread.id`, `runId: active.runId`, `inputTokens`, `outputTokens`, `cachedInputTokens: finalTokens.cachedInput ?? 0`).
2. Create `apps/server/src/domain/usage/usageHistoryService.ts` + `modelPricing.ts`:
   - Default API-equivalent USD per-million-token table for Claude, Codex/GPT, Gemini/Antigravity, and `$0` for `replay`.
   - `getHistory(range)`: computes `sinceIso` from `range` (`24h`, `7d`, `30d`, `90d`), reads `store.listUsageRecords(sinceIso)`, applies `preferences.customPrices[model]` override when present, aggregates `byModel`, `byDay` (`YYYY-MM-DD`), `total*`, `cacheHitRate = totalInput > 0 ? totalCached / totalInput : 0`, and `estimatedCostUsd`.
   - `pruneExpired()`: deletes records older than `preferences.usageRetentionDays`.

### B.4 Maintenance & Diagnostics (`domain/maintenance/maintenanceService.ts` + `lib/logBuffer.ts`)

1. Create `apps/server/src/lib/logBuffer.ts` (`LogRingBuffer`, max 500 parsed `LogEntry` items).
2. In `apps/server/src/index.ts`, configure logging with a tee sink that writes each JSON line to `process.stderr` AND pushes parsed entries into `logBuffer` (already redacted by `logger.ts`!).
3. Add read-only listing helpers:
   - `ThreadService.listActiveSessions(): Array<{ id: string; label: string; profileId: string }>`
   - `TerminalService.listOpenTerminals(): Array<{ id: string; label: string }>`
4. Create `apps/server/src/domain/maintenance/maintenanceService.ts`:
   - `diagnostics()`: combines `process.uptime()`, `process.memoryUsage()`, `store.readDbStats()`, active thread sessions + open terminals, and `logBuffer.recent(100)`.
   - `reclaim({ dryRun, pruneEventsOlderThanDays })`:
     - Computes cutoffs for events and usage retention.
     - If `dryRun`: counts eligible events/usage rows without deleting, returns `{ dryRun: true, ..., reclaimedBytes: stats.reclaimableBytes }`.
     - If `!dryRun`: calls `store.pruneEvents(...)`, `store.transaction((tx) => tx.pruneUsageRecords(...))`, and `store.vacuum()`, returning real `beforeBytes`, `afterBytes`, `reclaimedBytes = Math.max(0, beforeBytes - afterBytes)`.
   - `stopChild({ kind, id })`: calls `threads.interrupt({ threadId: id })` + `threads.closeThreadSession(id)` for `"thread"`, or `terminals.close({ terminalId: id })` for `"terminal"`.
5. Wire `usage` and `maintenance` into `RpcRouter` and `apps/server/src/index.ts`. Apply `performanceProfile` to quota poll cadence (`performance: 30_000`, `balanced: 60_000`, `battery: 180_000`).

---

## Part C: `apps/web` & `apps/desktop` Implementation

### C.1 Editable Keybindings Engine (`apps/web/src/lib/keybindings.ts` + `useCommandShortcut.ts`)

1. Create `apps/web/src/lib/keybindings.ts` defining the central command catalog (`DEFAULT_KEYBINDINGS`):
   - `palette.open` → `"Mod+K"` (global)
   - `sidebar.toggle` → `"Mod+B"` (`!terminalFocus`)
   - `panel.toggle` → `"Mod+Shift+D"`
   - `chat.new` → `newThreadBinding()` (`"Mod+N"` desktop / `"Mod+Alt+N"` web)
   - `team.new` → `"Mod+Shift+N"`
   - `settings.open` → `"Mod+,"`
   - `usage.open` → `"Mod+U"` (`!terminalFocus && !editableFocus`)
   - `chat.find` → `"Mod+F"` (`!terminalFocus && !previewFocus`)
   - `thread.undo` → `"Mod+Z"` (`!editableFocus`)
   - `thread.stop` → `null` (unbound by default; user can bind!)
   - `navigation.back` → `"Mod+["` (`!editableFocus`)
   - `navigation.forward` → `"Mod+]"` (`!editableFocus`)
   - `theme.cycle` → `"Mod+Alt+Shift+A"`
   - `focus.nextRegion` → desktop `"F6"` / web `"Mod+F6"`
   - `focus.prevRegion` → desktop `"Shift+F6"` / web `"Mod+Shift+F6"`
2. Implement a pure `when` expression evaluator (`evaluateWhen(expr: string, ctx: KeybindingContext): boolean`) supporting `!`, `&&`, `||`, parentheses, and the documented context keys (`terminalFocus`, `terminalOpen`, `previewFocus`, `previewOpen`, `rightPanelOpen`, `usagePageOpen`, `composerFocus`, `turnRunning`, `composerEmpty`, `editableFocus`, `isWeb`, `isDesktop`; unknown keys evaluate to `false`).
3. Create `useCommandShortcut(commandId, handler, options)` that resolves the active combo from `preferences.keybindings[commandId]` (if key exists: `null` means disabled/unbound, string overrides default; if key absent: use `DEFAULT_KEYBINDINGS`), checks `evaluateWhen`, and binds via `useShortcut`.
4. Migrate existing hardcoded shortcuts in `App.tsx` and `AppShell.tsx` to `useCommandShortcut`.
5. Add **Keybindings** section to `SettingsView.tsx` (`KeybindingsSection.tsx`): table of all commands showing label, `when` condition, current `<Kbd>`, `"Record shortcut"` key-capture button, `"Unbind"`, `"Reset"`, and duplicate-binding conflict warning — persisted via `preferences.update({ keybindings })`.

### C.2 Usage Page (`/usage`) & `/usage-limits` Slash Command

1. Add `{ name: "usage" }` route to `routes.ts` (`/usage`), `RouteContent.tsx` (`fillsOutlet` returns `true`), `AppShell.tsx`, `Sidebar.tsx` (clickable Usage header or link `"Usage"` with `Mod+U`), and `CommandPalette` actions.
2. Create `apps/web/src/features/usage/UsageView.tsx` + `Usage.css`:
   - Keyboard shortcuts on `/usage`: `C` (Cost), `T` (Tokens), `L` (Limits), `Mod+Shift+1` (`24h`), `Mod+Shift+2` (`7d`), `Mod+Shift+3` (`30d`), `Mod+Shift+4` (`90d`), `Esc` (navigate back).
   - Calls `"usage.history"` for the selected range; shows KPI summary cards (Estimated cost, Input/Output tokens, Cache hit rate, Total turns), daily breakdown bar chart (plain CSS/SVG using `tokens.css`), per-model table with inline `"Edit price"` modal saving `preferences.customPrices`, and the `Limits` tab showing all provider `UsageMeters` windows with `"Refresh all"` button.
3. Add `/usage-limits` to `SLASH_COMMANDS` in `composerMenus.ts` and handle it in `Composer.tsx`: displays an inline status notice/toast with the active thread's provider quota windows without running the agent.

### C.3 Maintenance, About Licenses, and Remaining Preferences

1. Expand `SettingsView.tsx` navigation with:
   - **Keybindings** (`KeybindingsSection.tsx`)
   - **Maintenance** (`MaintenanceSection.tsx`): Performance profile segmented control (`Balanced` / `Performance` / `Battery`), Diagnostics card (DB size, reclaimable space, event count, uptime, memory) with `"Dry run"` and `"Reclaim space"` buttons, Active child processes list with `"Stop"` button, and collapsible Recent Server Logs list.
   - **About** (`AboutSection.tsx`): Chorus version + bundled open-source dependency license viewer (React, Vite, Shiki, xterm.js, Zod, ws, node-pty, Electron — static curated MIT/Apache/BSD attributions).
2. Expand `PreferencesSection.tsx` with the new controls:
   - Tool-call display mode (`Show all`, `Hide successful`, `Hide all`, `Zen`)
   - Screen-reader announcements (`Status only`, `Status and messages`, `Everything`)
   - Window title status prefix `<Switch>`
   - Default diff layout (`Unified` / `Split`), Hide whitespace `<Switch>`, Colorblind diff palette `<Switch>`
   - Panel animation duration slider/number (`0`–`400` ms)
   - Sidebar toggles (`Working section`, `Boring sidebar`) and Auto-settle days (`0`–`365`) + `"Keep threads with a PR"` `<Switch>`
   - Usage retention days (`1`–`365`)

### C.4 Activity Modes, Accessibility Polish, Find-in-Thread & Vite Chunk Splitting

1. **Tool-call display modes (`RunBlock.tsx` / `TranscriptItem.tsx`):**
   - `"all"`: current behavior.
   - `"hide_successful"`: hide `tool_call`/`command`/`file_change` items whose `status === "completed"`.
   - `"hide_all"`: hide all `tool_call`/`command`/`file_change` items.
   - `"zen"`: hide all tools AND intermediate assistant messages inside a run (keeping only the final assistant message and open requests/errors).
2. **Screen-reader announcements (`ThreadView.tsx`):**
   - Respect `preferences.announcements` in the `.sr-only[aria-live="polite"]` region:
     - `"status"`: announce turn started/completed/failed/approval opened.
     - `"status_and_messages"`: also announce completed `assistant_message` text.
     - `"everything"`: also announce tool completions.
     - **HARD RULE:** NEVER announce `reasoning` items in any mode!
3. **Window title status prefix (`AppShell.tsx`):**
   - When `preferences.windowTitlePrefix` is true and any thread is `"waiting"` (or selected thread is running/waiting): prefix `document.title` with `"[Needs approval] "` or `"[Working] "`.
4. **Workspace region focus cycling (`AppShell.tsx`):**
   - Bind `focus.nextRegion` / `focus.prevRegion` to cycle focus across visible landmark regions (`#chorus-sidebar`, `#main-content`, `#chorus-panel`).
   - Bind `navigation.back` (`Mod+[`) → `history.back()` and `navigation.forward` (`Mod+]`) → `history.forward()`.
5. **Find in current thread (`ThreadView.tsx`):**
   - Bind `chat.find` (`Mod+F`) to open a compact floating find bar at the top of the thread transcript; highlights/counts matching runs/messages, `Enter` / `Shift+Enter` steps to next/prev match and scrolls it into view, `Esc` closes and restores focus.
6. **Colorblind diff palette & Panel motion duration (`tokens.css`, `Diff.css`, `PreferencesProvider.tsx`):**
   - Apply `document.documentElement.dataset.colorblindDiff = String(prefs.colorblindDiff)` (in `Diff.css`: under `:root[data-colorblind-diff="true"]`, remap `--diff-add-*` to high-contrast blue tones and `--diff-del-*` to orange/amber tones for both dark and light themes).
   - Apply `document.documentElement.style.setProperty("--panel-motion-ms", `${prefs.panelMotionMs}ms`)` (overridden to `0.01ms` under `@media (prefers-reduced-motion: reduce)`).
7. **Vite chunk splitting (`apps/web/vite.config.ts`):**
   - Add `build.rollupOptions.output.manualChunks` separating `shiki` (highlighter + languages), `@xterm` (terminal), `react` (`react` + `react-dom`), and `@chorus/core` + `zod` so **zero** built JS chunks trigger Vite's >500 kB size warning!

---

## Part D: Tests, Final Closeout & Acceptance Criteria

### Required Automated Tests

1. **Core unit tests:**
   - `preferences.test.ts`: decodes legacy `Preferences` JSON from `35b893a` (containing only the original 8 fields) and fills every new default cleanly.
2. **Server unit & integration tests (`apps/server/tests/integration/maintenance/usageAndMaintenance.test.ts`):**
   - Boots `createChorusApp()`.
   - **Test 1 (usage recording & history):** Run two Replay turns reporting token usage; call `"usage.history"` (`24h`), verify turn count, token sums, cache hit rate, and custom price override calculation.
   - **Test 2 (maintenance diagnostics & reclaim):** Call `"maintenance.diagnostics"`, verify DB size > 0, event count > 0, recent logs array; call `"maintenance.reclaim"` with `dryRun: true` then `dryRun: false`, verify `VACUUM` completes without error; open a terminal, verify it appears in `activeChildren`, call `"maintenance.stopChild"`, verify it disappears.
3. **Web unit tests:**
   - `keybindings.test.ts`: tests `evaluateWhen` (`!`, `&&`, `||`, parentheses, unknown keys → `false`) and custom binding override/unbind resolution.
   - `TranscriptItem.test.tsx` / `RunBlock.test.tsx`: tests `toolDisplay` modes (`hide_successful`, `hide_all`, `zen`) and verifies `reasoning` is NEVER emitted to `aria-live`.
4. **Playwright E2E test (`apps/web/tests/e2e/preferencesAndUsage.spec.ts`):**
   - **Keybinding persistence:** Open `/settings/keybindings`, rebind `"Open Usage"` from `Mod+U` to `Mod+Shift+U`, reload the page, press `Mod+Shift+U`, and verify navigation to `/usage`!
   - **Usage keyboard operation:** On `/usage`, press `T` (Tokens), `L` (Limits), `C` (Cost), `Mod+Shift+2` (`7d`), and `Esc` to return.
   - **Find-in-thread & Maintenance:** Open a Replay thread with messages, press `Mod+F`, type a search term, step matches with `Enter`, close with `Esc`; open `/settings/maintenance`, verify diagnostics load, click `"Dry run"` and `"Reclaim space"`.
   - **Accessibility & Tool display:** Switch tool display to `"Hide all"` in Preferences, verify tool rows hide in transcript, toggle `"Colorblind diff palette"` and verify `data-colorblind-diff="true"` on `<html>`.

### Final Verification Gate (Two Consecutive Clean Windows Rounds)

Run the full closeout procedure from [00-orchestrator-guide.md](00-orchestrator-guide.md) §5:

1. Write ADRs 012, 013, 014.
2. Update `docs/superpowers/plans/2026-12-06-chorus.md`, `README.md`, and `HUMAN_WORK_LIST.md`.
3. Run **two consecutive rounds** on Windows:
   ```powershell
   pnpm run build
   pnpm run lint
   pnpm run test
   pnpm --filter @chorus/web run test:e2e
   pnpm --filter @chorus/desktop run test:smoke
   ```
   Verify zero Vite >500 kB chunk warnings, zero skipped regression tests (other than the 3 opt-in live provider tests), and 100% green Chromium + Electron suites in both rounds.

### Lead Review Focus Points

- Verify Migration #3 is at index 2 (`MIGRATIONS[2]`) and entries 0 & 1 are untouched.
- Verify legacy `Preferences` JSON (with only the original 8 fields) parses cleanly without throwing.
- Verify `reasoning` items are NEVER spoken in `aria-live` under `"everything"` announcement mode.
- Verify `logBuffer` only stores already-redacted log lines from `logger.ts` (never raw secrets/tokens).
- Verify `VACUUM` runs outside transactions and never leaves SQLite locked.
- Verify `pnpm run build` produces zero chunks over 500 kB.
