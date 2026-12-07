# Stream 03: Workspace Lifecycle (Scratch Threads, Worktree Move & Recovery, Snooze & Settle)

**Scope:** Add project-free scratch threads (with in-place "Turn into project" promotion), moving idle threads between projects, missing-worktree recovery, thread settle/snooze/wake/auto-settle lifecycle, sidebar sections (`Working`, `Pinned`, `Scratch`, `Active`, `Settled`, `Snoozed`), drag-to-reorder, 5-second Undo (`Mod+Z`), and sidebar keyboard operations (`F2`, `Shift+F10`).
**Depends on:** Stream 02
**SQLite migrations:** None (uses backward-compatible Zod defaults on `ThreadSchema` and `""` in `threads.project_id` index column for scratch threads)

---

## Existing Files to Read First

- **Core:**
  - `packages/core/src/thread/threadModel.ts`
  - `packages/core/src/protocol/rpc.ts`
  - `packages/core/src/sync/applyEvents.ts`
- **Server:**
  - `apps/server/src/infrastructure/persistence/migrations.ts` (note `threads.project_id TEXT NOT NULL`!)
  - `apps/server/src/infrastructure/persistence/sqliteWriter.ts`
  - `apps/server/src/infrastructure/persistence/sqliteReader.ts`
  - `apps/server/src/domain/projects/projectService.ts`
  - `apps/server/src/domain/projects/projectPorts.ts`
  - `apps/server/src/domain/threads/threadService.ts`
  - `apps/server/src/domain/threads/threadSessionRunner.ts`
  - `apps/server/src/domain/threads/threadTurnEvents.ts`
  - `apps/server/src/domain/threads/threadGitActions.ts`
  - `apps/server/src/domain/terminals/terminalService.ts`
  - `apps/server/src/index.ts`
- **Web:**
  - `apps/web/src/features/shell/Sidebar.tsx`
  - `apps/web/src/features/shell/AppShell.tsx`
  - `apps/web/src/features/shell/NewThreadDialog.tsx`
  - `apps/web/src/features/shell/ThreadActionsMenu.tsx`
  - `apps/web/src/features/thread/ThreadView.tsx`
  - `apps/web/src/features/thread/Composer.tsx`
  - `apps/web/src/app/App.tsx`

---

## Part A: `@chorus/core` Contract Changes

### A.1 `packages/core/src/thread/threadModel.ts`

1. Add backward-compatible lifecycle schemas (EVERY new field on `ThreadSchema` MUST have `.default(...)` so rows persisted by `35b893a` decode cleanly):
   ```ts
   export const ThreadLifecycleSchema = z.enum(["active", "settled", "snoozed"]);
   export type ThreadLifecycle = z.infer<typeof ThreadLifecycleSchema>;

   export const LinkedPullRequestSchema = z.object({
     number: z.number().int().positive(),
     url: z.string().min(1),
     title: z.string(),
     state: z.string(),
   });
   export type LinkedPullRequest = z.infer<typeof LinkedPullRequestSchema>;
   ```
2. Update `ThreadSchema`:
   - Change `projectId: z.string().min(1)` → `projectId: z.string().min(1).nullable()` (null **only** when `scratch === true`).
   - Add these fields with defaults:
     ```ts
     scratch: z.boolean().default(false),
     /** Absolute directory path under `<dataDir>/scratch/<threadId>` while `scratch` is true. */
     scratchDir: z.string().nullable().default(null),
     lifecycle: ThreadLifecycleSchema.default("active"),
     /** ISO timestamp when a snoozed thread wakes automatically; null means indefinite snooze. */
     snoozedUntil: isoTime.nullable().default(null),
     autoSettle: z.enum(["default", "never"]).default("default"),
     /** Explicit sidebar order (lower comes first; 0 means fall back to updatedAt DESC). */
     sortOrder: z.number().int().default(0),
     linkedPr: LinkedPullRequestSchema.nullable().default(null),
     ```

### A.2 `packages/core/src/sync/applyEvents.ts`

Update `applyShellEvent` `"thread.upserted"` sorting so custom order (`sortOrder > 0`) is respected cleanly while preserving pinned priority:

```ts
(a, b) =>
  Number(b.pinned) - Number(a.pinned) ||
  compareSortOrder(a.sortOrder, b.sortOrder) ||
  compareText(b.updatedAt, a.updatedAt) ||
  compareText(a.id, b.id);
```

