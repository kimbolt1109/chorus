# Uriel 0.2.7: the final release

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task by task, in one session, one task at a time. Steps use checkbox (`- [ ]`) syntax for tracking. Do not use subagent-driven development or a multi-agent workflow on this PC (see Global Constraints).

**Goal:** Ship Uriel 0.2.7 as the last planned upgrade. Team agents start lean behind one switch, the Usage page stops recomputing a summary that has not changed and prices Claude models at today's list prices, and every other open item is done here, decided and written down, or listed as the owner's.

**Architecture:** Four small product changes, each behind its own tests, then documents that close the list. Pure logic stays in `domain/` or `packages/core`, I/O in `infrastructure/`, UI in `apps/web/src/features/<name>/`. Nothing changes how totals are added up: the usage change only skips work whose inputs are unchanged, and the price change only replaces numbers in one table.

**Tech Stack:** pnpm monorepo: `packages/core` (`@chorus/core`), `apps/server` (Node 24, one bundle `dist/index.js`), `apps/web` (React 19, plain CSS), `apps/tui`, `apps/shell` (Tauri 2, Rust). Vitest, Playwright, cargo.

**Spec:** this document. It rests on `docs/research/agent-memory-2026-12-11.md` (measurements), ADR 030 and ADR 031 (usage totals), and Anthropic's price list at `https://platform.claude.com/docs/en/about-claude/pricing.md` as fetched on 2026-12-11 (copied into Task 4).

## This is the last planned upgrade

The owner's instruction: this is the last upgrade, and when the work is done there is nothing more to improve, implement or fix. That is made checkable like this:

- **Every known open item is in the Inventory below with exactly one outcome.** BUILD means a task in this plan does it. DECIDED means it is deliberately not done and ADR 032 (Task 7) records why. OWNER means it needs the owner's device, account or choice, and `HUMAN_WORK_LIST.md` says exactly what to do.
- **When Task 8's audit passes, no item is left for an agent.** No "later", no follow-up plan, no TODO comment added by this work.
- **Do not extend this plan.** Something you notice that is not in the Inventory goes in the final report under "Seen, not done", with the evidence. Fix it here only when it blocks a task or is a defect in code this plan changes.
- **What this cannot promise:** that no bug will ever be found. It closes the list of what is known on 2026-12-11. A bug found later is new work, not a leftover of this plan.

### Inventory

| #   | Item                                                                                                                              | Outcome                                          | Where                         |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------- |
| 1   | A team agent on Claude Code holds about 690 MB, because it starts with the owner's hooks, plugins and MCP servers                 | BUILD                                            | Tasks 1, 2                    |
| 2   | Every `usage.summary` request reloads every stored row (108,823 here): the server stalls 0.7 to 2.2 s and allocates 130 to 195 MB | BUILD                                            | Task 3                        |
| 3   | Built-in Claude prices are retired ones (every Opus at $15/$75), and Haiku 5.5's two price tiers cannot be expressed              | BUILD                                            | Task 4                        |
| 4   | "A thread still streams after the window comes back from the tray" was never checked                                              | BUILD                                            | Task 5                        |
| 5   | `teamIntegration.test.ts` logs a `TypeError` from a fake that lacks `removeWorktree`                                              | BUILD                                            | Task 6                        |
| 6   | The 0.2.6 plan file still reads as open work                                                                                      | BUILD                                            | Task 6                        |
| 7   | No ADR records 0.2.6's memory decisions or the quota reset-drift tolerance                                                        | BUILD                                            | Task 7                        |
| 8   | Lean chosen per task by the Conductor                                                                                             | DECIDED: not built                               | ADR 032                       |
| 9   | Lean per session for Codex                                                                                                        | DECIDED: not built                               | ADR 032                       |
| 10  | The Conductor stays full                                                                                                          | DECIDED                                          | ADR 032                       |
| 11  | More than 40 source files are over the ~400-line guide                                                                            | DECIDED: not split                               | ADR 032                       |
| 12  | The first summary after a change still loads every row (bounded loading, SQL totals or a worker thread would avoid it)            | DECIDED: not done                                | ADR 032                       |
| 13  | The server peaks near 610 MB in its first 20 s after launch                                                                       | DECIDED: explained, left                         | ADR 032                       |
| 14  | The save check cannot see an edit made in the same millisecond as the file's last write                                           | DECIDED: accepted                                | ADR 032                       |
| 15  | Cost per passed task                                                                                                              | DECIDED: traced, not built                       | ADR 032                       |
| 16  | A failed quota read is retried after 10 minutes or after the next turn                                                            | DECIDED: accepted                                | ADR 032                       |
| 17  | How much of the hidden-window saving is the memory target (needs a 0.2.3 control)                                                 | DECIDED: not measured                            | ADR 032                       |
| 18  | Team worktrees live under the data folder, so agents read instruction files in the folders above it                               | DECIDED for the product; the file is the OWNER's | ADR 032, `HUMAN_WORK_LIST.md` |
| 19  | Built-in prices for non-Claude models                                                                                             | BUILD if a vendor page gives them, else DECIDED  | Task 4 step 7                 |
| 20  | Team live check with two providers, OpenCode's default model, a paired phone, tray menu and notification clicks                   | OWNER (already listed)                           | `HUMAN_WORK_LIST.md`          |
| 21  | Old git worktrees in this repo (22 at the time of writing)                                                                        | OWNER                                            | `HUMAN_WORK_LIST.md`          |
| 22  | Releasing 0.2.7                                                                                                                   | OWNER's word; the steps are Task 8               | Task 8                        |

