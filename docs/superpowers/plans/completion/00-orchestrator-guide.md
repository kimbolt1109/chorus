# Chorus Completion Playbook — Master Orchestrator & Worker Guide

**Baseline commit:** `35b893a` on branch `feat/chorus-completion`
**Purpose:** Break the remaining Chorus scope into five completely specified, self-contained engineering streams (`01` through `05`) so lower-tier coding models can implement every change reliably and a senior reviewer model can verify, tighten, and integrate each stream cleanly.

> **Source of truth:** [Design spec](../../specs/2026-12-06-chorus-design.md) · [Implementation plan](../2026-12-06-chorus.md) · [Feature inventory](../../../research/t3-feature-inventory.md) · [Repo conventions](../../../../CLAUDE.md) · [Owner checks](../../../../HUMAN_WORK_LIST.md)

---

## 1. Execution Architecture & Order

Run the streams **in strict numeric order (`01 → 02 → 03 → 04 → 05`)** unless you explicitly run **Part A (Core + Migrations)** on the lead branch first and then fan out **Part B (Server)** and **Part C (Web)** of a single stream in parallel worktrees.

| Stream | File                                                                                 | SQLite Migration                      | Key Shared Files Touched                                                                                                                                                                                | Depends On           |
| ------ | ------------------------------------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| **01** | [01-team-pipeline-and-real-providers.md](01-team-pipeline-and-real-providers.md)     | None                                  | `packages/core/src/team/*`, `apps/server/src/domain/teams/*`, `apps/web/src/features/team/*`                                                                                                            | Baseline (`35b893a`) |
| **02** | [02-workflows-and-schedules.md](02-workflows-and-schedules.md)                       | **Migration #2** (`user_version = 2`) | `packages/core/src/automation/*`, `rpc.ts`, `wire.ts`, `streams.ts`, `migrations.ts`, `store.ts`, `httpServer.ts`, `index.ts`, `routes.ts`, `Sidebar.tsx`                                               | Stream 01            |
| **03** | [03-workspace-lifecycle.md](03-workspace-lifecycle.md)                               | None (JSON column + defaults)         | `packages/core/src/thread/threadModel.ts`, `rpc.ts`, `applyEvents.ts`, `projectService.ts`, `threadService.ts`, `terminalService.ts`, `Sidebar.tsx`, `ThreadActionsMenu.tsx`, `ThreadView.tsx`          | Stream 02            |
| **04** | [04-panels-and-source-control.md](04-panels-and-source-control.md)                   | None (uses `kv` + existing tables)    | `packages/core/src/protocol/rpc.ts`, `authService.ts`, `rpcRouter.ts`, `wsSession.ts`, `httpServer.ts`, `workspaceFiles.ts`, `githubCli.ts`, `Panel.tsx`, `DiffTab.tsx`, `FilesTab.tsx`, `Composer.tsx` | Stream 03            |
| **05** | [05-preferences-usage-maintenance-a11y.md](05-preferences-usage-maintenance-a11y.md) | **Migration #3** (`user_version = 3`) | `packages/core/src/preferences.ts`, `rpc.ts`, `migrations.ts`, `store.ts`, `threadTurnEvents.ts`, `logger.ts`, `useShortcut.ts`, `SettingsView.tsx`, `AppShell.tsx`, `vite.config.ts`                   | Stream 04            |

### Why this order works best for weaker models

- **Zero migration collisions:** Migration #2 belongs exclusively to Stream 02 (`workflows`, `workflow_runs`, `human_questions`, `scheduled_tasks`, `schedule_deliveries`). Migration #3 belongs exclusively to Stream 05 (`usage_records`).
- **Clean dependency flow:**
  - Stream 03 adds `linkedPr` on `ThreadSchema` and `autoSettle`; Stream 04 populates/manages `linkedPr` in the PR panel; Stream 05 makes `autoSettleDays`, `keepThreadsWithPr`, `boringSidebar`, and `workingSection` editable in Preferences.
  - Stream 04 introduces `Composer` chip insertion and `Diff` line comments/scopes; Stream 05 adds `diffLayout`, `diffHideWhitespace`, `colorblindDiff`, and keyboard shortcuts over the finished panel structure.
- **Optional intra-stream parallelism (faster with weaker workers):** Inside any single stream:
  1. **Step A (Lead or Worker A):** Implement the stream's `@chorus/core` contract + SQLite migration (if any), run `pnpm run build && pnpm --filter @chorus/core test`, and commit/approve the contract.
  2. **Step B (Parallel Workers B1 & B2 in separate worktrees):** Worker B1 implements `apps/server` against the approved `@chorus/core` dist; Worker B2 implements `apps/web` against the exact same `@chorus/core` dist and `RpcMethods` types.
  3. **Step C (Lead Review & Integration):** Merge B1 + B2, run the stream's full verification gate (`build → lint → test → e2e`), review against the rubric in §4, fix any gaps, and commit cleanly before starting the next stream.