where `compareSortOrder(a, b)`: if both `> 0`, return `a - b`; if only one `> 0`, put the explicitly ordered one first (or compare `a - b` when both non-zero, `0` otherwise so un-reordered threads sort by `updatedAt DESC`).

### A.3 `packages/core/src/protocol/rpc.ts`

1. Update `"threads.create"` params:
   - `projectId: id.nullable()` — when `projectId === null`, creates a scratch thread (reject non-null `worktree` when `projectId === null` via `.refine`).
2. Update `"threads.update"` `patch`:
   - Add optional fields: `lifecycle: ThreadLifecycleSchema.optional()`, `snoozedUntil: z.string().nullable().optional()`, `autoSettle: z.enum(["default", "never"]).optional()`, `sortOrder: z.number().int().optional()`, `linkedPr: LinkedPullRequestSchema.nullable().optional()`.
3. Add new RPC methods:
   - `"threads.promoteScratch"`: `{ threadId: id, name: z.string().min(1).optional(), initGit: z.boolean().default(true) }` → `z.object({ project: ProjectSchema, thread: ThreadSchema })`
   - `"threads.move"`: `{ threadId: id, targetProjectId: id, keepWorktreeBranch: z.boolean().default(true) }` → `ThreadSchema`
   - `"threads.worktreeHealth"`: `{ threadId: id }` → `z.object({ status: z.enum(["ok", "not_worktree", "missing_dir", "missing_branch"]), path: z.string().nullable(), branch: z.string().nullable() })`
   - `"threads.recoverWorktree"`: `{ threadId: id, strategy: z.enum(["recreate", "detach_to_project"]) }` → `ThreadSchema`
   - `"threads.reorder"`: `{ threadIds: z.array(id).min(1) }` → `Ok`
4. Make `projectId` nullable on thread-scoped workspace RPCs so scratch threads work seamlessly in Files, Terminal, and Git status:
   - `"git.status"`, `"git.commit"`, `"git.push"`, `"git.openPullRequest"`, `"files.search"`, `"files.read"`, `"terminals.open"`:
     Change `projectId: id` → `projectId: id.nullable()` with `.refine(({ projectId, threadId }) => projectId !== null || threadId !== undefined, { message: "Provide projectId or threadId" })`.

---

## Part B: `apps/server` Implementation

### B.1 Critical SQLite Constraint (`apps/server/src/infrastructure/persistence/sqliteWriter.ts`)

> **TRAP ALERT:** `MIGRATIONS[0]` defines `threads.project_id TEXT NOT NULL`. Do NOT edit `MIGRATIONS[0]`.
> In `sqliteWriter.ts` `putThread(thread)`, bind `thread.projectId ?? ""` to the SQL `project_id` column while `payload_json` stores the real `thread` JSON (`projectId: null`).
> Because every real project ID is a non-empty UUID, `listThreads({ projectId: realId })` will never collide with scratch rows (`project_id = ""`).

### B.2 Scratch Directory & `resolveCwd` (`projectService.ts`, `projectPorts.ts`, `threadService.ts`)

1. Update `ProjectServicePort.resolveCwd(projectId: string | null, threadId?: string): string`:
   - If `threadId !== undefined`:
     - Load `thread = store.getThread(threadId)` (throw `NotFoundError("Thread", threadId)` if missing).
     - If `thread.scratch` (`thread.projectId === null`):
       - Require `thread.scratchDir !== null`; return `thread.scratchDir`.
     - If `projectId !== null && thread.projectId !== projectId`:
       - Throw `ConflictError("Thread does not belong to the requested project")`.
     - Load `project = store.getProject(thread.projectId)` (throw `NotFoundError` if missing).
     - Return `thread.worktree?.path ?? project.path`.
   - Else (`threadId === undefined`):
     - Require `projectId !== null` (else `ValidationError`), load `project`, return `project.path`.
2. Pass `scratchDir: join(config.dataDir, "scratch")` into `ThreadService` from `apps/server/src/index.ts`.
3. In `ThreadService.create`:
   - When `params.projectId === null`:
     - Reject if `params.worktree !== null` (`ValidationError("Scratch threads cannot use a git worktree until promoted to a project")`).
     - Create directory `join(this.scratchDir, threadId)` recursively (`mkdirSync(..., { recursive: true })`).
     - Persist `Thread` with `projectId: null`, `scratch: true`, `scratchDir: dirPath`, `lifecycle: "active"`.