### What was measured on 2026-12-11

| Fact                                                                      | Value                                                                                                                                                               | How                                                                                                                            |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code at rest, full / lean                                          | 691 MB in 17 processes / 178 MB in 1                                                                                                                                | `docs/research/agent-memory-2026-12-11.md`                                                                                     |
| A lean session under the home folder still receives `~/.claude/CLAUDE.md` | yes, plus `%USERPROFILE%\CLAUDE.md`                                                                                                                                 | two one-line Haiku turns started with the lean arguments in an empty folder under the home folder; the model listed both files |
| Stored usage rows                                                         | 108,823 to 109,844 over one evening (last run: claude_code 46,694, codex 2,191, opencode 60,959)                                                                    | `scripts/measure-usage-summary.mjs`, four runs                                                                                 |
| One `usage.summary` call                                                  | 0.7 to 2.2 s; heap +130 to +196 MB, all freed afterwards                                                                                                            | same script, three runs                                                                                                        |
| Claude model ids in the records                                           | `claude-opus-5-5` 19,330 rows, `claude-sonnet-5-5` 17,038, `claude-fable-5-2` 2,207, `claude-haiku-5-5` 951, `anthropic/claude-opus-5.5` 1; no older Claude version | same script with `--models`                                                                                                    |
| Where that time goes                                                      | about 58% loading rows from SQLite, 9% turning them into objects, 25% the totals logic                                                                              | `node --cpu-prof` on the same script                                                                                           |
| Installed 0.2.6 server, idle for 10 minutes including one periodic scan   | 82 to 101 MB, never above                                                                                                                                           | one sample a second for 586 s                                                                                                  |
| Installed 0.2.6, 20 s after launch                                        | server 610 MB, settling to 82 MB within a minute                                                                                                                    | `scripts/measure-process-tree.mjs`                                                                                             |

## Before you start

- [ ] **Ask the owner to quit Uriel from its tray icon.** Task 5's window test and Task 8's install cannot run while `Uriel.exe` is running, and you must never stop it yourself. If it is still running when you reach those steps, follow the "if Uriel is running" rule written in each.
- [ ] Work on branch `feat/final-0.2.7`. It already holds this plan and `scripts/measure-usage-summary.mjs`. Run `pnpm install` and `pnpm build` once; both must succeed before Task 1.

## Global Constraints

- **This PC has 16 GB.** One heavy process at a time. Vitest with `--maxWorkers=2`. No multi-agent workflow and no parallel subagents. Before starting a real agent process (Task 2), `os.freemem()` must be at least 3 GB.
- **Stop only what you started, by pid.** Never stop the owner's `Uriel.exe`, `claude.exe`, `opencode.exe` or any process you did not start.
- **Never touch `%APPDATA%\chorus`.** Every script here uses a temporary data folder.
- **Never run `smoke:installer`** (`apps/shell/tests/smoke/installer.mjs`).
- **Order matters:** `pnpm build` before server and web tests whenever `packages/core` changed, because they compile against `packages/core/dist`.
- **Repo rules apply** (`CLAUDE.md`): api and infrastructure may import domain and lib only; ports in domain; wiring only in `apps/server/src/index.ts`; `@/` alias; no `../`; no `any`; tests colocated; a new public function ships with its test in the same commit.
- **A file over ~400 lines is not split by this plan** (Inventory 11). Add as little as possible to one.
- **One commit per task**, conventional prefix, the subject given in the task.
- **Never weaken, skip or delete a test to make a check pass.** A test that looks wrong or flaky is a finding: leave it, report it with its output.
- **Tokens:** only Task 2 spends real tokens (two tiny team runs on a Haiku model). Nothing else may send a prompt to a paid model.
- **No push, PR, merge, release or install without the owner saying so in your session.** Task 8 says when to ask. If the harness blocks an outward action, do not work around it: report and stop.
- **Copy rules:** plain sentences, no em dashes in UI text, numbers as measured.

## Review Focus

Inputs the tasks' happy-path tests would miss, most likely first. Each has its test in the task that owns the code.

1. **Preferences saved by 0.2.6 have no `leanTeamAgents`.** They must load with the default, and a one-key patch must not reset other preferences. (Task 1, step 1)
2. **The switch is flipped while a team run is in flight.** A session already open keeps its mode; a worker whose session opens again follows the new value, and its turn still completes. (Task 1, step 6)
3. **A summary is asked for right after new rows are stored.** It must show them; an unchanged repeat must not reload. (Task 3, step 3)
4. **A Haiku 5.5 message whose prompt is exactly 100,000 tokens, and one of 100,001.** Only the second pays the higher prices. (Task 4, step 2)
5. **A model id with a date suffix or a vendor prefix, and a version the table does not know.** The first prices as its version; the second is unpriced, never priced as a neighbour. (Task 4, step 2)

---

### Task 1: Team agents start lean behind one switch

Expected: with the switch on (the default), every team session on Claude Code except the Conductor's starts with `--setting-sources project,local --strict-mcp-config`. With it off, nothing changes from 0.2.6. The owner's own threads never start lean because of this switch.

**Files:**