---

## 2. Non-Negotiable Repo Guardrails (Read Before Every Stream)

Every worker **MUST** obey these rules. Violating them breaks automated tests (`apps/server/tests/architecture/conventions.test.ts`), ESLint, TypeScript strict mode, or Windows runtime behavior.

### 2.1 Architecture & Import Laws (enforced by `conventions.test.ts`)

1. **No `../` imports inside any app (`apps/server`, `apps/web`, `apps/desktop`).**
   - Always use the `@/` path alias (`@/domain/...`, `@/features/...`, `@/ui/...`, `@/lib/...`) for cross-folder imports.
   - Relative `./` imports are ONLY allowed within the **same folder**.
   - `../` is permitted **ONLY** inside `packages/core/src/`.
2. **Server layer arrows (strictly enforced):**
   - `src/index.ts` (composition root) → may import anything.
   - `src/api/*` → may import ONLY `@/domain/*`, `@/lib/*`, `@chorus/core`, and external packages. **NEVER** `@/infrastructure/*` or `@/config.js`.
   - `src/domain/*` → may import ONLY `@/domain/*`, `@/lib/*`, `@chorus/core`, and external packages. **NEVER** `@/api/*`, `@/infrastructure/*`, or `@/config.js`. Define ports (`*Port.ts` / `*Ports.ts`) in `domain/` and implement them in `infrastructure/`.
   - `src/infrastructure/*` → may import ONLY `@/domain/*`, `@/infrastructure/*`, `@/lib/*`, `@chorus/core`, and external packages. **NEVER** `@/api/*`.
   - `src/lib/*` → may import ONLY `@/lib/*`, `@chorus/core`, and external packages. **NEVER** `@/api/*`, `@/domain/*`, `@/infrastructure/*`, or `@/config.js`.
3. **Pure `@chorus/core`:**
   - **NEVER** import `node:*`, `@/*`, or `@chorus/*` inside `packages/core/src/`.
   - **NEVER** reference `process.env`, `process.argv`, `process.cwd`, or `process.exit` inside `packages/core/src/`.
   - Export all new public core modules from the single barrel `packages/core/src/index.ts`.
   - Use `.js` extensions on all relative ESM imports in `packages/core` and `apps/server` (ADR 002, NodeNext).
4. **No `process.env` outside `src/config.ts`:**
   - In `apps/server`, `apps/web`, and `apps/desktop`, `process.env` is forbidden outside `apps/<name>/src/config.ts`. Pass config values and `config.env` down from `src/index.ts`.
5. **No grab-bag filenames:**
   - **NEVER** create `utils.ts`, `helpers.ts`, `constants.ts`, `misc.ts`, or `common.ts` (or `.tsx`). Name every file by its domain concept (e.g., `scheduleClock.ts`, `keybindings.ts`, `composerDraftBus.ts`).
6. **No `@tests/` imports in production files:**
   - `@tests/` is test-only (ADR 005).
7. **File & folder discipline (`CLAUDE.md`):**
   - Split files at ~400 lines or ~7 public symbols; split folders at ~10 modules.
   - Strict TypeScript: `noUncheckedIndexedAccess` is on; **NO `any`** (use `unknown` and narrow).
   - No barrel `index.ts` inside `apps/*`.
   - No comment spam (no "what this line does", no apology comments, no AI narration).

### 2.2 SQLite & Event-Sourcing Laws

1. **Forward-only migrations (`apps/server/src/infrastructure/persistence/migrations.ts`):**
   - **NEVER** edit existing `MIGRATIONS[0]`. Always append a new entry at the end of `MIGRATIONS`.
   - Use plain `CREATE TABLE` (no `IF NOT EXISTS`) so reruns fail loudly.
2. **NEVER use `INSERT OR REPLACE` on parent tables:**
   - `sqliteStore.ts` enables `PRAGMA foreign_keys = ON`. `INSERT OR REPLACE` deletes and re-inserts the row, triggering `ON DELETE CASCADE` and wiping child rows (`runs`, `items`, `requests`, `team_tasks`, `team_messages`, `workflow_runs`, `schedule_deliveries`).
   - **ALWAYS** use `INSERT INTO ... VALUES (...) ON CONFLICT (...) DO UPDATE SET ...`.
3. **Synchronous transactions only:**
   - `store.transaction(fn)` and `unitOfWork.run(fn)` MUST be strictly synchronous and MUST NOT be nested. Never return a `Promise` from `fn`.
