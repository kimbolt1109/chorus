# Usage polish and efficiency Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the clipped Usage page and its dollar figures, stop re-sending unchanged provider status, make the Chief's team suggestion respect usage limits and actually drive team runs, and measure two further efficiency ideas.

**Architecture:** Small, independent changes on top of branch `fix/usage-earlier-history` (version 0.2.4, unpushed). Wave 1 ships in 0.2.4; wave 2 ships as 0.2.5; two tasks are measurements that produce a report and no product code. Pure logic stays in `domain/` or `packages/core`, I/O in `infrastructure/`, UI in `apps/web/src/features/<name>/`.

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

## After each wave (orchestrator)

Review every diff, merge, then verify in separate steps with `--maxWorkers=2`: build, lint, core, server, web, tui, e2e, `node scripts/check-usage-totals.mjs`, the installer, and the real-data browser run with the screenshots looked at. Pushing, merging to `main`, releasing and reinstalling stay ask-first.