- Modify: `packages/core/src/provider/providerPort.ts`, `packages/core/src/preferences.ts` and its test file
- Create: `apps/server/src/domain/threads/leanSession.ts`, `leanSession.test.ts`
- Modify: `apps/server/src/domain/threads/threadSessionRunner.ts` (`openFreshSession`)
- Modify: `apps/server/src/infrastructure/providers/claude/claudeLaunch.ts`, `claudeLaunch.test.ts`, `claudeAdapter.ts` (the `prepareSessionArgs` call near line 154)
- Modify: `apps/web/src/features/settings/TeamDefaults.tsx`, `SettingsView.test.tsx`
- Test: `apps/server/tests/integration/threads/threadLeanSession.test.ts` (new)

**Interfaces:**

- Produces, in core: `OpenSessionOptions.lean?: boolean` ("Start without the user's own settings layer. Adapters with no lean mode ignore it."), and `Preferences.leanTeamAgents: boolean` (`z.boolean().default(true)`, added to `PreferencesPatchSchema` with `.unwrap()` and to `DEFAULT_PREFERENCES` as `true`, the way `grokBotEnabled` is).
- Produces, in `leanSession.ts`: `export function startsLean(role: TeamRole | null | undefined, leanTeamAgents: boolean): boolean`. True only when `leanTeamAgents` is true and `role` is a team role other than `"conductor"` (so `worker`, `reviewer`, `judge`, `resolver`, `fixer`).
- Produces, in `claudeLaunch.ts`: `export function isLeanSession(profileLean: boolean, options: Pick<OpenSessionOptions, "lean">): boolean`, which is `profileLean || options.lean === true`. A session option can add leanness and can never remove the tool's own Lean setting.
- Consumes: `this.deps.projects.getPreferences()` (already on `SessionRunnerDeps.projects`) and `thread.team?.role` inside `openFreshSession`.

Rule for a change of the switch: it applies to sessions that open after it. A session already open is not restarted.

- [ ] **Step 1: Failing core test.** In the preferences test file: parsing a stored object without `leanTeamAgents` gives `leanTeamAgents === true`; `PreferencesPatchSchema.parse({ leanTeamAgents: false })` equals `{ leanTeamAgents: false }` (no other key appears).
- [ ] **Step 2: Failing server unit tests.**
  - `leanSession.test.ts`: `startsLean(null, true)`, `startsLean(undefined, true)` and `startsLean("conductor", true)` are false; each of `worker`, `reviewer`, `judge`, `resolver`, `fixer` with `true` is true and with `false` is false.
  - `claudeLaunch.test.ts`: `isLeanSession(false, {})` false; `isLeanSession(false, { lean: true })` true; `isLeanSession(true, {})` true; `isLeanSession(true, { lean: false })` true; and `sessionArgs(options, isLeanSession(false, { lean: true }))` contains `"--setting-sources"`, `"project,local"` and `"--strict-mcp-config"`.
- [ ] **Step 3: Run them and see them fail** (`pnpm --filter @chorus/core exec vitest run src/preferences`, `pnpm --filter @chorus/server exec vitest run src/domain/threads/leanSession.test.ts src/infrastructure/providers/claude/claudeLaunch.test.ts --maxWorkers=2`).
- [ ] **Step 4: Implement.** Core fields, then `pnpm build`. `openFreshSession` adds `lean: true` to `openOptions` when `startsLean(thread.team?.role, this.deps.projects.getPreferences().leanTeamAgents)`; otherwise it adds nothing. `claudeAdapter.ts` passes `isLeanSession(profile.lean, options)` where it passes `profile.lean` today. Codex and the ACP adapters are not changed (Inventory 9). TypeScript will list every fixture that builds a full `Preferences`; add `leanTeamAgents: true` to each.
- [ ] **Step 5: Web.** In `TeamDefaults.tsx`, a `Switch` bound to `preferences.leanTeamAgents`, saved with the same `preferences.update` patch the page already uses, visible whether or not team defaults are saved. Label: `Lean team agents`. Description: `Workers, reviewers and judges on Claude Code start without your hooks, plugins and MCP servers, about 500 MB less each. The Conductor and your own threads keep them.` Test in `SettingsView.test.tsx`: it renders checked by default, and clicking it sends `preferences.update` with exactly `{ leanTeamAgents: false }`.
- [ ] **Step 6: Integration tests**, in a new `apps/server/tests/integration/threads/threadLeanSession.test.ts`. The team harness (`teamHarness.ts`) fakes the whole thread service, so it never opens a session and cannot show this; the thread rig can. Build `createThreadTestRig` with an `adapterFactory` that wraps the default replay adapter and records the `lean` of every `open(options)` call. `threadCrashAndTeam.test.ts` in the same folder shows how a team thread is made (`rig.threads.createTeamThread` with `team: { runId, taskId, role }`) and run (`runTeamTurn`). Reviewer and judge threads must be in Plan mode.
  - With default preferences: one team thread per role, one turn each. The recorded `open` has `lean === true` for `worker`, `reviewer`, `judge`, `resolver` and `fixer`, and `lean` undefined for `conductor`.
  - With `leanTeamAgents` set to `false` through the rig's project service: the same six threads, and no `open` has `lean === true`.
  - A normal thread (no `team`) with the switch on: its `open` has `lean` undefined.
  - Review Focus 2: a `worker` thread runs a turn (`lean === true`); close its session with `closeThreadSession`; set `leanTeamAgents` to `false`; run a second turn. The second `open` has `lean` undefined and the turn completes.
