# v2 Wave 4: server services behind the new contract, and the Tauri shell

> For agentic workers: the plan is pre-approved by the orchestrator. Do your one task, in your own
> worktree, and nothing else. Spec: `docs/superpowers/specs/2026-12-08-chorus-v2-design.md`.
> Master plan and global constraints: `docs/superpowers/plans/2026-12-09-chorus-v2.md` (read its
> "Global constraints" section first; every task here includes them).

**Product name.** The app is now called **Uriel** in user-visible text (commits 750ad6f, ec63de3).
Package names (`@chorus/*`), env vars (`APP_*`), identifiers and file names stay as they are.

**Who wires what.** Workers build services, ports and infrastructure in their own files. They do
NOT edit `packages/core/**`, `apps/server/src/index.ts`, `apps/server/src/api/rpcRouter.ts` or
`apps/server/src/api/httpServer.ts`; the orchestrator adds the RPC methods and wires every service
after merging. So each service's public methods mirror the RPC shapes already defined in
`packages/core/src/backends/backendContract.ts` (`BackendRpc`), `packages/core/src/timers/timerContract.ts`
(`TimerRpc`) and `packages/core/src/usage/usageSummary.ts`, taking the parsed params object and
returning the result object.

**Tests.** Run only your own test files plus `pnpm --filter <pkg> run lint`; do not run the whole
suite (five workers run at once and full suites flake under load). Run `pnpm exec prettier --check`
on every file you touched. TDD: write the test, see it fail, make it pass.

---

## Task 12: usage summary service and session ledger (Sonnet)

Files: create `apps/server/src/domain/usage/usageSummaryPort.ts`,
`apps/server/src/domain/usage/usageSummaryService.ts` (+ colocated test), modify
`apps/server/src/domain/threads/*` only where the session ledger hook goes, create
`apps/server/tests/integration/usage/usageSummaryService.test.ts`.

1. `usageSummaryPort.ts` exports
   `interface UsageSummaryServicePort { summary(params: { range: UsageSummaryRange }): UsageSummary; rescan(): Promise<UsageScanState>; }`
   (types from `@chorus/core`).
2. `class UsageSummaryService implements UsageSummaryServicePort` with deps: the `Store` subset it
   needs, an `ExternalUsageScanner` (existing, `domain/usage/externalUsageScanner.ts`), a
   `getPreferences(): Preferences` (for `customPrices`), `now(): Date`, and whatever
   `UsageSummaryInput` (`domain/usage/usageSummary.ts`) needs for Chorus's own records (read that
   type; Antigravity counts only Chorus's own records, rule in wave-3.md Task 10).
   `summary()` calls the pure `summarizeUsage`. `rescan()` runs one scan and returns the scan state.
3. `start({ intervalMs = 600_000, firstDelayMs = 5_000 })` / `stop()`: periodic background scans.
   Never two scans at once (a rescan during a scan awaits the running one). A failing scan is
   logged with `getLogger` and never throws out of the timer. `stop()` clears timers and awaits
   the running scan.
4. Session ledger (spec section 11 rule 2): whenever a provider session id becomes known for a
   Chorus thread or team task (find where adapter `session.updated` events are handled), call
   `store.recordProviderSession({...})` with that source and id, so "via Chorus" can be matched.
   Map provider kind to `ExternalUsageSource`: claude -> `claude_code`, codex -> `codex`,
   acp flavor opencode -> `opencode`, acp flavor agy/antigravity -> `antigravity`; others are
   skipped. Inject this as a small callback/port; do not import infrastructure into domain.
5. Tests: unit tests with fakes (scan serialisation, failing scan logged not thrown, ledger mapping);
   integration test with a real temp SQLite store and temp folders holding a few Claude Code and
   Codex JSONL rows (copy the shapes from the existing reader tests), asserting `summary({range:"all"})`
   totals and that a recorded session makes its rows count as via Chorus.

## Task 13: backends service, token vault, Switchboard import (Sonnet)

Files: create `apps/server/src/domain/backends/tokenVault.ts`, `backendServicePort.ts`,
`backendService.ts` (+ tests), `apps/server/src/infrastructure/backends/dpapiVault.ts` (+ test),
`switchboardImport.ts` (+ test), tests for the existing Codex, OpenCode and Qwen adapters in
`apps/server/src/infrastructure/backends/`, and
`apps/server/tests/integration/backends/backendService.test.ts`. Spec section 19.

