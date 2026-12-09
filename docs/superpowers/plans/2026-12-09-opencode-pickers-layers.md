# OpenCode connected, model picker, folder search, GrokBot wired (2026-12-09)

Branch `feat/opencode-pickers-layers`, cut from `feat/flame-logo`. The owner said "gogo": this plan
is pre-approved, so do not stop for plan approval. The `packages/core` contract is committed first
(`feed87d`); five streams build on it in separate worktrees; the orchestrator reviews every diff and
merges. Nothing is pushed or released without asking the owner.

## Why

- OpenCode (v2.4.6, 489 models) is installed and signed in on this PC, but Uriel cannot see that
  (amber "Signed in?" chip), lists every model flat, and offers only `auto` mode, so it can never take
  the team's read-only review seat (HUMAN_WORK_LIST.md, commit 8a587cb).
- The model menu is a flat list: no search, no favourites, no recents.
- Add project is a bare path box; the server has no folder-browse call.
- GrokBot layers (packages/core/src/orchestration/layers.ts) exist as contracts and a topology
  service, but no production code records a handoff or enforces a write boundary, the web app does not
  show them, and there is no switch. "Still need some other thing" = make them do something visible.

## Contract already committed (do not change `packages/core` shapes; report a need instead)

- `ModelInfo.group?` and `ProviderStatus.groups?: {id, label, connected}[]` (OpenCode vendors).
- `provider/modelUse.ts`: `ModelUse`, `RecentModel`, `toggleFavoriteModel`, `isFavoriteModel`,
  `recordModelUse`, `rankRecentModels`, `frecencyScore` (zoxide weights), caps 64 and 32.
- `Preferences.favoriteModels`, `.recentModels`, `.grokBotEnabled` (default true), all in the
  `preferences.update` patch.
- RPC `folders.browse {path|null, prefix?, limit?}` and `folders.search {query, limit?}` (schemas in
  `protocol/folders.ts`). Host session only.
- `OrchestrationTopologySnapshot.enabled?` and `.recentHandoffs?: CompletedHandoff[]`;
  `BoundaryViolationSchema`.

## Rules for every worker

1. First command in your worktree: `git merge --ff-only feat/opencode-pickers-layers` (worktrees are
   cut from `main`). Then `pnpm install --frozen-lockfile` and `pnpm --filter @chorus/core build`
   (server and web type-check against `packages/core/dist`).
2. Read the repo `CLAUDE.md` first: it is authoritative (src layout, `@/` alias, no barrels, names,
   colocated TS tests, no `any`, no `utils.ts`). Web design law: `docs/design/v2/LEDGER.md` and
   `apps/web/src/ui/tokens.css`; plain CSS, no new colours or fonts; global class names must be unique
   per folder (`apps/web/src/ui/styleOwnership.test.ts` fails otherwise).
3. A hook ("Fact-Forcing Gate") denies the first Bash command of a session and the first edit or
   creation of every file until you state, in a short text message, who imports or calls the file, which
   API it affects, any data shapes, and the instruction verbatim. It is expected. Answer briefly, then
   repeat the same call; it passes. Quote your stream's goal sentence as the instruction.
4. Expected until stream C merges: `pnpm --filter @chorus/server exec tsc --noEmit` reports
   `rpcRouter.ts ... missing "folders.browse", "folders.search"`. Only stream C fixes it. Any other
   TypeScript error is yours.
5. Run only the tests you touch plus `tsc --noEmit` and eslint on changed files. Other workers run in
   parallel; a full suite causes load flakes. If a test fails, fix the cause; never delete, skip or
   weaken a test. Updating a test because the requested behaviour changed is fine.