4. In `ThreadService.promoteScratch({ threadId, name, initGit })`:
   - Require `thread.scratch === true && thread.scratchDir !== null` (else `ConflictError`).
   - Reject if thread is busy (`isActiveThreadStatus(thread.status) || this.sessions.isBusy(thread.id)`).
   - Ensure `thread.scratchDir` exists on disk.
   - If `initGit && !(await this.git.isRepository(thread.scratchDir))`: run `git init` (add `initRepository(cwd: string): Promise<void>` on `WorkspaceGit` using `git init`).
   - In a single `unitOfWork.run(...)`:
     - Create a `Project` pointing at `thread.scratchDir` (`name: name?.trim() || thread.title.trim() || \`Scratch ${thread.id.slice(0, 8)}\``).
     - Update the **same** `Thread` (preserving `thread.id`, `nativeSessionId`, all runs/items/requests!) to `projectId: project.id`, `scratch: false`, `scratchDir: null`.
     - Emit `shell` `"project.upserted"`, `shell` `"thread.upserted"`, and `thread:<id>` `"thread.upserted"`.
   - Return `{ project, thread }`.

### B.3 Thread Move & Missing-Worktree Recovery (`threadService.ts`)

1. **`ThreadService.move({ threadId, targetProjectId, keepWorktreeBranch })`:**
   - Reject if thread is busy (`ConflictError("Stop the running turn before moving this thread")`), archived, or part of a team run (`thread.team !== null`).
   - Load `target = store.getProject(targetProjectId)` (throw `NotFoundError` if missing).
   - Reject if `thread.projectId === target.id` (`ConflictError("Thread is already in this project")`).
   - Close any open provider session (`this.sessions.closeSession(threadId)`).
   - **Worktree handling:**
     - If `thread.worktree !== null`:
       - Verify `target.path` is a Git repository with at least one commit if `keepWorktreeBranch` is true, OR create a fresh worktree in `target.path` on branch `thread.worktree.branch` (falling back to a fresh unique branch if that name exists in `target`).
       - If the old worktree had uncommitted edits, fail cleanly with `ConflictError("Commit or revert uncommitted changes before moving a worktree thread")` unless moving a clean/non-worktree thread (never silently discard user edits!).
       - Remove the old worktree only if no other thread shares `thread.worktree.path`.
     - If `thread.worktree === null`: simply rebind `projectId: target.id`, `scratch: false`, `scratchDir: null`, `nativeSessionId: null` (so portable handoff carries context into the new cwd!).
   - Persist updated thread and emit both `shell` and `thread:<id>` upserts.
2. **`ThreadService.worktreeHealth({ threadId })` & `recoverWorktree({ threadId, strategy })`:**
   - `worktreeHealth`: if `thread.worktree === null`, return `{ status: "not_worktree", path: null, branch: null }`. Check `await git.isRepository(thread.worktree.path)`. If missing, check whether `thread.worktree.branch` still exists in `project.path` via `git.branches(project.path)` → return `"missing_dir"` (branch still exists!) or `"missing_branch"`.
   - `recoverWorktree`:
     - Require idle thread (`!isActiveThreadStatus && !sessions.isBusy`).
     - If `strategy === "detach_to_project"`: set `worktree: null`, close session, emit upserts.
     - If `strategy === "recreate"`:
       - Require `project` exists and is a git repo.
       - If `thread.worktree.branch` exists in `project.path`, recreate the worktree at `thread.worktree.path` with `existingBranch: true` (from Stream 01!).
       - Else create a fresh worktree at `thread.worktree.path` from `thread.worktree.baseRef` (or current `HEAD` if `baseRef` is gone).
       - Update `worktree` on thread and emit upserts.

### B.4 Settle, Snooze, Auto-Wake, Auto-Settle, and Reorder

1. **Close idle terminals on settle (`terminalService.ts` + `threadService.ts`):**
   - Add `closeByThread(threadId: string): number` to `TerminalServicePort` & `TerminalService` (track `threadId` per open terminal session).
   - In `ThreadService.update`: when `patch.lifecycle === "settled"` (transitioning into `"settled"`):
     - Close open terminals bound to `thread.id` via injected optional `onThreadSettled?: (threadId: string) => void` wired in `index.ts` to `terminals.closeByThread(threadId)`.
     - Close idle provider session (`if (!this.sessions.isBusy(updated.id)) await this.sessions.closeSession(updated.id)`).
     - Clear `snoozedUntil: null`.