1. `interface TokenVault { protect(plain: string): Promise<string>; unprotect(sealed: string): Promise<string>; }`
2. `DpapiTokenVault` (Windows): encrypt with DPAPI CurrentUser scope through
   `powershell.exe -NoProfile -NonInteractive -Command` using
   `[System.Security.Cryptography.ProtectedData]`; the plaintext goes over **stdin, never argv**;
   output is base64. On non-Windows it throws an `AppError` subclass saying the vault needs Windows.
   Its test runs only on win32 (`it.runIf(process.platform === "win32")`) and round-trips a value.
3. `BackendService` implements every `BackendRpc` method as a method with the same name after the
   dot (`list`, `save`, `remove`, `clone`, `test`, `reveal`, `useEverywhere`, `importSwitchboard`),
   with the exact param/result shapes from `backendContract.ts`. It uses the store's backend
   methods, the vault, the existing per-CLI adapters in `infrastructure/backends/` (through the
   `CliAdapter` port in `domain/backends/backendPorts.ts`), and an `EndpointProber` for `test`
   (implement `infrastructure/backends/httpEndpointProber.ts` with `fetch` + `AbortSignal.timeout`
   if none exists).
4. Token rules (spec 19.3 rule 1): every result carries only the masked token; `reveal` is the
   only method returning plaintext (the router restricts it to the host). A test serialises every
   result of every method and asserts the plaintext token never appears; another asserts no log
   line contains it (capture the logger).
5. `importSwitchboard()` reads `~/.switchboard/state.json` (home dir injected for tests), creates
   backends with tokens sealed by the vault, and maps selections. Read the owner's app
   `C:\Side projects\api` (read only) for that file's shape.
6. Integration test against temp home folders: save, test (fake prober), select everywhere,
   remove; keys the patcher does not own keep their values; TOML and JSONC comments survive.
7. Out of scope: passing a backend to a single Chorus session ("In Chorus" path, spec 19.4).

## Task 14: timers service and delivery (Sonnet)

Files: create `apps/server/src/domain/timers/timerServicePort.ts`, `timerService.ts`,
`timerDelivery.ts` (+ tests), and `apps/server/tests/integration/timers/timerService.test.ts`.
Spec section 20. Existing engine: `domain/timers/clockTimerManager.ts`; targets:
`infrastructure/timers/compositeTerminal.ts`.

1. `TimerService` implements every `TimerRpc` method as a same-named method (`list`, `create`,
   `sendNow`, `retry`, `cancel`, `cancelAll`, `targets`, `focusTarget`) with the shapes in
   `timerContract.ts`. Timers persist through `store.saveTimer/listTimers/getTimer`; history is
   kept (sent, cancelled and failed timers stay listed, newest first).
2. `start()` reloads pending timers and arms them (a time already past fires once at start);
   `stop()` disarms. Keep the engine's clock rules and watchdog as they are.
3. `timerDelivery.ts`: one `deliver(target, message)` that routes by `target.kind`:
   `thread` -> the thread service's send (as a normal turn), `team` -> the team service's post,
   `chorus_terminal` -> the terminal service's input (append `\r`), `orca_terminal` and `console`
   -> the composite terminal adapter. Depend on the existing domain ports
   (`ThreadServicePort`, `TeamServicePort`, `TerminalServicePort`) and a terminal-target port; read
   their exact method names. Each target gets its own result; one failing target makes the timer
   `partly_sent` (or `failed` if all fail), per the contract's states.
4. `limit_reset` trigger: the fire time is the named profile's quota reset time from the provider
   registry (`ProviderRegistryPort`); if unknown, the timer stays scheduled with `fireAt: null`
   and is re-resolved when providers update (expose `refreshLimitResets()`).
5. `targets()` lists Chorus threads (not archived), team runs that are running, open Chorus
   terminals, and the composite adapter's Orca terminals and consoles (a failing source is skipped).
6. Integration test with a fake clock and fake targets: create, fire, retry a failed target, cancel,
   cancel all, survives a restart (new service on the same SQLite file), and a limit-reset timer.

## Task 15: council runtime: SQLite council store and provider turn runner (Sonnet)

Files: modify `apps/server/src/infrastructure/persistence/migrations.ts` (add migration 7 only),
create `apps/server/src/infrastructure/persistence/sqliteCouncilStore.ts` (+ integration test in
`apps/server/tests/integration/persistence/`), create
`apps/server/src/infrastructure/council/providerCouncilTurnRunner.ts` (+ test).
Ports are in `apps/server/src/domain/council/councilPorts.ts` (already merged; do not change them).