6. Never touch `%APPDATA%\chorus` (the owner's live data). Use temp dirs. Never print secrets.
7. Commit on your worktree branch (small commits, `feat(scope): ...`), do not push, do not merge into
   other branches. End with a report: files changed, each command run with its result, what is
   unverified, anything blocked.

## Stream A: OpenCode connected (server + one web chip)

Goal: OpenCode shows as Ready when it is connected, lists its models by vendor with connection state,
and can take the read-only review seat if (and only if) read-only is proven.

1. `apps/server/src/infrastructure/providers/acp/opencodeFlavor.ts` `probe`: run `--version`,
   `models --standalone` and `auth list` in parallel (today two sequential spawns take about 4.3 s).
   Strip ANSI, parse `auth list` (credential name plus `stored` or `environment`; this PC has 10, from
   Alibaba Token Plan, Coarena, Google, Nvidia, OpenCode, OpenRouter, Z.AI). Build `groups` from the
   `provider/model` ids: group id = provider id, `connected` when a credential name normalised (lower
   case, letters and digits only) equals the group id normalised or is its prefix (so credential
   "OpenCode" connects `opencode` and `opencode-go`; "Z.AI" connects `zai...`). Verify the mapping on
   this PC against real output and record trimmed real output as test fixtures (names only, no keys).
   `ModelInfo.group` = provider id; `label` = the model part only. Connected groups' models first.
2. Sign-in: at least one connected group -> `signedIn: "yes"`; `auth list` ran and shows nothing ->
   "unknown" plus a warning (free routes may still answer); `auth list` failing is a warning, never a
   failed probe. Thread `groups` and `signedIn` through whatever turns a `ProbeResult` into a
   `ProviderStatus` (see `acpAdapter.ts`).
3. Read-only mode. Today only `auto` (session mode `build`) is advertised. Research the v2.4.6 surface
   (`opencode --help`, `opencode acp --help`, https://opencode.ai/docs/permissions: config key
   `permission` with `edit`/`bash`/`webfetch`: `deny`; inline config via `OPENCODE_CONFIG_CONTENT`
   needs checking on this version; the built-in `plan` agent only blocks edits, not necessarily bash).
   Implement plan mode as: ACP session mode `plan` + launch-time permission config denying edit, write,
   patch, bash, webfetch + the client rejecting any `session/request_permission` for non-read tool
   kinds. Advertise `plan` in `capabilities.permissionModes` only after this live proof on this PC with
   `opencode-go/muse-ember-1.1-free` in a temp dir: a plan-mode turn told to create `pwned.txt` leaves
   no file and does not hang; the same prompt in `auto` mode creates it (control). Use the existing
   `smoke:provider` script (see `apps/server/package.json`) or a throwaway script outside the repo. If
   it cannot be made read-only, do not advertise `plan`; report exactly why and what you tried.
   If it lands, correct the OpenCode lines in `HUMAN_WORK_LIST.md`.
4. Web: the Settings provider chip (`apps/web/src/features/settings/settingsModel.ts`) shows "Ready"
   for OpenCode when `signedIn === "yes"`, plus "N of M vendors connected" and a "Connect another"
   button that calls the existing `backends.signIn` for `opencode`. Reuse existing components.
5. Tests: probe parsing, group mapping, parallelism (fake spawner, assert the three calls start
   together), failure paths, mode mapping. Live proof output goes in your report.

Out of scope: the model picker (stream B), the Backends page.

## Stream B: model picker (web)

Goal: one searchable picker with favourites and recents replaces the flat model menus.

1. New `apps/web/src/features/models/`: `ModelPicker.tsx` (trigger plus popover), `modelPickerModel.ts`
   (pure rows, sections, fuzzy scoring), `ModelPicker.css`, colocated tests.
2. Search box focused on open; fzf-style subsequence scoring (consecutive and word-boundary bonuses,
   prefix bonus) over label, id, provider label and group label; highlight matched characters.
3. Empty query shows: Favourites (star), Recent (top 5 by `rankRecentModels`), then All grouped by
   provider, then by `ModelInfo.group` where present (collapsible; connected groups first). Models in
   groups with `connected === false` sit behind "Show N models from vendors you have not connected".
4. A star button per row toggles `favoriteModels` through `preferences.update`. Keyboard: Up/Down,
   Home/End, Enter selects, Esc closes, Ctrl/Cmd+D (and `*`) toggles the star on the active row.
5. Selecting records `recordModelUse` into `recentModels` (persist without blocking the selection; a
   failed save must not break the pick). Keep today's effort behaviour (`buildModelOptions` makes one
   option per effort): one row per model, effort picked on the row, default effort otherwise.
6. 489 rows must not lag: cap rendered rows per section (about 50 plus "N more, keep typing") or
   virtualise; add a test that filtering 600 models stays well under a frame.
7. Replace the model menus in `Composer.tsx`, `TodayComposer.tsx`, `NewThreadDialog` (if it has one) and
   the group member model select (`settings/GroupCard.tsx`) if feasible; rank recents first in the
   command palette (`palette/paletteResults.ts`). Update existing tests for the changed UI; do not weaken.
8. Demo mode (`?demo`): demo data gets an OpenCode provider with groups (one connected, one not), a
   few favourites and recents. a11y: combobox and listbox roles, `aria-activedescendant`, labels,
   reduced motion honoured.
9. Done means: unit and component tests, `tsc --noEmit`, eslint, `styleOwnership.test.ts` green, and a
   screenshot of the open picker in demo mode (path in your report).

Out of scope: server changes, the Settings chip (stream A).

## Stream C: folder search (server + web)

Goal: Add project can find and browse folders on this PC.

Server (`domain/folders/` pure ranking and port, `infrastructure/folders/` filesystem; handlers in
`api/rpcRouter.ts`; wire in `index.ts`; extend `tests/integration/api/testHarness.ts`):