2. **Snooze & auto-wake (`threadService.ts` + `threadTurnEvents.ts`):**
   - When `patch.lifecycle === "snoozed"`, store `snoozedUntil: patch.snoozedUntil ?? null`.
   - **Wake early automatically** (transition `lifecycle: "active", snoozedUntil: null` + emit shell/thread upserts) whenever:
     - `threads.send` is called on a snoozed (or settled!) thread.
     - A pending approval or question opens (`request.opened` in `threadTurnEvents.ts`).
     - A turn settles with `status === "failed"` (error) in `threadTurnEvents.ts`.
   - **Periodic sweep (`startLifecycleTimers()` in `ThreadService`, default every `60_000`ms, `.unref()`, stopped in `shutdown()`):**
     - Wake any snoozed thread whose `snoozedUntil !== null && snoozedUntil <= clock()`.
     - Auto-settle any `"active"`, non-archived, non-pinned, idle (`status === "idle" || status === "stopped"`) thread whose `autoSettle !== "never"` AND (`!prefs.keepThreadsWithPr || thread.linkedPr === null`) AND `updatedAt` is older than `autoSettleDays` (default 7 days; read via `projects.getPreferences()` — 0 disables auto-settle).
3. **`ThreadService.reorder({ threadIds })`:**
   - Inside one `unitOfWork.run(...)`, assign `sortOrder = index + 1` for each existing thread in `threadIds` and emit `shell` `"thread.upserted"` for each changed thread.
4. **Update every server callsite that assumed `thread.projectId` was non-null:**
   - `threadService.ts` (`send`, `runTeamTurn`, `fork`, `revert`, `reuseWorktree`): handle `thread.projectId === null` cleanly (skip `getProject` check when `thread.scratch === true`; forbid `reuseWorktree` on scratch threads).
   - `threadGitActions.ts`: pass `thread.projectId` (`string | null`) to `projects.resolveCwd`.
   - `teamService.ts` / `workflowService.ts` / `scheduleService.ts`: these always require a non-null `projectId` (verified at RPC validation).

---

## Part C: `apps/web` UI Implementation

### C.1 Sidebar Sections, Drag-to-Reorder, Keyboard Navigation & Undo

Update `apps/web/src/features/shell/Sidebar.tsx`, `Sidebar.css`, and create `apps/web/src/features/shell/useThreadUndo.ts`:

1. **Sidebar sections** (using existing Studio tokens & collapsible `.side-label` headers):
   - **Working** (shown when at least one non-archived thread has `status === "running" | "starting" | "waiting"`): collects running/waiting threads across projects & scratch.
   - **Pinned** (shown when at least one non-archived active thread has `pinned === true`).
   - **Scratch** (header with `"New scratch thread"` `<IconButton icon="plus">`): lists non-archived active scratch threads (`thread.scratch === true && thread.lifecycle === "active"`).
   - **Projects (Active)**: existing project groups showing active (`lifecycle === "active"`), non-pinned (or all active) project threads.
   - **Snoozed** (collapsible, badge count): lists `lifecycle === "snoozed"` threads with wake time badge (`Until HH:MM` or `Indefinite`) and quick `"Wake"` button.
   - **Settled** (collapsible, collapsed by default, badge count): lists `lifecycle === "settled"` threads with quick `"Reopen"` button.
2. **Drag-to-reorder + keyboard reorder:**
   - Make active thread links `draggable` inside their list; on `drop`, compute new ordered `threadIds` and call `"threads.reorder"`.
   - Support keyboard movement inside the sidebar (`ArrowUp`/`ArrowDown` moves focus between `.nav-item` rows, `F2` opens Rename dialog for the focused thread, `Shift+F10` opens Thread actions menu).
3. **5-second Undo stack (`useThreadUndo.ts`):**
   - Wrap sidebar/menu actions (**unpin**, **settle**, **snooze**, **archive**) so each records an undo closure for 5 seconds, shows a toast with an `"Undo"` button, AND wires `Mod+Z` (outside text inputs) to undo the most recent action within the 5-second window!

### C.2 Scratch Creation, Promotion, Move, Snooze/Settle & Worktree Recovery UI

1. **`NewThreadDialog.tsx` & `App.tsx`:**
   - Allow choosing `"Scratch (no project)"` as the first option in the Project `<Select>` (hides the Worktree switch when selected) + add `"New scratch thread"` action in Sidebar and Command Palette.
