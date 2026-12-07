# Stream 01: Team `pipeline` Topology, Stage Recovery, and Real-Provider Check

**Scope:** Implement the dedicated `pipeline` task topology end to end (`@chorus/core` → `apps/server` → `apps/web`), verify mid-pipeline restart recovery, and verify team MCP tools + native read-only cross-provider review on the available real CLI pair (Codex + Antigravity).
**Depends on:** Baseline `35b893a`
**SQLite migrations:** None (all new `TeamTask` fields are optional inside `payload_json`)

---

## Existing Files to Read First

- **Core:**
  - `packages/core/src/team/teamPlan.ts`
  - `packages/core/src/team/teamModel.ts`
  - `packages/core/src/team/routing.ts`
  - `packages/core/src/team/scheduler.ts`
  - `packages/core/src/team/prompts.ts`
  - `packages/core/src/team/promptSections.ts`
  - `packages/core/src/team/scheduling/teamActions.ts`
  - `packages/core/src/team/scheduling/staffing.ts`
  - `packages/core/src/team/scheduling/workSteps.ts`
  - `packages/core/src/team/scheduling/reviewSteps.ts`
- **Server:**
  - `apps/server/src/domain/teams/teamRunDriver.ts`
  - `apps/server/src/domain/teams/teamWorkerRunner.ts`
  - `apps/server/src/domain/teams/teamPersistence.ts`
  - `apps/server/src/domain/teams/teamSessionPool.ts`
  - `apps/server/src/domain/teams/teamService.ts`
  - `apps/server/src/infrastructure/providers/replay/teamReplies.ts`
  - `apps/server/src/infrastructure/providers/replay/teamScenarios.ts`
  - `apps/server/tests/smoke/provider.mjs`
- **Web:**
  - `apps/web/src/features/team/PlanGate.tsx`
  - `apps/web/src/features/team/TaskDag.tsx`
  - `apps/web/src/features/team/TaskDialog.tsx`
  - `apps/web/src/features/team/Team.css`
  - `apps/web/tests/e2e/workspace.spec.ts`

---

## Part A: `@chorus/core` Contract Changes

### A.1 `packages/core/src/team/teamPlan.ts`

1. Extend `TopologySchema`:
   ```ts
   export const TopologySchema = z.enum(["solo", "best_of_n", "debate", "pipeline"]);
   ```
2. Add `PipelineStageSchema` directly above `PlannedTaskSchema`:
   ```ts
   export const PipelineStageSchema = z.object({
     /** Short slug, unique within the task's stages. */
     id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
     title: z.string().min(1).max(120),
     /** Instructions for this stage; receives prior completed stage summaries automatically. */
     brief: z.string().min(1).max(20_000),
     kind: TaskKindSchema,
     difficulty: DifficultySchema,
     /** Optional stage-specific verification criteria. */
     acceptance: z.array(z.string().min(1)).optional(),
   });
   export type PipelineStage = z.infer<typeof PipelineStageSchema>;
   ```
3. Extend `PlannedTaskSchema` with optional `stages`:
   ```ts
   /** Ordered stages for `pipeline` topology (2-6 stages); ignored for other topologies. */
   stages: z.array(PipelineStageSchema).min(2).max(6).optional(),
   ```
4. Extend `validateTeamPlan(plan: TeamPlan)` to enforce pipeline invariants:
   - If `task.topology === "pipeline"`:
     - Require `task.stages !== undefined && task.stages.length >= 2`; otherwise return `{ ok: false, reason: \`pipeline task "${task.id}" must define at least 2 stages\` }`.
     - Verify stage `id`s are unique within `task.stages`; otherwise return `{ ok: false, reason: \`pipeline task "${task.id}" has duplicate stage id "${stage.id}"\` }`.
   - If `task.topology !== "pipeline"` and `task.stages !== undefined`: allow (ignored) or keep backward-compatible.

### A.2 `packages/core/src/team/teamModel.ts`

Add backward-compatible pipeline progress tracking on `TeamTaskSchema` (MUST be `.optional()` so existing persisted `team_tasks` rows decode cleanly):

```ts
export const PipelineStageRecordSchema = z.object({
  stageId: z.string().min(1),
  title: z.string().min(1),
  threadId: z.string().min(1),
  assignee: ModelRefSchema,
  result: TaskResultSchema,
  completedAt: isoTime,
});
export type PipelineStageRecord = z.infer<typeof PipelineStageRecordSchema>;

export const PipelineProgressSchema = z.object({
  currentStageIndex: z.number().int().nonnegative(),
  completedStages: z.array(PipelineStageRecordSchema),
  /** Reused across stages and across server restart recovery. */
  worktreePath: z.string().nullable(),
  baseRef: z.string().nullable(),
});
export type PipelineProgress = z.infer<typeof PipelineProgressSchema>;
```