- [ ] **Step 7: Verify.** `pnpm build`; `pnpm --filter @chorus/core exec vitest run --maxWorkers=2`; `pnpm --filter @chorus/server exec vitest run src/domain/threads src/infrastructure/providers/claude tests/integration/threads tests/integration/teams --maxWorkers=2`; `pnpm --filter @chorus/web exec vitest run src/features/settings --maxWorkers=2`; `pnpm lint`. All pass.
- [ ] **Step 8: Commit** `feat(team): team agents start lean behind one switch`.

---

### Task 2: Prove a lean team run on the real Claude Code

Expected: a real team run completes with lean workers, which proves the team bridge works in a lean session (so far that is true only by construction), and the memory difference is measured, not assumed.

**Files:**

- Create: `apps/server/tests/smoke/leanTeam.mjs`
- Modify: `apps/server/package.json` (script `"smoke:lean": "node tests/smoke/leanTeam.mjs"`), `docs/research/agent-memory-2026-12-11.md`

**Interfaces:**

- Consumes: Task 1. `apps/server/tests/smoke/teamLive.mjs` is the model for booting: `createChorusApp` from `dist/index.js` on a temporary data folder, a temporary git repo with one commit, the WebSocket `rpc` helper, a 15-minute deadline, and a `fail()` that never claims a pass it did not see. Copy its options object shape for `teams.create`. Do not import from it and do not change it (it needs two providers and cannot be re-verified while Codex is at its limit).

The script, in order:

1. Refuse to start unless `os.freemem()` is at least 3 GB.
2. Pick the enabled profile whose `kind` is `claude`. Probe it; if it is not signed in, has no model, or its busiest quota window is at or above 95%, print `{ ok: false, reason: "claude_unavailable" }` and exit 1. Use its first model whose id matches `/haiku/i`, else its first model.
3. **Run A, switch on (the default).** `teams.create` with the goal `Create hello.txt containing the single line: hello`, Conductor and every routing difficulty on that one model, `maxParallel: 1`, `reviewersPerTask: 0`, `requirePlanApproval: false`, `requireFinalApproval: false`. Every 2 s until the run ends: list the `claude.exe` processes that descend from `process.pid` with their command lines (`Get-CimInstance Win32_Process`, `ProcessId`, `ParentProcessId`, `CommandLine`), and take `privateMb` from `node scripts/measure-process-tree.mjs <process.pid>`.
4. **Run B, switch off.** `preferences.update { leanTeamAgents: false }`, then the same run in a second temporary repo.
5. Close the app, confirm no `claude.exe` descendant is left, and stop any that is, by pid.
6. Print one JSON object: for each run its final status, the number of distinct `claude.exe` pids whose command line contains `--setting-sources project,local` (`leanPids`), the number without (`fullPids`), and the peak `privateMb`. `ok` is true only when both runs completed, run A has `leanPids >= 1` and `fullPids >= 1` (the Conductor), and run B has `leanPids === 0`.

- [ ] **Step 1: Write the script and the package script.**
- [ ] **Step 2: Run it once:** `pnpm build`, then `pnpm --filter @chorus/server run smoke:lean`. Expected: `ok: true`.
- [ ] **Step 3: Record** both runs' numbers in a new section of `docs/research/agent-memory-2026-12-11.md`, "A real team run, lean and full (measured <date>)", with the method in two sentences.
- [ ] **Step 4: If it does not pass.**
  - `claude_unavailable`: add an entry to `HUMAN_WORK_LIST.md` ("run `pnpm --filter @chorus/server run smoke:lean` when Claude Code is signed in and under its limit; expected `ok: true`"), say so in the final report, and go on.
  - Run A fails and run B completes: lean breaks a team run. Change the default of `leanTeamAgents` to `false` in `preferences.ts` and `DEFAULT_PREFERENCES`, update Task 1's default assertions to match (the requested behaviour changed), keep the switch, and record the failure output in the research doc and in ADR 032.
  - Both fail: the failure is not about lean. Report it with the output and go on; do not change Task 1.
- [ ] **Step 5: Commit** `test(server): a real team run with lean agents, measured`.

---

### Task 3: The usage summary is computed once per change

Expected: a repeat of `usage.summary` with nothing changed returns in a few milliseconds and loads no rows. The first request after a change costs what it costs today (Inventory 12). No total changes by a single token.

**Files:**

- Modify: `apps/server/src/domain/persistence/store.ts`, the SQLite store files that write `external_usage`, `usage_records` or `provider_sessions` (under `apps/server/src/infrastructure/persistence/`), every other implementation or fake of `Store`
- Create: `apps/server/src/domain/usage/usageSummaryMemo.ts`, `usageSummaryMemo.test.ts`
- Modify: `apps/server/src/domain/usage/usageSummaryService.ts` and its test, `apps/server/src/domain/usage/usageSummary.ts` (export `localDay` if it is not exported)
- Modify: `docs/research/agent-memory-2026-12-11.md`

**Interfaces:**