1. Migration 7: `councils (id TEXT PRIMARY KEY, project_id TEXT, state_json TEXT NOT NULL,
   created_at TEXT NOT NULL, updated_at TEXT NOT NULL)` and `council_events (council_id TEXT NOT NULL,
   seq INTEGER NOT NULL, event_json TEXT NOT NULL, PRIMARY KEY (council_id, seq))`. Pin migration
   tests the way `ba56e08` did (no `MIGRATIONS.slice(0, -1)`).
2. `SqliteCouncilStore implements CouncilStore`: `appendEvent` writes the event and the new state in
   one transaction; `listCouncils(projectId?)` newest first; states parse through `CouncilSchema`.
3. `ProviderCouncilTurnRunner implements CouncilTurnRunner`: runs one isolated, read-only prompt on
   `request.model` through the provider registry and adapters (read how the team engine starts a
   worker session and collects its final text and token usage; reuse that path, read-only/plan
   permission mode, no file writes). Returns `rawText`, `inputTokens`, `outputTokens`, `threadId`
   (the provider session id or null). Honors `request.signal` by interrupting the session. Its
   test uses the replay adapter or a fake adapter.
4. The council's own turns should be visible in usage as Chorus's: if Task 12's ledger hook is not
   reachable from here, record nothing and say so in your report.

## Task 16: Uriel in the remaining user-visible text (Haiku)

Files: user-visible strings only, in `apps/web/src/**` (for example `GettingStarted.tsx`),
`apps/web/public/sw.js`, `apps/web/tests/e2e/*.spec.ts`, `apps/desktop/src/**` (window and tray
titles, dialogs), and `apps/server/src/**` notification titles. Replace the product name "Chorus"
with "Uriel" where a person reads it. Do not touch package names, imports, env vars, ids, file
names, the data folder, `docs/**`, `packages/core/**`, `index.ts`, `rpcRouter.ts` or `httpServer.ts`.
Update any test that asserts the old text (an intended behaviour change). Run the web and desktop
package tests that you touched plus both lints; list every file changed in the report.

## Task 17: Tauri shell, spike and parity (Sonnet)

Spec section 12 (read all of it) and `apps/desktop/src/main.ts` (the Electron shell to match).

1. New workspace package `apps/shell` (name `@chorus/shell`): Tauri 2, Rust in
   `apps/shell/src-tauri/` with one module per job (`server.rs`, `tray.rs`, `notify.rs`,
   `window.rs`). ASSUMPTION recorded by the orchestrator: a new package instead of converting
   `apps/desktop`, so Electron keeps working until parity is proven; Electron is removed later.
2. Pick and pin the current Tauri 2 plugins (single-instance, window-state, notification, opener;
   tray is built in), commit `Cargo.lock` and the pnpm lock.
3. `server.rs`: start `node` with the built server (`apps/server/dist/index.js`) and
   `APP_SHELL_STDIO=1` plus the same env the Electron shell passes (data folder, token, port);
   read stdout JSON lines (`chorus.ready`, `chorus.notify`, `chorus.busy`, see
   `apps/server/src/infrastructure/process/shellStdio.ts`), write `chorus.shutdown` and
   `chorus.window` on stdin; check `/api/health` before showing the window; no console window
   (`CREATE_NO_WINDOW`); kill the child tree on exit (job object).
4. Parity items 1, 2, 3, 5, 6, 7 (show the notification; clicking it navigates the window to the
   route), 8 and 9 of spec 12.3. Item 4 (`APP_QUIT_MODE=confirm`) uses the `chorus.busy` count.
5. Scripts in `apps/shell/package.json`: `dev`, `build` (`tauri build`, NSIS per-user), `test`
   (`cargo test`), `lint` (`cargo clippy -- -D warnings` and `cargo fmt --check`).
6. Spike numbers into `docs/research/tauri-spike.md`: installer size, installed size, idle memory
   of the shell process, cold start to window shown, each next to v0.1.2's Electron figure if you
   can measure it. Whether a notification click reaches the app needs a person: write the exact
   check into `HUMAN_WORK_LIST.md` instead of claiming it.
7. Out of scope: bundling `node.exe` into the installer, the updater, removing Electron, the orb.