Add to `TeamTaskSchema`:

```ts
pipeline: PipelineProgressSchema.optional(),
```

### A.3 `packages/core/src/team/scheduling/teamActions.ts`, `staffing.ts`, `workSteps.ts`, `reviewSteps.ts`

1. In `teamActions.ts`, add a dedicated `TeamAction` union member:
   ```ts
   | {
       type: "start_pipeline_stage";
       taskId: string;
       stageIndex: number;
       stageId: string;
       assignee: ModelRef;
     }
   ```
2. In `staffing.ts`:
   - `workerCount(planned)`: `"pipeline"` returns `1` (stages run sequentially, one worker slot at a time).
   - `minimumWorkers(planned)`: `"solo"` and `"pipeline"` return `1`; `"best_of_n"` and `"debate"` return `2`.
   - `variantFor(planned, index, of)`: `"pipeline"` returns `null`.
3. In `workSteps.ts` (`startReadyTasks`):
   - Handle `planned.topology === "pipeline"` explicitly:
     - Determine `stages = planned.stages ?? []`.
     - Determine `stageIndex = task.pipeline?.completedStages.length ?? 0`.
     - If `stages.length === 0`: escalate with `"pipeline task has no stages"`.
     - If `stageIndex >= stages.length`: return `{ type: "mark_task", taskId: task.id, status: "awaiting_review" }` (defensive guard if a recovered task already completed every stage).
     - `stage = stages[stageIndex]!`
     - Compute preferences using the **stage's** `kind` and `difficulty`:
       `const prefs = workerPreferences(run.options.routing, stage, stageIndex === 0 ? task.assignee : null);`
     - Check depletion (`allPrefsDepleted(prefs, budget.routing)` → escalate `"no provider with quota for ${stage.difficulty} pipeline stage ${stage.id}"`).
     - If `stopped` or `budget.freeSlots < 1`: set `stopped = true` (if `< 1`) and `continue`.
     - Avoid reusing the immediately preceding stage's profile when another provider is available (`const prevProfile = task.pipeline?.completedStages.at(-1)?.assignee.profileId; const assignee = pickAssignee(prefs, budget.routing, prevProfile ? [prevProfile] : []);`). If `assignee === null`, `continue` (busy profiles wait).
     - Reserve 1 session (`reserveSessions(budget, [assignee])`), push `planned.area` to `budget.heldAreas`, and push `{ type: "start_pipeline_stage", taskId: task.id, stageIndex, stageId: stage.id, assignee }`.
4. In `reviewSteps.ts`:
   - Keep ADR 011 strict: reviewer MUST be a different provider from `task.assignee` (the final stage author) with native Plan mode.
   - Enhancement for pipeline tasks: pass `preferUnusedProfiles` or reorder eligible reviewers so a provider not used in earlier `task.pipeline?.completedStages` is preferred when multiple eligible providers exist, while still succeeding on a 2-provider machine (e.g., Codex + Antigravity).

### A.4 `packages/core/src/team/prompts.ts`

1. Update `PLAN_RULES` item 9 (Topology guide) to document `"pipeline"`:
   - Explain that `"pipeline"` runs 2–6 sequential `stages` on a single task worktree (e.g., `research`/`design` → `implement` → `test`/`docs`), with each stage routed by its own `kind` and `difficulty`, passing outputs forward before final cross-provider review.
2. Extend `WorkerPromptInput` with optional `pipelineStage`:
   ```ts
   pipelineStage?: {
     index: number;
     total: number;
     stage: PipelineStage;
     previousStages: Array<{ stageId: string; title: string; summary: string; filesChanged: string[] }>;
   };
   ```
3. In `buildWorkerPrompt(input)`:
   - When `input.pipelineStage` is present, render a clear `"Pipeline stage X of Y: <stage.title> (<stage.id>)"` section showing:
     - Prior completed stage summaries and files changed (sanitized with `safeUserText`).
     - This stage's `brief` and `acceptance` (plus parent task `acceptance` context).
     - Instruction to build on the existing commits in the shared task worktree and leave changes uncommitted for Chorus to commit at stage completion.

---

## Part B: `apps/server` Implementation

### B.1 New Module: `apps/server/src/domain/teams/teamPipelineRunner.ts`