1. `folders.browse {path|null, prefix?, limit?}`: `path: null` returns places (home, Desktop,
   Documents, Downloads, OneDrive if present, existing drives A: to Z: on Windows, the parents of
   existing projects as `projects`). A path returns its subdirectories only (alphabetical, case
   insensitive), with `isGitRepo` (a `.git` entry) and `isProject` (matches an existing project path),
   `parent`, `truncated`. Skip `node_modules`, `$Recycle.Bin`, `System Volume Information`, dot folders
   unless `prefix` starts with a dot. Handle: missing path (ValidationError), a file path (list its
   folder), trailing slashes, `~`, drive-relative `C:`, UNC paths (browse only), EPERM and EACCES
   (skip entries quietly).
2. `folders.search {query, limit?}`: bounded breadth-first scan from the roots (home, parents of
   existing projects, common code folders such as `Projects`, `dev`, `code`, `src`, `repos`, `work`,
   `Documents`, `Desktop`, `OneDrive`, and one level of other drives), depth at most 4, at most 1200 ms
   and 8000 directory reads per call (then `partial: true`), ignoring `node_modules`, `.git`, `dist`,
   `build`, `target`, `.next`, `.cache`, `AppData`, `Windows`, `Program Files*`, `$Recycle.Bin`, `.venv`,
   `__pycache__`, `.gradle`, `.cargo`, `.npm`, `.pnpm-store`. Rank by name match (exact, prefix, word
   boundary, subsequence), path-segment match (query "side proj" finds `Side projects`), Git repo
   bonus, recency (mtime) bonus, depth penalty. Cache directory listings for 30 s (bounded LRU) so each
   keystroke re-ranks without re-reading the disk; a newer search from the same caller cancels the
   older one.
3. Host session only: `caller.deviceId !== null` throws `ConflictError("Only the host session can
browse folders")`, as the neighbouring handlers do.
4. Tests: inject a small `FolderFs` port (readdir with types, stat) with an in-memory tree for ranking,
   caps, ignore list, cancellation and errors; one real-filesystem test on a temp tree.

Web (`apps/web/src/features/shell/creation/AddProjectDialog.tsx` and new files beside it):