4. **Backward-compatible persisted JSON schemas:**
   - `sqliteReader.ts` validates every row on read with its `@chorus/core` Zod schema via `decodePayload`.
   - Any new field added to an existing persisted schema (`ThreadSchema`, `TeamTaskSchema`, `PreferencesSchema`, `DeviceSchema`) **MUST** have `.default(...)` or `.optional()` so databases written by `35b893a` load without throwing `AppError("internal")`.
   - Also keep `DEFAULT_PREFERENCES` in `packages/core/src/preferences.ts` in sync with every new `PreferencesSchema` field.
5. **Stream delivery symmetry:**
   - Every state mutation visible in the UI MUST run inside `unitOfWork.run((tx) => { ... tx.appendEvent(stream, event); })` so `StreamHub` broadcasts after commit.
   - Every stream event MUST be applied idempotently by a pure reducer in `packages/core/src/sync/` and wired in `apps/web/src/features/sync/topicStores.ts`.

### 2.3 Windows 11 & Security Laws

1. **Shell & processes:**
   - Always spawn native executables with `shell: false`, never `.cmd` shims, except when executing user-configured shell check/workflow commands through the existing `createCheckCommandRunner` pattern (which already handles cross-platform process-tree teardown with `taskkill /T /F` on Windows).
   - Compare filesystem paths case-insensitively on `process.platform === "win32"` after `path.resolve` / `realpath`.
2. **Error handling:**
   - Use `AppError` subclasses from `@chorus/core`: `NotFoundError`, `ValidationError`, `ConflictError`, `UnsupportedError`, `ProviderError`. Raise deep; catch at API/UI boundaries.
3. **UI Design System (ADR 006):**
   - Plain CSS only — **NO** Tailwind, **NO** CSS-in-JS, **NO** external component libraries.
   - Reuse existing primitives in `apps/web/src/ui/`: `Button`, `IconButton`, `Input`, `Select`, `Switch`, `Tabs`, `Pill`, `Kbd`, `Badge`, `Card`, `CodeBlock`, `DiffView`, `EmptyState`, `Meter`, `ProviderBadge`, `Spinner`, `Icon` (see verified 57-icon list in each stream), `Dialog`, `Toast`/`useToast`, `Tooltip`.
   - Use ONLY tokens from `apps/web/src/ui/tokens.css` (dark default + `[data-theme="light"]` full support). Do not hardcode raw hex colors.
4. **Credentials & Privacy:**
   - Never read, copy, or forward provider CLI OAuth tokens/credential files.
   - Never expose `APP_SESSION_TOKEN` to child processes.

### 2.4 Mandatory Build & Verification Order (PowerShell 5.1)

`apps/server` and `apps/web` type-check and test against compiled `packages/core/dist` and `apps/server/dist` (for E2E/smoke). Always run in this exact order (using `;` in PowerShell 5.1, NEVER `&&`):

```powershell
pnpm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm run lint; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm run test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --filter @chorus/web run test:e2e; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --filter @chorus/desktop run test:smoke; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

To iterate quickly on one package during development:

```powershell
pnpm --filter @chorus/core build
pnpm --filter @chorus/server test -- src/domain/automation/
pnpm --filter @chorus/web test -- src/features/automation/
```

---

## 3. Standard Prompt Templates

### 3.1 Worker Dispatch Prompt Template (for weaker models)

Copy and fill in `[STREAM_FILE]` and `[SCOPE]` (`full stream`, `Part A: Core`, `Part B: Server`, or `Part C: Web`):

```markdown
You are implementing **[STREAM_FILE]** (scope: **[SCOPE]**) in `C:\Side projects\t3` on branch `feat/chorus-completion`.

## Mandatory reading before writing any code

1. `CLAUDE.md`
2. `docs/superpowers/plans/completion/00-orchestrator-guide.md`
3. `docs/superpowers/plans/completion/[STREAM_FILE]`
4. Every existing file listed under "Existing files to read first" in the stream spec.

## Rules (strict Fable worker contract)

- Implement ONLY what is specified in `[STREAM_FILE]` for `[SCOPE]`. Do not refactor unrelated code.
- Obey every exact type name, Zod schema field name, RPC method name, SQL table/column name, route path, and CSS token in the spec. Do not invent renamed variants.
- Never delete, skip, weaken, or special-case an existing test to make checks pass.
- Ship unit tests alongside every new public module, integration tests through `createChorusApp()` (never hand-wired graphs), and the Playwright E2E test(s) specified in the stream.
- Run `pnpm run format` (if needed), then `pnpm run build`, `pnpm run lint`, `pnpm run test`, and `pnpm --filter @chorus/web run test:e2e` (for full stream / web).
- If anything blocks you or contradicts the spec/existing tests, stop modifying that part and report it under "Needs a decision".

## Required final report format