Keep this under ~350 lines. Responsibilities:

- `dispatchPipelineStage(run, project, task, action, signal, onSettled)`:
  1. Re-verify `stage = task.planned.stages?.[action.stageIndex]` and check headroom via `resolveStageAssignee` (mirrors `resolveSoloAssignee` in `teamJudgeRunner.ts`, using `stage.kind` & `stage.difficulty`). Defer if busy; escalate if depleted.
  2. Mark task `"running"` while **PRESERVING** `task.pipeline` (do NOT wipe `completedStages`, `worktreePath`, `baseRef`, `branch`, or `workerThreadIds`!). Increment `attempts` only if starting a fresh retry of the same stage (or increment on each stage launch; track `stageAttempts` or reset `attempts` per stage — **exact rule:** keep `task.attempts` counting failures/recoveries of the current stage: reset `attempts: 0` whenever a stage succeeds and advances `completedStages`, so a 4-stage pipeline doesn't hit `maxRecoveryAttempts = 2` on healthy stage transitions!).
  3. Increment `pool.increment("workers", assignee.profileId)` and track the async promise.
  4. **Worktree reuse & recovery:**
     - If `task.pipeline?.worktreePath` is non-null AND `await git.isRepository(task.pipeline.worktreePath)` is `true`, reuse `{ path: task.pipeline.worktreePath, branch: task.branch!, baseRef: task.pipeline.baseRef ?? run.baseRef ?? "HEAD" }`.
     - Else if `task.branch !== null` (e.g., worktree directory was removed but branch still exists in repo): check `git.branches(project.path)` — if `task.branch` exists, attach a new worktree for that existing branch (add a `checkoutExistingBranch?: boolean` option to `gitWorktrees.ts` / `WorkspaceGit.createWorktree`, or run `git worktree add <path> <branch>` when branch exists); otherwise create a fresh worker worktree via `pool.createWorkerWorktree(run, project, task, "pipe", "")`.
     - Else (Stage 0): create a fresh worker worktree via `pool.createWorkerWorktree(run, project, task, "pipe", "")`.
     - Persist `branch`, `pipeline.worktreePath`, `pipeline.baseRef`, `pipeline.currentStageIndex: action.stageIndex` immediately before opening the agent thread.
  5. Open worker thread via `pool.openAgentThread(...)`:
     - `title`: `Stage ${action.stageIndex + 1}/${stages.length} (${stage.title}): ${task.planned.title}`
     - `mode`: `clampPermissionMode("full", project.defaultMode)` (or `"plan"` if `stage.kind === "research"` AND provider supports `"plan"` — **exact rule:** use `clampPermissionMode("full", project.defaultMode)` so research stages can still write design notes if briefed, unless the stage brief explicitly forbids edits).
  6. Run structured turn via `runStructuredTurn` with `buildWorkerPrompt({ ..., pipelineStage: { index: action.stageIndex, total: stages.length, stage, previousStages } })` and `TaskResultSchema` + `acceptBridgeResult`.
  7. On failure (and `!signal.aborted`): escalate task with `Pipeline stage "${stage.id}" (${action.stageIndex + 1}/${stages.length}) failed: ${outcome.reason}`. **Keep `completedStages` intact** so `teams.retryTask` can resume from the failed stage!
  8. On success:
     - `await commitIfDirty(git, worktree.path, \`team(${run.id}): ${task.planned.id} stage ${stage.id}\`)`
     - Append `{ stageId: stage.id, title: stage.title, threadId: opened.thread.id, assignee, result: outcome.value, completedAt: clock() }` to `completedStages`.
     - Determine if this was the final stage (`action.stageIndex + 1 >= stages.length`):
       - **Not final:** close stage thread (`pool.closeThread(opened.thread.id)`), post system/worker handoff message to team feed, and update task to:
         `status: "ready"`, `attempts: 0`, `activeThreadId: opened.thread.id`, `assignee`, `pipeline: { currentStageIndex: action.stageIndex + 1, completedStages, worktreePath: worktree.path, baseRef: worktree.baseRef }`.
       - **Final stage:** compute merged `TaskResult` (deduped `filesChanged` across all stages, combined `checks`, final stage summary prefixed with stage progression), keep `activeThreadId: opened.thread.id` (so review send-backs target the final stage thread in the shared worktree!), and update task to `status: "awaiting_review"`, `attempts: 0`, `result: combinedResult`, `assignee`, `pipeline: { currentStageIndex: stages.length, completedStages, worktreePath: worktree.path, baseRef: worktree.baseRef }`.

### B.2 Updates to Existing Server Files

1. **`apps/server/src/domain/teams/teamRunDriver.ts`:**
   - Wire `TeamPipelineRunner` (either inside `TeamWorkerRunner` or directly on `TeamRunDriver`) and handle `action.type === "start_pipeline_stage"` in `dispatchActions`.
2. **`apps/server/src/domain/teams/teamPersistence.ts`:**
   - Update `resetInterruptedTasks`:
     - When `task.planned.topology === "pipeline"` and `task.status === "running"`:
       - **PRESERVE** `task.pipeline` (`completedStages`, `worktreePath`, `baseRef`), `task.branch`, `task.workerThreadIds`.
       - Set `currentStageIndex: task.pipeline?.completedStages.length ?? 0`.
       - If `task.attempts < maxRecoveryAttempts`: set `status: "ready"`, `escalation: null`.
       - Else: set `status: "escalated"`, `escalation: \`Interrupted mid-pipeline at stage ${stageIndex + 1} after ${task.attempts} attempts\``.
   - Update `resetTaskForRetry` (`teams.retryTask`):
     - For `pipeline` tasks that escalated at stage `k > 0`: keep `completedStages` (do NOT throw away completed stages 0..k-1) unless `task.pipeline?.worktreePath` is missing AND `task.branch` is missing; reset `status: "ready"`, `attempts: 0`, `escalation: null`.
     - Note: in `teamService.ts` `retryTask`, do **NOT** call `cleanupTaskWorktrees` for a pipeline task that has `completedStages.length > 0` (only close active threads so the shared pipeline worktree survives for resuming stage `k`!).
3. **`apps/server/src/infrastructure/git/gitWorktrees.ts` & `domain/git/workspaceGit.ts`:**
   - Add optional `existingBranch?: boolean` to `createWorktree`: when `true`, run `git worktree add -- ${path} ${branch}` (without `-b`).
4. **`apps/server/src/infrastructure/providers/replay/teamReplies.ts` & `teamScenarios.ts`:**
   - In `buildTeamPlan(goal)`: if `/\bpipeline\b/i.test(goal)`, return a deterministic `TeamPlan` with a single `pipeline` task (`id: "staged-feature"`, `topology: "pipeline"`) containing 2 stages:
     - Stage 0: `id: "draft"`, `title: "Draft outline"`, `kind: "research"`, `difficulty: "easy"`, `brief: "Create draft.txt for: ..."`
     - Stage 1: `id: "polish"`, `title: "Polish deliverable"`, `kind: "implement"`, `difficulty: "medium"`, `brief: "Update polish.txt building on draft.txt for: ..."`
   - Ensure `TEAM_SCENARIOS` `team-result` extracts stage ID or writes `<taskId>-<stageId>.txt` when the prompt contains `"Pipeline stage "` so Stage 0 and Stage 1 write distinct files in the same worktree!
   - Keep default `buildTeamPlan(goal)` (when `"pipeline"` is NOT in `goal`) 100% unchanged so all existing E2E tests stay green.

### B.3 Real-Provider Team Tools & Cross-Provider Review Smoke Script

Add `apps/server/tests/smoke/teamLive.mjs` and package script `"smoke:team": "node tests/smoke/teamLive.mjs"` in `apps/server/package.json`:

- Uses the built server (`apps/server/dist/index.js`) with a temporary Git repo and temporary `dataDir` (mirroring `tests/smoke/provider.mjs`).
- Probes installed providers (`codex`, `agy`, `claude`, `opencode`) and picks the first two distinct providers that are installed, signed in, have native Plan mode, and have quota headroom `< 95%` (on the current machine: Codex + Antigravity).
- Runs a tiny 1-task team run (`reviewersPerTask: 1`, `requirePlanApproval: false`, `requireFinalApproval: true`, `maxReviewRounds: 1`) whose goal asks the worker to post a status via `team_post` / `report_status` (verifying HTTP MCP bridge ADR 009 on a real CLI!) and create one tiny text file, then waits for the **other** provider to complete a real read-only Plan-mode review verdict (`verdicts[0].independent === true`, `verdict.thread.mode === "plan"`, reviewer modified 0 files).
- Fails loudly with diagnostic JSON if quota is exhausted or a provider is unavailable, and cleans up temp directories in `finally`.
- **DO NOT** invoke `claude` if its weekly window is at 100%, and **DO NOT** run in `pnpm run test` (opt-in CLI script only).

---

## Part C: `apps/web` UI Updates

Use existing Studio tokens (`tokens.css`) and icons (`Icon.tsx`: `play`, `check`, `clock`, `alert-triangle`, `branch`, `thread`).

1. **`apps/web/src/features/team/PlanGate.tsx`:**
   - When a planned task has `topology === "pipeline"` and `stages`, show a `<Badge>pipeline · {stages.length} stages</Badge>` and list the ordered stages (stage index, title, kind, difficulty) inside the expanded task row.
2. **`apps/web/src/features/team/TaskDag.tsx`:**
   - Display stage progress on pipeline DAG nodes, e.g. `Stage 2/3` badge when `task.planned.topology === "pipeline"`.
3. **`apps/web/src/features/team/TaskDialog.tsx`:**
   - Add a `"Pipeline stages"` stepper section when `task.planned.topology === "pipeline"` listing every planned stage with its status (`Done`, `Running`, `Pending`), assigned `<ProviderBadge>`, summary excerpt, and clickable `<Link href="/t/...">Open stage thread</Link>` for each completed stage.
4. **`apps/web/src/features/team/Team.css`:**
   - Add minimal `.pipeline-stages`, `.pipeline-stage`, `.pipeline-stage__head` styles using `--surface-2`, `--line`, `--sp-*`, `--r-sm`, `--success`, `--accent`.

---

## Part D: Tests & Acceptance Criteria

### Required Automated Tests

1. **Core unit tests (`packages/core/src/team/`):**
   - `teamPlan.test.ts`: rejects `pipeline` with `< 2` stages or duplicate stage IDs; accepts valid 2–6 stage pipeline; decodes legacy `TeamTask` JSON lacking `pipeline`.
   - `scheduler.test.ts`: schedules Stage 0 using Stage 0's `kind`/`difficulty`; after Stage 0 completes and returns to `ready`, schedules Stage 1 using Stage 1's `kind`/`difficulty` and avoids Stage 0's profile when another is free; transitions to `awaiting_review` after final stage; escalates on depleted stage quota; enforces cross-provider read-only review after pipeline completion.
   - `prompts.test.ts`: `buildWorkerPrompt` includes prior stage summaries and fences untrusted text defensively.
2. **Server integration tests (`apps/server/tests/integration/teams/teamPipeline.test.ts`):**
   - Boots `createChorusApp()` with a real temp Git repo and scripted test adapter.
   - **Test 1 (full pipeline):** 3-stage pipeline (`research` → `implement` → `test`) runs sequentially in ONE shared worktree, commits each stage, passes stage outputs forward, passes cross-provider Plan-mode review, and merges into integration branch.
   - **Test 2 (mid-pipeline restart recovery):** Stage 0 completes and commits; simulate server crash during Stage 1 (`app.close()` / restart second `createChorusApp()` on the same SQLite DB and dataDir); verify Stage 0 is **NOT** re-run, Stage 1 resumes on the existing worktree/branch with Stage 0's file intact, and the run reaches `awaiting_final_approval`.
   - **Test 3 (retry after stage failure):** Stage 1 fails and escalates; `teams.retryTask` preserves Stage 0 and resumes directly at Stage 1.
3. **Playwright E2E test (`apps/web/tests/e2e/workspace.spec.ts`):**
   - Add test `"runs a multi-stage pipeline task through plan and final gates"`: propose a team run with `"pipeline"` in the goal using Replay (`reviewersPerTask: 0`), confirm the Plan Gate shows the `pipeline · 2 stages` badge, approve plan, approve worker actions for both stages, open the Task Dialog and verify both completed stage threads are listed, reach Final approval, keep branch, reload, and verify Completed state persists.
4. **Real-provider live check:**
   - Run `pnpm --filter @chorus/server run smoke:team` on Windows with Codex + Antigravity (skip only if both lack headroom, and record exact command output in the report and `HUMAN_WORK_LIST.md`).

### Lead Review Focus Points

- Verify `TeamTaskSchema` with NO `pipeline` field still parses cleanly (backward compatibility).
- Verify `retryTask` on a pipeline task does NOT destroy the shared worktree holding completed Stage 0..k-1 commits.
- Verify `attempts` resets on stage advancement so multi-stage pipelines never trip `maxRecoveryAttempts` on normal progression.
- Verify reviewer cross-provider policy (ADR 011) still rejects same-provider reviewers on pipeline tasks.
- Verify `pnpm run build`, `pnpm run lint`, `pnpm run test`, and `pnpm --filter @chorus/web run test:e2e` all pass green.