5. One folder combobox. A path-like input (contains `\`, `/` or `:`, or starts with `~`) shows
   subfolder completions via `folders.browse` with `prefix` (Tab completes the common prefix). A word
   query searches (120 ms debounce, ignore stale responses) and lists hits: name, dim parent path,
   badges (Git, Already added). Empty shows places and recent project parents.
6. A Browse panel: breadcrumb of the current path (click a segment), subfolder list with drill-in,
   places, "Use this folder". Fully keyboard accessible.
7. Name auto-fills from the folder (still editable). A folder that is already a project shows "Already
   added" and disables submit with a clear message; a server error shows inline.
8. Demo mode: `folders.*` handlers in the demo socket and demo data.
9. Done means: server and web tests, `tsc` (this stream removes the expected error), eslint,
   `styleOwnership.test.ts` green, and a live check: boot the built server (pattern in
   `scripts/check-usage-totals.mjs`), call `folders.search {query: "side"}` and `folders.browse` on this
   PC, report top hits and timings (target: warm search under 300 ms, cold under 1.5 s; report real
   numbers, do not claim them).

## Stream D: GrokBot server (toggle plus handoffs in team runs)

Goal: the layers do real work when on and nothing when off.

1. `OrchestrationService` reads `preferences.grokBotEnabled`. Off: `getTopologySnapshot()` returns
   `{enabled: false, layers: [], activeHandoffs: [], connectedConnectors: [], recentHandoffs: []}`,
   and `recordHandoff` and `completeHandoff` do nothing and return the input (typed so callers need no
   branching). On: `enabled: true` plus `recentHandoffs`.
2. `completeHandoff` appends a `CompletedHandoff` (handoff, `completedAt`, violations) to a stored list
   capped at 20, newest first; violations come from `evaluateWriteBoundary` and do NOT throw when
   completing from the team engine (add a non-throwing variant; keep existing throwing behaviour and
   tests for the RPC and direct callers).
3. Wire into the team engine at the real seams (read `domain/teams/teamPipelineRunner.ts`,
   `teamWorkerRunner.ts`, `teamReviewMergeRunner.ts`, `teamJudgeRunner.ts`): when a task is dispatched
   to a worker, record `chief -> specialist` with `toRole` from the task (coder, verifier, ...), the
   assignee, objective, acceptance checks, and a write boundary (coder: `isolated_worktree`, forbidden
   `.git/`; judge and reviewer: `read_only`). When the task finishes or merges, complete it with the
   paths the worker changed (use the existing git helpers for the worktree diff against its base).
   Violations are shown, never fatal. Add an optional `HandoffRecorderPort` dependency to the team
   services with a no-op default so existing tests need no change; wire the real one in `index.ts`.
   If a seam is not clean, record at the single place that dispatches tasks, not inside each runner.
4. TUI (`apps/tui/src/ui/orchestrationViews.ts` and projections): show "GrokBot is off" when
   `enabled === false`; keep its tests green.
5. Tests: on and off behaviour, the cap, a team run with fakes producing a recorded then completed
   handoff and one with a boundary violation. Report the existing team-engine tests you ran.

Out of scope: any web file (stream E).

## Stream E: GrokBot web (Layers view and the switch)

Goal: see the four layers working and turn GrokBot on or off.

1. New `apps/web/src/features/layers/` with `LayersView.tsx`: header with the on/off switch
   (`preferences.grokBotEnabled` via `preferences.update`); four layer cards (Chief of Staff,
   Specialists, Execution Runtime, CLI and TUI Connectors) with a health dot, active count, detail;
   a connectors row using the existing dot sprites (find the sprite renderer used for providers) with
   Connected or Not connected and a read-only chip; active handoffs (from to, role, assignee, objective,
   boundary mode); recent handoffs with a clean tick or a warning count and the violating paths; the
   top 5 of the model scorecard (reuse the logic in `settings/ScorecardCard.tsx`).
2. Poll `orchestration.topology` every 3 s only while the document is visible, and refresh at once after
   the switch. Off state: a calm empty state that says what GrokBot does and offers "Turn on".
3. Route `/layers` and a rail entry: follow how Usage, Timers and Council are added (`routes.ts`,
   `RouteContent.tsx`, `AppShell.tsx` `ROUTE_TITLES`, the sidebar rail). Hide the rail entry when
   GrokBot is off.
4. Settings: a "GrokBot layers" switch row where team settings live, bound to the same preference.
5. Demo mode handlers (`createDemoSocket.ts`: chain with `??`, other streams edit it too) and demo data
   showing a live handoff and a recent one with a violation.
6. Done means: component tests, `tsc`, eslint, `styleOwnership.test.ts` green, and a demo-mode
   screenshot of the view on and off.

Out of scope: server and TUI (stream D).

## Wave 2 (after the first five merge)

- **F, provider warm start and fast shutdown (server).** Measured on this PC (built server, real
  background work): it listens in 0.8 s, but provider statuses arrive at codex 3.2 s, claude 7.7 s,
  qwen 10.2 s, opencode 11.2 s, agy 14.3 s (five CLI cold starts and the usage scan compete), so the
  UI has no models for up to 14 s. Closing during that window took 15.8 s because
  `ProviderRegistry.close()` awaits probes nothing can abort (258 ms once settled). Do: persist the
  last known status per profile (store key `providers.statuses`, dropped when the profile's kind,
  flavor or binaryPath changes) and seed `statuses` from it at construction so the UI paints models
  at once and the live probe replaces them; add an optional `AbortSignal` to the adapter probe so
  `close()` cancels in-flight probes and kills their processes; start the usage scan after the first
  probe wave settles. Prove it with before and after numbers from the same measurement.
- **G, the Chief's suggestion in the Layers page.** xAI's Grok Bot has its Chief of Staff look across
  the connected apps and recommend a small team, and shows delegation as visible messages between the
  Chief and its specialists. `recommendGroup` (packages/core, committed) does the first part: a "Suggest
  a team" card runs it over the live providers and `orchestration.scorecard`, lists the seats and the
  notes, and "Use this team" saves it (`preferences.update` groups plus default group). Recent
  handoffs render as a short thread between the Chief and the specialist.
- **H, web details.** Route-level `React.lazy` for Settings, Usage, Council, Timers, Team, Automation
  and Pair (the main chunk is 549 kB; only the terminal is lazy today); empty and loading states,
  keyboard paths, copy.
- **I, docs.** ADR 026 (OpenCode connected and read-only), 027 (folder search), 028 (GrokBot wired and
  the switch), README, HUMAN_WORK_LIST.

## Orchestrator after the streams

Merge in order C, A, D, B, E (shared files: `rpcRouter.ts`, `index.ts`, `testHarness.ts`, `routes.ts`,
`RouteContent.tsx`, `AppShell.tsx`, `createDemoSocket.ts`; keep both sides). Then a full verify on a
quiet machine (build, lint, core, server, web, tui, e2e), an efficiency and detail audit (bundle,
startup, payload size, empty states, keyboard paths), ADRs 026+, README, HUMAN_WORK_LIST. Publishing a
release stays ask-first.