1. **Changed files** (created + modified, with one-line summary each)
2. **Verification commands & real output** (exact command, exit code, test counts — never claim passing without running)
3. **ASSUMPTION:** lines (if any)
4. **Flagged, not fixed** (issues noticed outside scope)
5. **Needs a decision** (contradictions or blockers)
```

### 3.2 Lead Reviewer Prompt Template (for the strong reviewer model)

After a worker completes a stream, run the lead reviewer with this prompt:

```markdown
Review the completed worker diff for `docs/superpowers/plans/completion/[STREAM_FILE]` in `C:\Side projects\t3`.

1. Inspect `git status` and `git diff` completely (do not trust the worker's summary alone).
2. Audit against:
   - Every acceptance criterion and "Lead Review Focus" item in `[STREAM_FILE]`
   - Backward compatibility of persisted SQLite schemas and existing JSON rows
   - Security boundaries (loopback-only checks, symlink containment, device permission enforcement, HMAC/rate limits, read-only reviewer/judge locks)
   - Crash / restart recovery races and Windows path/process-tree safety
   - `CLAUDE.md` layering, file sizes (~400 lines), Studio CSS tokens (dark + light), WCAG keyboard/focus/ARIA quality
   - Test quality: verify tests assert real behavior and did not weaken, skip, or hardcode around failures
3. Fix every real defect directly (or send concise fix instructions back to the worker).
4. Re-run `pnpm run build`, `pnpm run lint`, `pnpm run test`, `pnpm --filter @chorus/web run test:e2e`, and (after Stream 05 or any desktop change) `pnpm --filter @chorus/desktop run test:smoke`.
5. Commit the verified stream cleanly on `feat/chorus-completion` with a conventional commit message before moving to the next stream.
```

---

## 4. Lead Review Gate Checklist (Applied After Every Stream)

Before accepting and committing any stream, the lead reviewer verifies every box:

- [ ] **Schema compatibility:** Old SQLite DB fixtures (from `35b893a`) open cleanly and migrate forward without error; all new fields on existing Zod schemas have defaults or are optional.
- [ ] **No `INSERT OR REPLACE`:** Grep diff for `INSERT OR REPLACE` — must be 0 hits.
- [ ] **Architecture conventions green:** `apps/server/tests/architecture/conventions.test.ts` passes untouched.
- [ ] **No skipped/weakened tests:** Diff contains no `.skip`, `test.fixme`, lowered assertions, or swallowed errors.
- [ ] **No UI slop or CSS leaks:** Uses `tokens.css` variables, works in both dark and light themes, respects mobile breakpoint (`<= 819px`), has accessible labels (`aria-label` / `<label>` / `role`) and keyboard focus handling.
- [ ] **Replay & E2E verified:** All pre-existing Playwright E2E tests plus the stream's new E2E test(s) pass against the built server (`apps/server/dist` + `apps/web/dist`).
- [ ] **Clean git diff:** No stray temp files, `.omc` artifacts, or unformatted code (`prettier --check .` passes).

---

## 5. Final Project Closeout Procedure (After Stream 05)

Once all five streams (`01` through `05`) are reviewed and committed on `feat/chorus-completion`:

1. **Write ADRs** for the major hard-to-reverse decisions introduced across Streams 01–05:
   - `docs/adr/012-pipeline-topology-and-stage-recovery.md`
   - `docs/adr/013-durable-workflows-and-schedules.md`
   - `docs/adr/014-local-preview-proxy-and-file-write-permissions.md`
2. **Update docs truthfully:**
   - Update `docs/superpowers/plans/2026-12-06-chorus.md` marking every completed acceptance row with its real verification evidence and test counts.
   - Update `README.md` with brief instructions for Workflows/Schedules, Scratch threads, Preview/PR/Editor panels, Usage page, and Keybindings.
   - Update `HUMAN_WORK_LIST.md`: keep any still-unverified owner-only checks (Claude Code live turn if weekly quota has not reset, OpenCode live turn if no model has quota, physical phone over LAN/Tailscale) clearly and honestly documented; remove any item only if verified live with real output.
3. **Run two consecutive clean Windows acceptance rounds:**
   - Round 1 & Round 2:
     - `pnpm run build` (verify Vite emits **zero** >500 kB chunk warnings)
     - `pnpm run lint`
     - `pnpm run test`
     - `pnpm --filter @chorus/web run test:e2e`
     - `pnpm --filter @chorus/desktop run test:smoke`
4. **Do NOT `git push`** without explicit user approval. Leave `feat/chorus-completion` clean with all commits verified locally.

---

## 6. Explicit Non-Goals (Never Implement in Any Stream)

- No `[t3-cloud]` services: T3 Connect tunnel/relay, hosted `app.t3.codes`, app-store mobile push/Live Activities/widgets, product telemetry, guest share links, prompt links.
- No Jira, Linear, or 1Password integrations (design spec §2).
- No macOS-only or Linux-only OS integrations (Apple Speech, iOS Simulator, systemd OOM protect, Safari cookie import, default browser registration).
- No lifting or forwarding provider CLI credentials or bypassing quota limits.