2. **`ThreadActionsMenu.tsx`:**
   - Add menu items:
     - **Settle** / **Reopen** (`threads.update` `lifecycle: "settled" | "active"` + Undo)
     - **Snooze…** (sub-dialog with presets: `1 hour`, `Until tomorrow 09:00`, `Indefinite`, or custom datetime) / **Wake now**
     - **Auto-settle: Never** toggle (`autoSettle: "never" | "default"`)
     - **Turn into project…** (shown when `thread.scratch === true`; dialog with Project Name + `"Initialize Git repository"` checkbox → calls `"threads.promoteScratch"`)
     - **Move to project…** (shown when `thread.team === null`; dialog with target project `<Select>` → calls `"threads.move"`)
3. **`ThreadView.tsx`:**
   - When a thread has `worktree !== null`, query `"threads.worktreeHealth"` on mount/focus; if `status === "missing_dir" || status === "missing_branch"`, render a `.notice.notice--warning` banner at the top of the thread with two buttons:
     - `"Recreate worktree"` (`threads.recoverWorktree`, `strategy: "recreate"`)
     - `"Switch to project checkout"` (`threads.recoverWorktree`, `strategy: "detach_to_project"`)
   - When `thread.scratch === true`, show a subtle `<Badge>Scratch</Badge>` in the `AppShell` topbar and a `"Turn into project"` button in the thread header.
   - Ensure `Composer.tsx`, `Panel.tsx`, `FilesTab.tsx`, `DiffTab.tsx`, and `TerminalTab.tsx` handle `thread.projectId === null` cleanly (passing `projectId: null, threadId: thread.id` to RPCs).

---

## Part D: Tests & Acceptance Criteria

### Required Automated Tests

1. **Core unit tests:**
   - `threadModel.test.ts`: decodes legacy `Thread` JSON lacking `scratch`, `scratchDir`, `lifecycle`, `snoozedUntil`, `autoSettle`, `sortOrder`, `linkedPr`; validates `projectId: null` for scratch threads.
   - `applyEvents.test.ts`: verifies custom `sortOrder` ordering and pinned precedence.
2. **Server integration tests (`apps/server/tests/integration/threads/workspaceLifecycle.test.ts`):**
   - Boots `createChorusApp()`.
   - **Test 1 (scratch lifecycle & promote):** Create scratch thread (`projectId: null`), verify `<dataDir>/scratch/<id>` exists, send a Replay message, list/read files in scratch dir, call `threads.promoteScratch` with `initGit: true`, verify same `thread.id` keeps its transcript, now has `scratch: false` and valid `projectId`, and the promoted folder is a Git repo.
   - **Test 2 (snooze & wake):** Snooze thread indefinitely → trigger a Replay turn with an approval request (`"show me everything"`) → verify thread wakes automatically (`lifecycle: "active"`). Also test timer wake with past `snoozedUntil`.
   - **Test 3 (settle & terminal cleanup):** Open a PTY terminal on a thread → settle the thread → verify `lifecycle === "settled"` and the terminal session is closed; verify sending a new message reopens it to `"active"`.
   - **Test 4 (move & missing worktree recovery):** Move an idle thread from Project A to Project B and verify `projectId` + transcript survival; delete a worktree directory on disk, verify `threads.worktreeHealth` reports `"missing_dir"`, call `threads.recoverWorktree({ strategy: "recreate" })`, and verify the worktree directory is restored on the same branch.
3. **Playwright E2E test (`apps/web/tests/e2e/lifecycle.spec.ts`):**
   - Create a scratch thread via UI, send a Replay echo, promote it via `"Turn into project"`, reload the page, and verify the thread ID, URL, transcript, and new project remain intact in the sidebar.
   - Settle the thread, verify it moves to the **Settled** section, click `"Undo"` (or press `Mod+Z`) within 5s and verify it returns to **Active**; snooze it, reload, verify it stays in **Snoozed**, click `"Wake"`.
   - Add a second temp Git repo, move the idle thread to Project 2, reload, and verify it appears under Project 2.

### Lead Review Focus Points

- Verify `sqliteWriter.ts` writes `thread.projectId ?? ""` to the `NOT NULL` SQL `project_id` column and `removeProject` never deletes scratch threads.
- Verify `promoteScratch` preserves the exact `thread.id`, runs, items, and requests (identity does not change on promotion).
- Verify `move` refuses dirty worktrees instead of silently discarding uncommitted work.
- Verify no null-dereference regressions on `thread.projectId` across `Composer`, `Panel`, `DiffTab`, `FilesTab`, `TerminalTab`, `AppShell`, and `Sidebar`.
- Verify all unit, integration, and Playwright E2E tests pass green.