- Produces, on `Store`: `usageDataVersion(): number`. A counter held in memory by the store, starting at 0, raised by one in every store method that inserts, updates or deletes a row of `external_usage`, `usage_records` or `provider_sessions`. Reading never raises it. Find the writers with `grep -n "INSERT INTO\|UPDATE \|DELETE FROM" apps/server/src/infrastructure/persistence/*.ts` and name them in the commit message.
- Produces, in `usageSummaryMemo.ts`:
  - `export const USAGE_SUMMARY_MAX_AGE_MS = 600_000` (the scan interval: a reused summary is never older than the data's own refresh).
  - `export class UsageSummaryMemo` with `read(range: UsageSummaryRange, inputsKey: string, nowMs: number): UsageSummary | null` and `write(range: UsageSummaryRange, inputsKey: string, nowMs: number, summary: UsageSummary): void`. One entry per range. `read` returns the entry only when its `inputsKey` is identical and `nowMs - writtenAtMs < USAGE_SUMMARY_MAX_AGE_MS`.
- In `UsageSummaryService.summary`: build `inputsKey` as `JSON.stringify` of an array holding, in this order, the local day of `now` (the same `localDay` the summary uses), `store.usageDataVersion()`, `customPrices`, the projects as `{ id, path }`, `lastReadAt`, the scan state, the Claude lifetime read and the Codex threads read. On a hit return the stored summary. On a miss compute exactly as today, store, return. The rolling ranges (`7d`, `30d`, `90d`) are measured from `now`, so a reused summary can lag by up to the maximum age at the far edge of its window; `generatedAt` in the result says when it was computed.

- [ ] **Step 1: Measure before.** On the unchanged build: `node --expose-gc scripts/measure-usage-summary.mjs`. Keep the three `usage.summary` lines for the research doc.
- [ ] **Step 2: Failing unit tests** in `usageSummaryMemo.test.ts`: a write then a read with the same range and key inside the age returns the same object; a different key returns null; the same key at exactly `USAGE_SUMMARY_MAX_AGE_MS` later returns null and one millisecond earlier does not; two ranges do not overwrite each other.
- [ ] **Step 3: Failing service tests** (a fake or spied store that counts `listExternalUsage` calls):
  - Two `summary({ range: "7d" })` calls with nothing changed call `listExternalUsage` once, and the second result is the first.
  - Review Focus 3: after a store write that raises `usageDataVersion()`, the next call reloads and its totals include the new row.
  - A change of `customPrices` reloads. `now` advanced by `USAGE_SUMMARY_MAX_AGE_MS` reloads. `"7d"` then `"all"` loads twice, then each again loads nothing.
  - Store tests: each writer named in the Interfaces raises `usageDataVersion()` by one; `listExternalUsage`, `listUsageRecords` and `listProviderSessionIds` do not.
- [ ] **Step 4: Implement.** `tsc` lists every `Store` implementation that needs `usageDataVersion`.
- [ ] **Step 5: Verify.** `pnpm --filter @chorus/server exec vitest run src/domain/usage src/infrastructure/persistence tests/integration --maxWorkers=2` passes; `pnpm lint` passes; `pnpm build` then `node scripts/check-usage-totals.mjs` exits 0 with `result: every pair matches`.
- [ ] **Step 6: Measure after.** `node --expose-gc scripts/measure-usage-summary.mjs`. Expected: the third call (`7d` again) takes under 20 ms and its heap grows by under 5 MB; the first two are within noise of Step 1. Add "The usage summary, before and after (measured <date>)" to the research doc with both sets of lines and the row count. If the third call is not under 20 ms, stop and find out why before committing.
- [ ] **Step 7: Commit** `perf(usage): compute the summary once per change, not once per request`.

---

### Task 4: Claude models at today's list prices

Expected: each Claude model is priced as its own version. The dollar values on the Usage page go down, because every Opus was priced at the retired $15/$75 and every Sonnet at $3/$15. A model version the table does not know is shown as unpriced, as the Fable entries already do.

**Files:**

- Modify: `apps/server/src/domain/usage/modelPricing.ts`, its test file, `apps/server/src/domain/usage/usageStepValue.ts`, `apps/server/src/domain/usage/usageHistoryService.ts`, and their tests

**Interfaces:**

- `priceForModel(model, providerKind, customPrices, promptTokens = 0): ModelPrice` and `findModelPrice(model, providerKind, customPrices, promptTokens = 0): ModelPrice | null`. `promptTokens` is the request's whole prompt: fresh input plus cache reads plus cache writes.
- A table entry may carry `longPrompt?: { overTokens: number; price: ModelPrice }`; when `promptTokens > overTokens` that price is returned. A price the owner set for the exact model id still wins and has no tiers.
- Callers pass the prompt size: `valueStep` passes `counts.input + counts.cacheRead + counts.cacheWrite`; `usageHistoryService` passes the record's `inputTokens` (it already includes cached input).

The table, first match wins, all case-insensitive. Prices are USD per million tokens from Anthropic's price list on 2026-12-11; cache write is the 5-minute rate. Keep the comment style of the Fable entries and put the date and the URL in the comment.

| Match                                            | Input                    | Output | Cache read | Cache write |
| ------------------------------------------------ | ------------------------ | ------ | ---------- | ----------- |
| `(fable\|mythos)-5[-.]2\b`                       | 8                        | 40     | 0.20       | 10          |
| `(fable\|mythos)-5[-.]1\b`                       | 10                       | 50     | 0.25       | 12.5        |
| `(fable\|mythos)-5(?![-.]\d{1,2}\b)`             | 10                       | 50     | 1          | 12.5        |
| `opus-5[-.]5\b`                                  | 4                        | 20     | 0.20       | 5           |
| `opus-5(?![-.]\d{1,2}\b)`                        | 5                        | 25     | 0.50       | 6.25        |
| `opus-4[-.][5-8]\b`                              | 5                        | 25     | 0.50       | 6.25        |
| `opus-4[-.]1\b`                                  | 15                       | 75     | 1.50       | 18.75       |
| `opus-4(?![-.]\d{1,2}\b)`                        | 15                       | 75     | 1.50       | 18.75       |
| `sonnet-5[-.]5\b`                                | 2                        | 10     | 0.10       | 2.5         |
| `sonnet-5(?![-.]\d{1,2}\b)`                      | 2                        | 10     | 0.20       | 2.5         |
| `sonnet-4[-.][56]\b`                             | 3                        | 15     | 0.30       | 3.75        |
| `sonnet-4(?![-.]\d{1,2}\b)`                      | 3                        | 15     | 0.30       | 3.75        |
| `haiku-5[-.]5\b`                                 | 0.10                     | 0.50   | 0.01       | 0.125       |
| the same, when the prompt is over 100,000 tokens | 0.50                     | 2.50   | 0.05       | 0.625       |
| `haiku-4[-.]5\b`                                 | 1                        | 5      | 0.10       | 1.25        |
| `\bfable\b(?!-\d)` (the bare alias)              | as Fable 5.2             |        |            |             |
| `\bopus\b(?!-\d)` (the bare alias)               | as Opus 5.5              |        |            |             |
| `\bsonnet\b(?!-\d)` (the bare alias)             | as Sonnet 5.5            |        |            |             |
| `\bhaiku\b(?!-\d)` (the bare alias)              | as Haiku 5.5, both tiers |        |            |             |

In that table `\|` is a plain `|` (escaped only for the Markdown table). A bare alias means the current generation. The three family entries that match any `opus`, `sonnet` or `haiku` are removed, so a version not listed above becomes unpriced. On 2026-12-11 the owner's records held only the five Claude ids in the measured table, and this table prices all five, so nothing the owner has becomes unpriced; step 5 checks that again. The `gpt|codex` and `gemini|antigravity|agy` entries stay as they are unless step 7 changes them. The non-Claude ids in the records on that day were of the forms `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6.2-astra`, `gpt-6-luna` and `gemini-3.5-flash`; the rest (`deepseek`, `qwen`, `glm`, `kimi`, `minimax` and the `-free` routes) have no built-in price today and get none here.

- [ ] **Step 1: See what occurs.** `node --expose-gc scripts/measure-usage-summary.mjs --models` prints every model id in the owner's records with its row count. Keep the list for steps 5 and 6.
- [ ] **Step 2: Failing tests** in the pricing test file, each asserting the four numbers:
  - `claude-opus-5-5`, `claude-opus-5-5-20261001`, `anthropic/claude-opus-5-5`, `opus` and `opus[1m]` are 4 / 20 / 0.20 / 5.
  - `claude-opus-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6` and `claude-opus-4-5-20251101` are 5 / 25 / 0.50 / 6.25.
  - `claude-opus-4-1-20250805` and `claude-opus-4-20250514` are 15 / 75 / 1.50 / 18.75.
  - `claude-sonnet-5-5` and `sonnet` are 2 / 10 / 0.10 / 2.5; `claude-sonnet-5` is 2 / 10 / 0.20 / 2.5; `claude-sonnet-4-6` and `claude-sonnet-4-5` are 3 / 15 / 0.30 / 3.75.
  - `claude-haiku-4-5` is 1 / 5 / 0.10 / 1.25. `claude-mythos-5-2` and `fable` equal `claude-fable-5-2`.
  - Review Focus 4: `claude-haiku-5-5` with `promptTokens` 100,000 is 0.10 / 0.50 / 0.01 / 0.125, and with 100,001 is 0.50 / 2.50 / 0.05 / 0.625. `haiku` behaves the same.
  - Review Focus 5: `findModelPrice` returns null for `claude-opus-6`, `claude-opus-5-6`, `claude-sonnet-6` and `claude-3-5-haiku-20241022`.
  - A custom price for `claude-haiku-5-5` is returned unchanged at any `promptTokens`.
  - In the `valueStep` test: a `claude-haiku-5-5` row with 1,000 input, 99,500 cache read, no cache write and 200 output is valued at `(1000 × 0.50 + 99500 × 0.05 + 200 × 2.50) / 1,000,000`.
  - The existing Fable tests still pass unchanged.
- [ ] **Step 3: Run them and see them fail.**
- [ ] **Step 4: Implement** the table, the tier and the two callers.
- [ ] **Step 5: Check the real ids.** For every Claude model id from step 1, state in the commit message which entry prices it. If an id that the old table priced is now unpriced and is not a version listed on the 2026-12-11 price list, keep the old price for exactly that id pattern, with a comment saying it is not on that list and was kept from the earlier table. Do not invent a price.
- [ ] **Step 6: Verify.** `pnpm --filter @chorus/server exec vitest run src/domain/usage --maxWorkers=2`, `pnpm lint`, then `pnpm build` and `node scripts/check-usage-totals.mjs` (token totals are unaffected; it must still exit 0).
- [ ] **Step 7: Other vendors' prices.** For each non-Claude model id from step 1 that the table prices, open that vendor's own published price page. If the page gives a price for that exact model, set it, with the URL and date in a comment and a test. If you cannot read such a page in your session, change nothing and name the entry in ADR 032 as unverified (Inventory 19). Never take a price from memory.
- [ ] **Step 8: Commit** `fix(usage): price Claude models at the 2026-12-11 list prices, per version`.

---

### Task 5: A thread streams after the window comes back from the tray

Expected: the shell smoke test proves it on every run, so the owner's checklist no longer carries it.

**Files:**

- Modify: `apps/shell/tests/smoke/shell.mjs`, `HUMAN_WORK_LIST.md`

**Interfaces:**

- Consumes: the smoke test's own helpers (`connectPage`, `waitFor`, `check`, `mainWindow`) and its existing step "a second launch shows the hidden window (parity 1)". The flow for sending a message is in `apps/web/tests/e2e/lifecycle.spec.ts` (the composer is `getByRole("textbox", { name: "Message", exact: true })`, the button is `Send message`); use the same flow on the Replay provider.

- [ ] **Step 1: Add the check** right after the window is restored: connect to the page again on `first.debugPort`, start a thread on the Replay provider the way `lifecycle.spec.ts` does, send `hello after the tray`, and wait up to 15 s for the reply text to appear. `check("a thread streams after the window comes back from the tray", ...)`.
- [ ] **Step 2: Run it, only when no Uriel is running.** `Get-Process -Name Uriel -ErrorAction SilentlyContinue` must print nothing. Then `pnpm build` and `pnpm --filter @chorus/shell run test:smoke`. Expected: every check ok, including the new one.
- [ ] **Step 3: If Uriel is running,** do not stop it. Leave the code in, replace the checklist's "A thread still streams after the window comes back from the tray" entry with "quit Uriel from the tray, run `pnpm --filter @chorus/shell run test:smoke`, expect every check ok", and say in the final report that the check was written and not run.
- [ ] **Step 4: If it ran and passed,** remove that entry from `HUMAN_WORK_LIST.md`.
- [ ] **Step 5: Commit** `test(shell): a thread streams after the window comes back from the tray`.

---

### Task 6: Two small leftovers

**Files:**

- Modify: `apps/server/src/domain/teams/teamIntegration.test.ts`, `docs/superpowers/plans/2026-12-10-usage-polish-and-efficiency.md`

- [ ] **Step 1: The fake.** `pnpm --filter @chorus/server exec vitest run src/domain/teams/teamIntegration.test.ts --maxWorkers=2` prints a warning, `failed to remove integration worktree`, with `this.deps.git.removeWorktree is not a function`. It comes from a hand-written git fake (near line 329) that lacks `removeWorktree`. Add it to the fake as a stub that resolves. Expected: the same command passes and no longer prints that warning. If a test asserts on that warning, change nothing and report it instead.
- [ ] **Step 2: The old plan.** Under the title of `2026-12-10-usage-polish-and-efficiency.md` add one line: `**Status:** shipped in 0.2.6 on 2026-12-11 (PR #5). The next and last plan is 2026-12-11-final-release-0.2.7.md.`
- [ ] **Step 3: Commit** `chore: quiet a test fake and mark the 0.2.6 plan as shipped`.

---

### Task 7: Write the decisions down

**Files:**

- Create: `docs/adr/032-memory-usage-prices-and-what-was-left.md`
- Modify: `README.md`, `HUMAN_WORK_LIST.md`

- [ ] **Step 1: ADR 032**, in the form of ADR 030 (Date, Status, Context, Decision, Consequences), with a section "Left as it is". Every number comes from this plan's measured table or from the research doc; give the source file each time.
  - **Decision** covers, one short paragraph each: a quiet thread rests and resumes; a team worker rests while reviewed; quota is read when it can have changed, and two reset times within 60 s are the same reset (`RESET_DRIFT_MS`); a team run caps its agents by free memory; the hidden window lowers its memory target; team agents other than the Conductor start lean behind one switch (Task 2's numbers); the usage summary is reused until an input changes or 10 minutes pass; Claude models are priced per version from the 2026-12-11 list, with the note that the Usage page's dollar values went down.
  - **Left as it is** has one entry per DECIDED row of the Inventory (8 to 19), each with its reason:
    - 8: the Conductor cannot see the owner's hooks, plugins or MCP servers, so its choice would be a guess, and a rule safe enough to bound it (research and docs tasks only) saves nothing on a run of implement tasks.
    - 9: Codex at rest is 24 MB and its lean setting is wired per tool.
    - 10: one process per run, and its plan decides the run's quality.
    - 11: splitting more than 40 working files for a line count risks regressions and helps no user.
    - 12: 58% of a summary is loading rows; loading fewer rows, totals in SQL or a worker thread would each change logic whose totals are verified, or the packaging.
    - 13: the peak is the first scan plus the one summary the Today page asks for; at rest the server measured 82 to 101 MB over 10 minutes including a periodic scan.
    - 14: the usual limit of a check by modified time.
    - 15: the join is traced in the research doc; nobody asked for the feature.
    - 16: the next turn or a manual read refreshes it.
    - 17: it would need 0.2.3 installed again.
    - 18: the product does not move worktrees; see the owner's entry.
    - 19: whatever step 7 of Task 4 could not verify, by name.
  - **Consequences**: what the owner will notice (lower dollar values, a switch in Settings, team agents without their own hooks), and that an unknown future model version shows as unpriced until the owner sets a price for it.
- [ ] **Step 2: README.** Where it describes Settings and teams, add the Lean team agents switch in two sentences. Where it describes the Usage page, say prices are Anthropic's list prices as of 2026-12-11 per model version, and that a version it does not know is shown as unpriced.
- [ ] **Step 3: `HUMAN_WORK_LIST.md`.** Remove "Whether team agents run lean (your decision)": it is decided. Add two entries at the top:
  - **A file in your home folder is read by every team agent.** `%USERPROFILE%\CLAUDE.md` is a Ruflo (claude-flow) configuration dated 2026-06-23. Claude Code reads instruction files in the folders above its working folder, and Uriel's team worktrees are under `%APPDATA%\chorus`, so every team agent reads it, lean or not. It tells agents to start swarms of up to 8 background agents. If you do not use Ruflo: `Rename-Item "$env:USERPROFILE\CLAUDE.md" CLAUDE.ruflo.md`. Uriel never touches that file.
  - **Old git worktrees in this repo.** `git worktree list` shows the ones under `.worktrees/` and `.claude/worktrees/` from earlier builds. To remove one whose work is merged: check `git -C <path> status --porcelain` prints nothing, then `git worktree remove <path>` (its branch is kept). The ones under your Orca workspaces are yours and in use.
- [ ] **Step 4: Verify** `pnpm exec prettier --check .` passes. **Commit** `docs: ADR 032 and the owner's list for the final release`.

---

### Task 8: Verify everything, audit the list, then ask about the release

- [ ] **Step 1: Verify the whole tree, one command at a time.** Each must pass; keep the counts for the report.
  - `pnpm build`
  - `pnpm lint`
  - `pnpm --filter @chorus/core exec vitest run --maxWorkers=2`
  - `pnpm --filter @chorus/server exec vitest run --maxWorkers=2` (about 6 minutes; read the suite's own exit code and summary line, not a wrapper's)
  - `pnpm --filter @chorus/web exec vitest run --maxWorkers=2`
  - `pnpm --filter @chorus/tui exec vitest run --maxWorkers=2`
  - `pnpm --filter @chorus/shell run test`
  - `pnpm --filter @chorus/web exec playwright test usageLayout --workers=1`
  - `node scripts/check-usage-totals.mjs`
- [ ] **Step 2: Look at it.** Run the built server on a temporary data folder with the web UI (`APP_DATA_DIR`, `APP_WEB_DIR` and `APP_PORT` in `.env.example`), open Settings and the Usage page in a browser, and take a screenshot of each in light and dark. Check with your own eyes: the Lean team agents switch is there and reads as written; the Usage page shows dollar values and names any unpriced model. Say in the report what you saw.
- [ ] **Step 3: Audit the Inventory.** For each of the 22 rows, write its result: the commit that did it, the ADR 032 line that decides it, or the `HUMAN_WORK_LIST.md` entry that hands it over. A BUILD row with no passing check is not done; say so plainly. Search the source this work added for leftovers: `git diff main...HEAD -- apps packages scripts | grep -n "^+.*\(TODO\|FIXME\|XXX\)"` must print nothing.
- [ ] **Step 4: Write the final report** (format below) and stop. **Ask the owner once:** "Push, merge, release and install 0.2.7?" Do nothing outward before a yes in your session.
- [ ] **Step 5: Only after a yes, release exactly as 0.2.6 was released.**
  1. Set the version to `0.2.7` in the nine places `chore: version 0.2.6` changed (`git show 74f0be6 --stat` lists them; in `Cargo.lock` only the `uriel-shell` entry). Commit `chore: version 0.2.7`.
  2. `pnpm run package:shell`. Its log must say `health ok, web UI served`. The installer is `release/Uriel-win-x64-setup.exe`, and the same bytes are at `apps/shell/src-tauri/target/release/bundle/nsis/Uriel_0.2.7_x64-setup.exe`; `sha256sum` both and confirm they match.
  3. Push the branch, open a PR to `main`, merge it with a merge commit, and confirm `git diff --stat <the commit you built> <the merge commit>` is empty.
  4. `gh release create v0.2.7 --target main --title "Uriel 0.2.7" --notes-file <notes>` with three assets: the two installers and `scripts/install.ps1`. Write the notes in the sections `gh release view v0.2.6` shows (what it is, the install command, New since 0.2.6, Checked, Not checked yet, Files, the SHA-256). Under New, say that the Usage page's dollar values are lower and why. Under Not checked yet, list every OWNER row truthfully.
  5. Download `https://github.com/kimbolt1109/chorus/releases/latest/download/Uriel-win-x64-setup.exe` and confirm its SHA-256 is the one you built.
  6. Install only when `Get-Process -Name Uriel -ErrorAction SilentlyContinue` prints nothing: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install.ps1`. If Uriel is running, ask the owner to quit it from the tray; never stop it. Then confirm the installed version is 0.2.7, that `%APPDATA%\chorus` still exists, and that after a minute `node scripts/measure-process-tree.mjs <pid of Uriel.exe>` is near 380 MB.

## Final report format

1. **Done:** one line per task with its commit and the check that proves it (command and result).
2. **Inventory audit:** the 22 rows with their results.
3. **Measured:** Task 2's two runs and Task 3's before and after, as numbers.
4. **Not run or not passed:** every step that was skipped, blocked or failed, with its output. A skipped step is named as skipped.
5. **Seen, not done:** anything noticed outside the Inventory, with evidence.
6. **For the owner:** the entries now in `HUMAN_WORK_LIST.md`, and the question from Task 8 step 4.
