# Usage polish and efficiency Implementation Plan

**Status:** shipped in 0.2.6 on 2026-12-11 (PR #5). The next and last plan is 2026-12-11-final-release-0.2.7.md.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the clipped Usage page and its dollar figures, stop re-sending unchanged provider status, make the Chief's team suggestion respect usage limits and actually drive team runs, and measure two further efficiency ideas.

**Architecture:** Small, independent changes on top of branch `fix/usage-earlier-history` (version 0.2.4, unpushed). Wave 1 ships in 0.2.4; wave 2 ships as 0.2.5; two tasks are measurements that produce a report and no product code; wave 3 ships as 0.2.6 and lowers the memory the app and its agents hold. Pure logic stays in `domain/` or `packages/core`, I/O in `infrastructure/`, UI in `apps/web/src/features/<name>/`.

**Tech Stack:** TypeScript strict, pnpm workspace (`@chorus/core`, `@chorus/server`, `@chorus/web`, `@chorus/tui`), Vitest, Playwright, React 19, plain CSS with the v2 tokens.

**Spec:** The owner-approved list of 2026-12-10 (reproduced in the tasks). Background: `docs/adr/028-grokbot-layers-do-real-work.md`, `docs/adr/030-claude-earlier-history-in-usage.md`, `docs/adr/031-opencode-and-codex-in-usage.md`.

## Global Constraints

- First command in a worker's worktree: `git merge --ff-only fix/usage-earlier-history` (worktrees are cut from `main`), then `pnpm install --frozen-lockfile` and `pnpm --filter @chorus/core build`.
- Read the repo `CLAUDE.md` first. It is authoritative: `@/` alias, no `../`, no barrels, no `any`, no `utils.ts`, colocated tests, environment reads only in `config.ts`.
- Web design law: `docs/design/v2/LEDGER.md` and `apps/web/src/ui/tokens.css`. No new colours or fonts. Global class names are unique per folder (`apps/web/src/ui/styleOwnership.test.ts`). Sentence case, no exclamation marks, zero and empty values hidden.
- A hook ("Fact-Forcing Gate") denies the first Bash command and the first edit or creation of every file until you state, in a short message, who imports the file, the API it affects, any data shapes and the instruction verbatim. Answer, then repeat the same call. Never bypass it with a script.
- Tests: targeted files only, with `--maxWorkers=2` (the machine kills long jobs under memory pressure). A web test that hits the 5 s timeout is re-run alone before any conclusion. Never raise a timeout. Never delete, skip or weaken a test; updating an assertion because the requested behaviour changed is fine and is said in the report.
- Never touch `%APPDATA%\chorus`. Real-data checks boot the built server on a temp data dir (pattern: `scripts/check-usage-totals.mjs`).
- A layout change is verified by LOOKING at a screenshot, at 1440, 1024 and 390 px wide, light and dark. Page text alone is not proof (a clipped page reads fine as text).
- Only Task 5 may change `packages/core`. Any other need for a core change is reported, not made.
- Commit small on the worktree branch, do not push. Report: files changed, each command with its result, what is unverified, anything flagged.

## Review Focus

1. A 390 px wide window with two long coverage notes on the Usage page: no horizontal scroll, nothing cut off. Test in Task 1.
2. A tool whose quota read throws or returns no windows: no event storm, the last quota is kept. Test in Task 4.
3. A model with a custom price that also gets a built-in price here: the custom price wins. Test in Task 2.
4. A `stats-cache.json` with no `totalSessions`, or one lower than what Uriel holds: the session count never goes down. Test in Task 3.
5. Every connected tool over its usage limit, or no tool reporting a quota: the Chief still suggests a team. Test in Task 5.

---

# Wave 1 (ships in 0.2.4)

Worker P does Tasks 1 to 3 in order (same files). Worker Q does Task 4. Worker R does Task 5.

### Task 1: The Usage page is never wider than its column

Observed on real data, range All, 1440 px: the page content is wider than the main column, so its left edge is cut off (the token total reads "ns"). The cause is not diagnosed.

**Files:**

- Modify: `apps/web/src/features/usage/Usage.css`, possibly `apps/web/src/features/usage/UsageView.tsx`
- Modify: `apps/web/src/features/demo/demoUsage.ts` (only if needed to reproduce)
- Create: `apps/web/tests/e2e/usageLayout.spec.ts`

- [ ] **Step 1: Write the failing check.** In `usageLayout.spec.ts`, for viewports 1440x900, 1024x768 and 390x844, open `/usage?demo`, click each range (Today, 7 days, 30 days, 90 days, All) and assert `document.documentElement.scrollWidth <= window.innerWidth` and, for the page's own scroll wrapper, `scrollWidth <= clientWidth`. Test names: `"the usage page fits its column in every range at 1440 px"` and the same for 1024 and 390.
- [ ] **Step 2: Make it fail for the real reason.** Run `pnpm --filter @chorus/web exec playwright test usageLayout`. If it passes, the demo does not reproduce the bug: make the demo's All range carry at least 100 days, three tools, and a coverage note of 200 characters on two tools, until the check fails at 1440. Report which element is too wide (find it by comparing `scrollWidth` and `clientWidth` down the tree).
- [ ] **Step 3: Fix the cause in CSS.** Likely candidates: a grid or flex child without `min-width: 0`, the day chart forcing its width, the chip row not wrapping. The day chart may scroll inside its own card; the page must not.
- [ ] **Step 4: Verify.** The spec passes at all three widths. Take screenshots of All and 7 days at 1440, 1024 and 390, light and dark, and look at them. Then run the real-data check: build the server, run `node C:\Users\user\AppData\Local\Temp\claude\s\355054497602\scratchpad\live-check.mjs "<repo>" "<outDir>" 4440` and look at `10-usage-all-time.png`.
- [ ] **Step 5: Commit** `fix(usage): the page fits its column in every range`.

### Task 2: Honest dollar figures

A row whose tokens are mostly "totals only" shows a dollar value that prices a small part: `gpt-6.1-sol` 3,166,335,840 tokens next to $24.05; Codex 5,804,475,601 next to $88.77. `claude-fable-5` and `claude-fable-5-2` (3.56b tokens) have no built-in price.

**Files:**

- Modify: `apps/web/src/features/usage/usageModel.ts`, `usageModel.test.ts`, `UsageView.tsx`, `UsageView.test.tsx`, `Usage.css`
- Modify: `apps/server/src/domain/usage/modelPricing.ts`, `modelPricing.test.ts`

**Interfaces (produced, in `usageModel.ts`):**

- `unsplitTokens(amounts: UsageAmounts): number` = `max(0, totalTokens - (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens))`
- `partialValueNote(amounts: UsageAmounts): string | null` = null when `valueUsd` is null or `unsplitTokens` is 0; otherwise `"for 117m of 3.17b tokens"` (priced tokens, then the total, in the page's compact format with three significant digits).

- [ ] **Step 1: Failing tests** in `usageModel.test.ts`: `unsplitTokens` of `{input 10, output 5, cacheRead 100, cacheWrite 2, total 3117}` is 3000; `partialValueNote` of amounts with total 3,166,335,840, kinds summing to 117,030,774 and `valueUsd` 24.05 is `"for 117m of 3.17b tokens"`; null when the kinds sum to the total; null when `valueUsd` is null.
- [ ] **Step 2: Implement** both functions; add the note as a second, dim line under the dollar value on tool rows, model rows and project rows (`UsageView.tsx`), and a component test that the Codex row shows `$88.77` and `for 462m of 5.80b tokens`.
- [ ] **Step 3: Fable prices.** Load the `claude-api` skill and take the published per-million prices (input, output, cache read, cache write) for Claude Fable 5 and Fable 5.2 from it. Add both families to the built-in table in `modelPricing.ts` the way the Opus and Sonnet families are written. If the published price cannot be confirmed, add nothing and say so in the report. Tests: one million input plus one million output tokens of `claude-fable-5-2` are valued at exactly `inputPerMillion + outputPerMillion` of the new entry; a custom price for `claude-fable-5-2` still wins; `unpricedModels` no longer lists either model.
- [ ] **Step 4: Verify** `pnpm --filter @chorus/web exec vitest run src/features/usage --maxWorkers=2` and `pnpm --filter @chorus/server exec vitest run src/domain/usage --maxWorkers=2`, then `node scripts/check-usage-totals.mjs` (exit 0; prices do not change token counts).
- [ ] **Step 5: Commit** `feat(usage): say when a dollar value prices only part of a row; price the Fable models`.

### Task 3: Three small touches on the Usage page

**Files:**

- Modify: `apps/web/src/features/usage/usageModel.ts`, `usageModel.test.ts`
- Modify: `apps/server/src/domain/usage/claudeLifetime.ts`, `apps/server/src/infrastructure/usage/claudeStatsCacheReader.ts` and its test, `apps/server/src/domain/usage/usageSummary.ts` (or `usageAssembly.ts`), `usageSummaryLifetime.test.ts`

- [ ] **Step 1: Hide a zero share.** In `toolRows`, a tool with a share of 0 gets `sub` without the share (`"50 sessions"`) and `share: null`; in the hero chips the "0% through Uriel" chip is left out when `viaChorus.totalTokens` is 0. Tests: sub is exactly `"50 sessions"`; a 12% share still reads `"12% through Uriel · 50 sessions"`.
- [ ] **Step 2: Show the coverage note once.** `coverageLine` never appends the note for a tool whose row already shows it (`hasShare(detail)` true). Test: for Claude Code with `daily_summary`, since `2026-05-19` and a note, the line is exactly `"Claude Code: its own totals for the older days, records since May 19."`. The existing test that expects the note in this line is updated (requested behaviour change).
- [ ] **Step 3: Claude Code's session count.** Add `totalSessions: number | null` to `ClaudeLifetime`, read from `totalSessions` in `stats-cache.json` (missing or not a number gives null). In range "all" only: Claude Code sessions = `max(stored, totalSessions + n)` where `n` is the number of stored Claude Code sessions whose earliest row falls on or after `computedThrough` (local day). `totals.sessions` moves by the same difference. Tests: lifetime 149, 50 stored of which 4 begin on or after `computedThrough` gives 153; `totalSessions: null` leaves 50; lifetime 20 with 50 stored leaves 50; range `30d` is unchanged.
- [ ] **Step 4: Verify** the usage tests of both packages and `node scripts/check-usage-totals.mjs` (exit 0).
- [ ] **Step 5: Commit** `feat(usage): hide a zero share, show the coverage note once, count Claude Code's earlier sessions`.

### Task 4: Provider status is sent only when it changed; Layers wording

Today every quota poll (each minute per tool by default) appends and broadcasts a `provider.upserted` event with the tool's full entry, model list included, even when nothing changed (`runRefreshQuota` and `emitUpserted` in `providerRegistry.ts`). OpenCode's entry is about 55 kB.

**Files:**

- Modify: `apps/server/src/domain/providers/providerRegistry.ts`, `providerRegistry.test.ts`
- Modify: `apps/server/src/domain/orchestration/topologySnapshot.ts`, `orchestrationService.test.ts`
- Modify: `apps/web/src/features/demo/demoLayers.ts` and the Layers tests that quote the old wording; TUI tests if they quote it

**Interfaces (in `providerRegistry.ts`):**

- `export const QUOTA_HEARTBEAT_MS = 10 * 60_000`
- private `hasSameWindows(a: UsageSnapshot, b: UsageSnapshot): boolean`: same windows by `id`, `label`, `usedPercent`, `resetsAt` and `pool`; `readAt` and `source` are ignored.

- [ ] **Step 1: Measure before.** Boot the built server on a temp data dir for 200 s (pattern: `C:\Users\user\AppData\Local\Temp\claude\s\355054497602\scratchpad\measure-startup.mjs`), subscribe to the shell topic and record the count and bytes of `provider.upserted` events after the first 60 s. Keep the numbers for the report.
- [ ] **Step 2: Failing tests** in `providerRegistry.test.ts` (use the existing rig and fake adapter): three `refreshQuota` calls with the same windows append exactly one `provider.upserted` event; a changed `usedPercent` appends another; `readQuota` returning null appends none; `readQuota` throwing appends none and keeps the last quota on `getEntry`; an unchanged quota is appended again once `QUOTA_HEARTBEAT_MS` has passed (fake timers); `recordLiveQuota` twice with the same windows appends one.
- [ ] **Step 3: Implement.** In `runRefreshQuota` and `recordLiveQuota`: store the new snapshot always (so `readAt` stays fresh for the next snapshot), emit and call `notifyQuotaUpdated` only when there was no quota before, the windows differ, or the last emit for that profile is older than `QUOTA_HEARTBEAT_MS`. A null quota emits nothing. `runProbe` and `saveProfile` are unchanged. The RPC still returns the entry.
- [ ] **Step 4: Layers wording.** In `topologySnapshot.ts` add a local `countOf(n: number, noun: string): string` (`"1 team run"`, `"0 workflows"`) and use it: chief `"1 team run, 0 workflows, 1 handoff"`, specialist `"1 active task, 1 handoff"`, runtime `"1 running thread, 1 worktree"`, connector `"3 of 5 connectors ready"`. Update the tests and the demo strings that quote the old `(s)` wording to these exact strings.
- [ ] **Step 5: Verify and measure after.** `pnpm --filter @chorus/server exec vitest run src/domain/providers src/domain/orchestration tests/integration/api --maxWorkers=2`, the web Layers tests, the TUI tests, then repeat Step 1 and report both rows (events and bytes).
- [ ] **Step 6: Commit** `perf(server): send a provider's status only when it changed` and `fix(layers): plain plurals`.

### Task 5: The Chief leaves out a tool that is at its usage limit

On the owner's PC the suggestion seats GPT-6.2-Sol on Codex as reviewer while Codex's Weekly window is at 100%.

**Files:**

- Modify: `packages/core/src/orchestration/recommendGroup.ts`, `recommendGroup.test.ts`
- Modify: `apps/web/src/features/layers/TeamSuggestion.test.tsx`

**Interfaces:** `RecommendInput` gains `cutoffPercent?: number` (default 85, the default of `GroupPolicySchema.usageCutoffPercent`). Nothing else changes shape.

Rules: a candidate is spent when its provider's `quota.windows` holds a window with `usedPercent >= cutoffPercent` whose `pool` is null or equals the model's `quotaPool`. Spent candidates are removed before any seat is filled, if at least one candidate is left. Each provider that lost candidates adds one note, using its worst window: `"Codex is at 100% of its Weekly window, so it is left out."` If every candidate is spent, none is removed and the note is `"Every connected tool is at its usage limit, so the team will wait for a reset."`

- [ ] **Step 1: Failing tests** in `recommendGroup.test.ts`: Claude, Codex (window `Weekly` 100, pool null) and Antigravity gives no seat on Codex and the exact Codex note above; a window with pool `gemini` at 93 spends only that provider's models whose `quotaPool` is `gemini`; all providers spent still returns a group with the "Every connected tool" note; 84 is not spent and 85 is; `quota: null` everywhere gives the same group as today (the existing tests pass unchanged).
- [ ] **Step 2: Implement** in `candidatesOf` or right after the candidates are built.
- [ ] **Step 3: Web test.** `TeamSuggestion.test.tsx`: with Codex over the limit, the "Why" list shows the Codex note and no row has Codex.
- [ ] **Step 4: Verify** `pnpm --filter @chorus/core test`, `pnpm --filter @chorus/core build`, `pnpm --filter @chorus/web exec vitest run src/features/layers --maxWorkers=2`.
- [ ] **Step 5: Commit** `feat(core): the Chief leaves out a tool that is at its usage limit`.

---

# Wave 2 (0.2.5, after 0.2.4 ships)

Workers S, T and U take Tasks 6, 7 and 8. Start from the released `main`.

### Task 6: New team run uses the chosen team

"Use this team" saves a group and makes it the default, but `NewTeamRunDialog.tsx` never reads groups, so the suggestion changes nothing for team runs.

**Files:**

- Create: `apps/web/src/features/shell/creation/teamChoices.ts`, `teamChoices.test.ts`
- Modify: `apps/web/src/features/shell/creation/NewTeamRunDialog.tsx` and its test, `apps/web/src/features/layers/TeamSuggestion.tsx` and its test, `README.md`, `docs/adr/022-groups.md`

**Interfaces (in `teamChoices.ts`):**

- `interface TeamChoice { id: string; label: string; group: Group | null; reason: string | null }` (`group: null` is "Team defaults", today's routing table)
- `teamChoices(preferences: Preferences, providers: readonly ProviderEntry[]): TeamChoice[]`: the default group first, the other groups in saved order, "Team defaults" last; `reason` is `describeGroup(group, providers).teamReason`.
- `initialTeamChoice(choices: readonly TeamChoice[]): TeamChoice`: the first choice with a group and no reason, otherwise "Team defaults".
- `teamOptionsFor(choice: TeamChoice, defaults: TeamOptions): TeamOptions`: for a group, `{ ...compileGroup(group), checkCommand: defaults.checkCommand }`; for "Team defaults", `defaults` unchanged.

- [ ] **Step 1: Failing unit tests** for the three functions (order, the reason text, the initial choice with a default group that cannot run, options deep-equal to `compileGroup(group)` plus the check command).
- [ ] **Step 2: Implement** `teamChoices.ts`.
- [ ] **Step 3: Dialog.** Add a "Team" select above the goal. A choice with a reason shows the reason and disables Start. The `teams.create` call sends `teamOptionsFor(choice, defaults)`. Tests: the default group is preselected; the reason is shown and Start is disabled; the request's options equal `compileGroup(group)` with the check command; "Team defaults" sends exactly what it sends today (existing assertions unchanged).
- [ ] **Step 4: Layers card.** Next to "In use" add "Start a team run", which opens the same dialog the sidebar's "New team run" opens (read how the sidebar opens it and reuse that path).
- [ ] **Step 5: Docs.** Replace "team runs do not use groups yet" in `README.md` and amend `docs/adr/022-groups.md`.
- [ ] **Step 6: Verify** the shell, layers and app tests with `--maxWorkers=2`, `tsc`, eslint, `styleOwnership.test.ts`, and a demo-mode screenshot of the dialog that you look at. **Commit** `feat(team): a team run uses the chosen team`.

### Task 7: The model picker in Settings

The "Conductor" select in Team defaults and the "Model for ..." selects in the routing table are plain lists of about 494 models.

**Files:**

- Modify: the Team defaults and routing table components under `apps/web/src/features/settings/` (find them by the labels "Conductor" and "Model for") and their tests
- Reuse: `apps/web/src/features/models/ModelPicker.tsx` (read its props first)

- [ ] **Step 1:** Write tests that open the picker, type a search, pick a model and assert the same `preferences.update` patch the select produces today.
- [ ] **Step 2:** Replace each select with `ModelPicker`, keeping labels and help text. Existing tests are updated for the new control; their patch assertions do not change.
- [ ] **Step 3:** Verify the settings tests, `tsc`, eslint, `styleOwnership.test.ts`, and demo-mode screenshots of both places (looked at, light and dark). **Commit** `feat(settings): the model picker in team defaults and routing`.

### Task 8: Cached share on the Usage page

**Files:** `apps/web/src/features/usage/usageModel.ts`, `usageModel.test.ts`, `UsageView.tsx`, `UsageView.test.tsx`

**Interface:** `cachedShare(amounts: UsageAmounts): number | null` = `cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens)`, null when the divisor is 0.

- [ ] **Step 1:** Tests: input 340, cache read 7518, cache write 23 gives 0.9539...; all zero gives null; a totals-only row gives null.
- [ ] **Step 2:** Tool rows get `"95% cached"` after the sessions; the hero gets a chip `"95% of input cached"`; both are hidden when null.
- [ ] **Step 3:** Verify the usage tests and a looked-at screenshot. **Commit** `feat(usage): show how much input came from cache`.

---

# Measurements (a report each, no product code)

### Task 9: What a lean team agent saves

Team workers, reviewers and judges start with the owner's full hooks, plugins and skills; `profile.lean` exists per tool but team runs do not set it.

- [ ] Find where `lean` is consumed (`grep -rn "lean" apps/server/src/infrastructure/providers`).
- [ ] On Claude Code with the cheapest model, run the same first turn ("Reply with exactly OK.") three times with `lean: false` and three times with `lean: true`, each in a fresh temp folder, through the built server (`apps/server/tests/smoke/provider.mjs` shows how).
- [ ] Read the input, cache write and cache read tokens of each turn from the tool's own records and report a table with the six rows and the two averages, plus what lean removes that a team agent needs (the team bridge MCP must still work: check it).
- [ ] Recommend on, off or optional for team agents, with the numbers. Change no product code.

### Task 10: Can cost per passed task be computed

- [ ] Trace a team task to its tokens: `TeamTask.workerThreadIds`, the thread's native session id, `ProviderSessionLedger` in `apps/server/src/domain/usage/usageSummaryService.ts`, and `external_usage.session_id`.
- [ ] Report whether the join is exact for Claude Code, Codex and OpenCode, what is lost when a tool deletes its records, and the signature of a pure function that would return, per model, tasks passed, tokens and dollars per passed task. Change no product code.

---

# Wave 3 (0.2.6, after 0.2.5 ships): memory

One worker at a time, each starting from the branch with the previous worker's work merged: V does Tasks 11, 12, 13 and 16 in order, then W does Task 14, then X does Task 15. Start from the released `main`.

## What was measured, and the model

Private bytes on the owner's PC (16 GB, 4.8 GB free) on 2026-12-11:

| What                                                                                     | Memory           |
| ---------------------------------------------------------------------------------------- | ---------------- |
| Uriel idle: shell 4 MB, Node server 94 MB, WebView2's six processes 261 MB, conhost 1 MB | about 360 MB     |
| One Claude Code process (two of the owner's own sessions, the process alone)             | 884 and 1,099 MB |
| One OpenCode process (two of the owner's own sessions, the process alone)                | 712 and 1,030 MB |

`RAM = 360 MB + the live agent processes + short spikes`. One agent holds about three times what the whole app holds, so the number of live agent processes decides the total. Read from the code, the app keeps more of them alive than it needs:

1. **A thread's process outlives its turn.** After a turn the session stays on `runtime.session` for reuse (`canReuseSession` in `threadSessionRunner.ts`). It is closed only when the thread is archived, deleted, moved, fails, or is settled after `autoSettleDays` (default 7, `threadLifecycleSweep.ts`). Every thread used since the app started holds a process.
2. **A team worker's process outlives its work.** `teamWorkerRunner.ts` sets the task to `awaiting_review`, gives its slot back (`pool.decrement("workers", ...)`) and returns; the thread is closed only after the merge (`teamReviewMergeRunner.ts`). `maxParallel` counts running turns only (`createSessionBudget` in `packages/core/src/team/scheduling/sessionBudget.ts`), so a run can hold `1 conductor + maxParallel + the tasks waiting between work and merge`.
3. **Every quota poll starts a process.** `claudeAdapter.readQuota` starts `claude` and `codexAdapter.readQuota` starts `codex app-server`, for every enabled tool, every 60 s (`QUOTA_POLL_INTERVAL_MS` in `index.ts`): 1,440 process starts a day per tool, with the window hidden or not.
4. **The hidden window keeps its memory.** Closing to the tray only calls `window.hide()` (`window.rs`).

Worked example (a model, not a measurement; every agent Claude Code at 1.0 GB): five threads used during a day plus a six-task team run at `maxParallel` 3 can hold up to 5 + (1 + 3 + 5) = 14 processes, about 14 GB. With Tasks 12 and 13 the same day holds the threads used in the last ten minutes plus 1 + 3: about 5 to 6 GB.

Not measured: the helper processes a Claude Code agent starts for the owner's plugins and MCP servers, the size and duration of one quota read, Codex's footprint, and what the hidden window gives back. Task 11 and the measuring steps below supply them. Every expected saving in this wave is a model until its step has measured it.

Checked and left alone:

- The web UI drops a thread's or a team's data 30 s after its last view closes (`IDLE_RETENTION_MS` in `createTopicStore.ts`).
- The usage scan streams transcript files (`jsonlTail.ts`); it does not load them whole.
- `sqliteStore.ts` sets no `cache_size`, so SQLite's default applies (about 2 MB).
- V8 flags for the server (`server.rs` passes none): the server's 94 MB is not profiled, and a heap cap turns a slow leak into a crash. No flag is added blind.
- WebView2 browser flags (`--disable-gpu`, `--in-process-gpu`): the GPU process holds 137 MB, but both flags trade away smooth drawing or crash isolation and need trials on the installed app. Not now.
- Suspending the hidden WebView (`TrySuspend`): a frozen page stops reading its socket while the server keeps sending. Not now.
- `usageSummaryService.ts` loads every stored row for each summary (`listExternalUsage(null)`): short-lived, size unmeasured, and the totals were verified in 0.2.4. Measure before touching.

## Wave 3 rules (on top of the Global Constraints)

- No task in this wave changes `packages/core`.
- A measurement starts one heavy process at a time, only when `os.freemem()` is at least 3 GB, and ends by killing the process tree it started, by pid. Never stop a process you did not start: the owner's own Claude Code, OpenCode and Uriel are running on this PC.
- A new method on `ThreadServicePort` or `ProviderRegistryPort` is added to every fake of that port in the tests.

## Review Focus (wave 3)

1. A thread waiting on an approval, or holding a background task, is never put to rest. Test in Task 12.
2. A tool that cannot resume is never put to rest (it would lose its context). Test in Task 12.
3. A review sends work back to a rested worker: the fix turn reaches the same thread and the run still merges. Test in Task 13.
4. A tool whose quota read fails or returns nothing is not asked again every tick, and the "Quota" button still reads at once. Test in Task 14.
5. Free memory is under the reserve and no agent is open: the run still starts one agent. Test in Task 16.

### Task 11: What a live agent costs (a report and one script)

**Files:**

- Create: `scripts/measure-process-tree.mjs`

**Interface:** `node scripts/measure-process-tree.mjs <pid>` prints one JSON line for the process and all its descendants: `{ "pid": 123, "processes": 4, "privateMb": 1210, "workingSetMb": 640, "byName": { "claude.exe": { "count": 1, "privateMb": 990 } } }`. It runs `powershell -NoProfile -Command` once to read `ProcessId`, `ParentProcessId`, `Name`, `PrivatePageCount` and `WorkingSetSize` from `Get-CimInstance Win32_Process`, and walks `ParentProcessId` from the given pid. A pid that is not running prints a message and exits 1.

- [ ] **Step 1:** Write the script. Check it on its own `process.pid` (`processes` at least 1, `privateMb` above 0) and on a pid that does not exist (exit 1).
- [ ] **Step 2: Each tool at rest, one at a time.** Start the CLI directly with the arguments Uriel uses, in a fresh empty temp folder, with stdin kept open and no prompt sent, so no tokens are spent. Wait 45 s, run the script on the child's pid three times 5 s apart, keep the median, then `taskkill /PID <pid> /T /F` and confirm the tree is gone.
  - Claude Code, full. The server build is one bundle, so copy the values from `apps/server/src/infrastructure/providers/claude/claudeLaunch.ts`; do not import it. Binary: the native `claude.exe` that `resolveClaude` picks (`%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe` on this PC). Arguments: `STREAM_ARGS`, then `--model haiku --permission-mode default --forward-subagent-text` (what `sessionArgs` builds for mode "ask"). Environment: `process.env` without the names in `SCRUBBED`, plus `CLAUDE_CODE_ENTRYPOINT=chorus` (what `claudeEnv` does; the worker's own shell runs inside Claude Code, so this matters). Write the line `{"type":"control_request","request_id":"1","request":{"subtype":"initialize"}}` to stdin. This start runs the owner's session hooks, as every thread Uriel opens does.
  - Claude Code, lean: the same plus `LEAN_ARGS` and `--mcp-config <file>`, the file holding `{"mcpServers":{}}` (what `prepareSessionArgs` writes).
  - Claude Code, one quota read: the arguments `passiveArgs()` builds; send `initialize`, then a second control request with `{"subtype":"get_usage","skip_behaviors":true}`. Sample every second and record the peak, and the seconds from start to the answer.
  - Codex: the command and arguments `codexProcess.ts` starts. At rest only.
  - OpenCode: the command and arguments `opencodeFlavor.ts` starts. At rest only.
- [ ] **Step 3: Report** a table (tool, variant, processes, private MB, working set MB, names of the child processes) and two derived figures: `AGENT_MEMORY_MB`, the largest full session's private MB rounded up to the next 100 (Task 16 uses it), and what lean saves on Claude Code in MB and in processes. Whether team agents run lean stays the owner's decision; change no product code.
- [ ] **Step 4: Commit** `chore(scripts): measure a process tree's memory`.

### Task 12: A quiet thread lets its process go

Expected: each thread that has been quiet for ten minutes gives back one agent (about 1 GB for Claude Code). The next message starts the process again with the tool's own resume, which is what every thread already does after the app restarts.

**Files:**

- Create: `apps/server/src/domain/threads/idleSession.ts`, `idleSession.test.ts`
- Modify: `apps/server/src/domain/threads/threadSessionRunner.ts`, `threadSessionManager.ts`, `threadLifecycleSweep.ts`, `threadService.ts`, `threadPorts.ts`
- Test: `apps/server/tests/integration/threads/threadLifecycle.test.ts`

**Interfaces:**

- In `idleSession.ts`:
  - `export const IDLE_SESSION_CLOSE_MS: Record<PerformanceProfile, number> = { performance: 30 * 60_000, balanced: 10 * 60_000, battery: 5 * 60_000 }`
  - `export interface SessionRestFacts { hasSession: boolean; busy: boolean; backgroundPending: number; canResume: boolean }`
  - `export function canRest(facts: SessionRestFacts): boolean`: has a session, not busy, `backgroundPending` is 0, can resume.
  - `export function isIdleSessionDue(facts: SessionRestFacts & { lastActivityMs: number }, nowMs: number, idleMs: number): boolean` = `canRest(facts) && nowMs - facts.lastActivityMs >= idleMs`
- `ThreadRuntime` gains `backgroundPending: number` (starts at 0, set from every `background.updated` adapter event in `consumeEvents`, back to 0 in `detachSession`) and `lastActivityMs: number` (set when a session opens and on every adapter event, from `Date.parse(deps.clock())`).
- `ThreadSessionManager.restSession(threadId: string): Promise<boolean>`: closes the session through `runner.closeSession` when `canRest`, and says whether it did. `busy` is `isBusy(threadId) || runtime.starting !== null`. `canResume` is `runtime.session.capabilities.supportsResume` and a stored `nativeSessionId` that is not null on the thread.
- `ThreadSessionManager.restIdleSessions(nowMs: number, idleMs: number): Promise<string[]>`: the ids it put to rest.
- `ThreadServicePort.restThreadSession(threadId: string): Promise<boolean>` (Task 13 uses it).
- `ThreadLifecycleSweepDeps.restIdleSessions: (nowMs: number, idleMs: number) => Promise<string[]>`. `sweep()` calls it last, with `IDLE_SESSION_CLOSE_MS[preferences().performanceProfile]`. Wire it in `threadService.ts` next to `closeSession`.

- [ ] **Step 1: Failing unit tests** in `idleSession.test.ts`: due at exactly `idleMs` and not at `idleMs - 1`; never due when busy, when `backgroundPending` is 1, when it cannot resume, or with no session.
- [ ] **Step 2: Failing integration tests** in `threadLifecycle.test.ts`, with the rig and adapter the file already uses. No test drives the sweep today: use `restThreadSession` for the safety cases, and `ThreadService.sweepLifecycle()` after moving the rig's clock for the timing cases. If the rig's clock cannot be moved, cover the timing in `idleSession.test.ts` only and say so in the report.
  - after a completed turn and ten quiet minutes, the sweep puts the thread to rest: the session's `close` ran once and `listActiveSessions()` no longer lists the thread;
  - the next `send` opens a session whose `resume.nativeSessionId` is the first session's id, and the turn completes;
  - nothing is put to rest while a turn runs, while an approval is pending, with a queued message, after a `background.updated` event with `pendingCount: 1` (and it is put to rest once a later event says 0), or with an adapter whose `supportsResume` is false;
  - an adapter event at minute 9 moves the due time to minute 19.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Real check** (two tiny turns on the cheapest Claude model, twice). Through the built server on a temp data dir (pattern: `apps/server/tests/smoke/provider.mjs`): send "Reply with exactly OK.", record the tree with Task 11's script on the server's pid, close the thread's session with the RPC the Maintenance panel's stop uses (find it in `rpcRouter.ts`; it reaches `closeThreadSession`), record the tree again, send "Reply with exactly OK again." and record that turn's input, cache read and cache write tokens. Then the control: the same two turns with no close between them. Report both rows. Expected: the tree shrinks by one agent, and cache read is the same in both rows, because the provider's prompt cache is keyed by the prompt's content and not by the local process. If the rested row reads less than half of the control's from cache, say so first in the report: the owner then chooses between memory and tokens.
- [ ] **Step 5: Verify** `pnpm --filter @chorus/server exec vitest run src/domain/threads tests/integration/threads --maxWorkers=2`, `tsc`, eslint. **Commit** `feat(server): a quiet thread lets its process go and resumes on the next message`.

### Task 13: A team worker rests while its work is reviewed

Expected: a run holds `1 + maxParallel` agents in place of `1 + maxParallel + waiting tasks`.

**Files:**

- Modify: `apps/server/src/domain/teams/teamSessionPool.ts`, `teamWorkerRunner.ts`
- Test: `apps/server/tests/integration/teams/teamPipeline.test.ts`

**Interfaces:**

- Consumes: `ThreadServicePort.restThreadSession(threadId): Promise<boolean>` from Task 12.
- Produces: `TeamSessionPool.restThread(threadId: string): Promise<void>`, which calls `restThreadSession` and swallows its error the way `closeThread` does. The thread and its bridge token stay (`bridge.revokeToken` is not called).

Call `pool.restThread` in two places in `teamWorkerRunner.ts`: after the implementer's task is set to `awaiting_review`, and after a variant candidate that keeps its worktree is kept for the judge. The conductor is left to Task 12's sweep. A send-back already goes to the same thread (`runSendBack` in `teamReviewMergeRunner.ts`), so it reopens with resume.

- [ ] **Step 1: Failing tests** in `teamPipeline.test.ts`: after a worker's result, `restThreadSession` was called with the worker's thread id and `revokeToken` was not; a review that fails sends the fix turn to the same thread id and the run still merges; the run's final state is what it is today (the existing assertions do not change).
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify** `pnpm --filter @chorus/server exec vitest run src/domain/teams tests/integration/teams --maxWorkers=2`, `tsc`, eslint. **Commit** `feat(team): a worker's process rests while its work is reviewed`.

### Task 14: Read a quota when it can have changed

Expected: process starts for quota fall from 1,440 a day per tool to about 144 while nothing runs. A quota changes only when tokens are spent or a window resets; ten minutes covers tokens spent outside Uriel.

**Files:**

- Modify: `apps/server/src/domain/providers/quotaWindows.ts` (and its test file; create `quotaWindows.test.ts` if there is none), `providerRegistry.ts`, `providerRegistry.test.ts`, `providerPorts.ts`
- Modify: `apps/server/src/domain/threads/threadTurnEvents.ts`

`providerRegistry.ts` is 393 lines: the rule lives in `quotaWindows.ts`, and the registry only keeps the two timestamps and asks.

**Interfaces (in `quotaWindows.ts`):**

- `export const QUOTA_IDLE_READ_MS = 10 * 60_000` and `export const QUOTA_SETTLE_SLACK_MS = 30_000`
- `export interface QuotaReadFacts { lastReadAtMs: number | null; turnSettledAtMs: number | null; resetsAtMs: readonly number[] }`
- `export function isQuotaReadDue(facts: QuotaReadFacts, nowMs: number): boolean`, true when any of these holds:
  - `lastReadAtMs` is null;
  - `nowMs - lastReadAtMs >= QUOTA_IDLE_READ_MS`;
  - `turnSettledAtMs !== null && turnSettledAtMs - lastReadAtMs > QUOTA_SETTLE_SLACK_MS`;
  - some reset `r` has `lastReadAtMs < r && r <= nowMs`.
- `ProviderRegistryPort.noteTurnSettled(profileId: string): void` (an empty id is ignored).

`resetsAtMs` holds the stored windows' `resetsAt` values, parsed, without the null ones. `lastReadAtMs` is the later of the poll's last attempt (stamped when `runRefreshQuota` starts, also when the read returns null or throws) and the stored snapshot's `readAt`, which covers `recordLiveQuota`. `pollOnce` skips a profile that is not due. `refreshQuota` (the RPC behind the Settings "Quota" button) always reads. `settleActiveTurn` in `threadTurnEvents.ts` calls `ctx.providers.noteTurnSettled(ctx.sessionProfileId)`.

- [ ] **Step 1: Measure before** (12 minutes). Boot the built server on a temp data dir with background work on (pattern: `C:\Users\user\AppData\Local\Temp\claude\s\355054497602\scratchpad\measure-provider-events.mjs`) and, every 2 s, list the server's child processes named `claude.exe` or `codex.exe`. Report the count of distinct pids per name.
- [ ] **Step 2: Failing unit tests** for `isQuotaReadDue`: 9 min 59 s after a read is not due and 10 min is; a turn settled 30 s after the read is not due and 31 s is; a reset at the read's own time is not due, a reset 1 ms after the read with now past it is, a reset still ahead is not.
- [ ] **Step 3: Failing registry tests** (the existing rig, fake timers, polling at 60 s): after the first read, nine more ticks call `readQuota` zero times and the tick at ten minutes calls it once; `noteTurnSettled` makes the next tick read once; `recordLiveQuota` followed within 30 s by `noteTurnSettled` makes the next tick read zero times; a window whose `resetsAt` passes makes the next tick read once; `refreshQuota` reads at once; an adapter whose `readQuota` returns null is asked again only after ten minutes. A polling test that expects a read on every tick is updated (requested behaviour change) and named in the report.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Measure after** (repeat Step 1) and report both rows.
- [ ] **Step 6: Verify** `pnpm --filter @chorus/server exec vitest run src/domain/providers src/domain/threads tests/integration/threads --maxWorkers=2`, `tsc`, eslint. **Commit** `perf(server): read a tool's quota when it can have changed, not every minute`.

### Task 15: The hidden window gives its memory back

Expected: lower physical memory for the WebView2 processes while the window sits in the tray. `MemoryUsageTargetLevel` Low is WebView2's documented signal that the app is inactive; it may page memory out and make the next show slower. The size of the saving is unmeasured.

**Files:**

- Modify: `apps/shell/src-tauri/Cargo.toml`, `apps/shell/src-tauri/src/lib.rs`, `apps/shell/src-tauri/src/window.rs`
- Create: `apps/shell/src-tauri/src/webview_memory.rs`

**Dependencies** (under `[target.'cfg(windows)'.dependencies]`; both are already in `Cargo.lock` at these versions, so nothing new is downloaded): `webview2-com = "=0.39.1"`, `windows-core = "=0.62.2"`.

**Interface (in `webview_memory.rs`):**

- `pub enum MemoryLevel { Low, Normal }`
- `pub fn set_memory_level<R: Runtime>(window: &WebviewWindow<R>, level: MemoryLevel)`. On Windows: `window.with_webview`, then `webview.controller().CoreWebView2()`, cast to `ICoreWebView2_19` (`windows_core::Interface::cast`), then `SetMemoryUsageTargetLevel` with `COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW` or `_NORMAL` (types under `webview2_com::Microsoft::Web::WebView2::Win32`). Every error is logged with `log::warn!` and dropped: the release profile aborts on panic, so no `unwrap` and no `expect`. On other systems the function does nothing.
- A private `fn target_level(level: MemoryLevel) -> COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL` with a test for both values.

Call it in `window.rs`: with `Low` right after `window.hide()` in the `CloseRequested` branch, and with `Normal` at the top of `show()`.

- [ ] **Step 1:** Write `target_level` and its test, then the function and the two calls.
- [ ] **Step 2: Verify** `pnpm --dir apps/shell run lint` and `pnpm --dir apps/shell run test`. Do not run `test:smoke:installer`.
- [ ] **Step 3: Commit** `perf(shell): lower the WebView's memory target while the window is hidden`.
- [ ] **Step 4: Measure on the installed build** (only after the owner agrees to install 0.2.6). With the window open, run Task 11's script on the pid of `Uriel.exe`; close to the tray, wait 60 s, run it again; open the window, confirm a thread's stream still updates, run it a third time. Report the three working-set figures. If hiding gives back less than 50 MB, say so and let the owner decide whether the call stays.

### Task 16: A team run starts fewer agents when memory is short

Expected: a run slows down in place of pushing the PC out of memory. With 4.8 GB free and 1.2 GB an agent, a run at `maxParallel` 3 starts two agents at a time.

**Files:**

- Create: `apps/server/src/domain/teams/memoryCap.ts`, `memoryCap.test.ts`, `apps/server/src/infrastructure/process/systemMemory.ts`
- Modify: `apps/server/src/domain/teams/teamRunDriver.ts`, the module that builds the driver's deps, `apps/server/src/index.ts`
- Test: `apps/server/tests/integration/teams/teamPipeline.test.ts`

**Interfaces:**

- In `memoryCap.ts`:
  - `export interface MemoryProbe { freeBytes(): number }`
  - `export const AGENT_MEMORY_BYTES` = Task 11's `AGENT_MEMORY_MB` in bytes (1,200 MB if Task 11 could not measure) and `export const MEMORY_RESERVE_BYTES = 1_500 * 1024 * 1024`
  - `export function memoryParallelCap(input: { maxParallel: number; openAgents: number; freeBytes: number }): number` = `min(maxParallel, max(1, openAgents + floor(max(0, freeBytes - MEMORY_RESERVE_BYTES) / AGENT_MEMORY_BYTES)))`
- In `systemMemory.ts`: `export const systemMemory: MemoryProbe`, reading `os.freemem()`.
- `TeamRunDriverDeps.memory?: MemoryProbe`. Without it there is no cap, so the existing tests do not change.

In the driver, before `nextTeamActions`: `openAgents` is the sum of workers, reviewers and judges in `pool.snapshotActive()`; pass `run: { ...ctx.run, options: { ...ctx.run.options, maxParallel: cap } }`. When the cap is below `maxParallel` and differs from the last one posted for this run, post `"Memory is short: running 2 agents at a time instead of 3."` with `persistence.postSystem`; when it returns to `maxParallel` after a lower value, post `"Memory is back: running 3 agents at a time."`.

It cannot stall a run: the cap is never under 1, the scheduler already runs at `maxParallel` 1 (`packages/core/src/team/scheduler.test.ts`), and with agents open, each one ending triggers the next scheduling pass.

- [ ] **Step 1: Check the assumption.** Print `os.freemem()` next to `(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory` (kB). They should agree within 5%. If they do not, stop and report.
- [ ] **Step 2: Failing unit tests**, written with the constants so they hold when the figure changes: `maxParallel` 3, no agent open, free = reserve + 2 agents + 1 byte gives 2; `maxParallel` 3, 2 open, free under the reserve gives 2; `maxParallel` 3, none open, free under the reserve gives 1; `maxParallel` 3, 1 open, free = reserve + 5 agents gives 3.
- [ ] **Step 3: Failing integration test** in `teamPipeline.test.ts`: with a probe that reports the reserve plus one agent, a three-task run never has more than one agent turn running at once, posts the "Memory is short" line once, and completes; with no probe the run behaves as today.
- [ ] **Step 4: Implement and wire** `systemMemory` in `index.ts`.
- [ ] **Step 5: Verify** `pnpm --filter @chorus/server exec vitest run src/domain/teams tests/integration/teams --maxWorkers=2`, `tsc`, eslint. **Commit** `feat(team): start fewer agents at a time when memory is short`.

---

## After each wave (orchestrator)

Review every diff, merge, then verify in separate steps with `--maxWorkers=2`: build, lint, core, server, web, tui, e2e, `node scripts/check-usage-totals.mjs`, the installer, and the real-data browser run with the screenshots looked at. Pushing, merging to `main`, releasing and reinstalling stay ask-first.
