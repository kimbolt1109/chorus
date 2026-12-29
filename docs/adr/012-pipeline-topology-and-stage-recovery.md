# 012. Pipeline tasks run stages in one shared worktree

Date 2026-12-07

Status accepted

Amended 2026-12-08 (hardening review; see "Hardening") and 2026-12-27 (see "Recovery")

## Context

A deliverable that needs research, implementation and tests could only be split into separate
tasks linked by `dependsOn`. Every task then gets its own worktree and branch, the later task
cannot see the earlier worker's uncommitted context, and the user reviews each part separately.
The design spec requires a `pipeline` topology that keeps one task and one worktree while routing
each stage to a model of its own difficulty.

## Decision

- A `pipeline` task declares 2 to 6 ordered stages with unique ids. Each stage has its own
  `kind`, `difficulty`, `brief` and optional `acceptance`; the task-level fields describe the
  task as a whole. The plan validator rejects a pipeline with fewer than 2 stages, no stages, or
  duplicate stage ids.
- The scheduler runs one stage at a time on one worker slot. Stage 0 may use the assignee the
  user set at the plan gate; later stages prefer a provider other than the immediately preceding
  stage when the routing table offers one. Between two stages the task is `ready` again but keeps
  its area, so no other task starts on the same files before the pipeline is merged.
- Stages share the task worktree and branch. Every stage commits before the next starts, and its
  summary and changed files are passed into the next stage's prompt. The final stage keeps the
  task's active thread so review send-backs target it, and the merged result is the stage
  summaries, files, checks and open questions in stage order.
- `TeamTask.pipeline` is optional. A row persisted before this change decodes without it, and
  `completedStages` is the source of truth for the current stage.
- `attempts` counts launches of the current stage and resets to 0 when a stage succeeds, so a
  healthy multi-stage pipeline never reaches `maxRecoveryAttempts`. A stage that keeps failing
  escalates with the stage id and its position.
- On restart, a running pipeline task returns to `ready` at the stage it was running, keeping
  its completed stages, worktree and branch. When its attempts are exhausted it escalates as
  "Interrupted mid-pipeline at stage N after K attempts".
- `teams.retryTask` on a pipeline that failed at stage k > 0 keeps the completed stages, the
  shared worktree and the branch, closes the stage threads, and resumes at stage k. The worktree
  is only removed when no completed stage needs it.
- A missing worktree directory is reattached to the task branch when that branch still exists;
  otherwise a fresh worktree is created from the stored base ref. The task branch and base ref
  are persisted before the first stage opens its thread.
- Review is unchanged: an independent reviewer on a different provider in native Plan mode reviews
  the finished pipeline. A provider that authored an earlier stage is left out while another can
  review (ADR 011).

## Hardening (2026-12-08)

A review of the first implementation changed these points. Where this section and the Decision
differ, this section is current.

- A pipeline task interrupted while it applies review fixes (its review round is above 0, or every
  stage is complete) does not return to `ready`. It becomes `reviewed` again with the final stage's
  thread, so the scheduler sends the fix turn back instead of skipping into another review. Once its
  attempts reach `maxRecoveryAttempts` it escalates as "Interrupted while applying review fixes
  after K attempts". A review send-back launch counts as an attempt.
- `teams.retryTask` resets `attempts` to 0. A pipeline whose stages all completed (it escalated
  after review) keeps its worktree and branch, drops its last stage record, clears the result,
  verdicts and review round, and re-runs that final stage.
- Before a stage reuses an existing worktree, uncommitted leftovers from an aborted attempt are
  discarded (`git reset --hard HEAD`, then `git clean -fd`), but only when the recorded path is a
  registered worktree of the project and is checked out on the task's own branch. Any other
  directory is treated as missing, so a stale or reused path is never reset. When the worktree is
  missing but the branch exists, stale worktree registrations for that branch are removed before
  the worktree is reattached. When only the `.git` file of the worktree is gone, what is in the
  folder is moved aside first and the run says where it is.
- A stage's thread is closed when the stage fails or is aborted, not only when it succeeds. The
  task's assignee is cleared after every stage except the last.
- Reviewer preference compares providers by kind (and ACP flavor), not by profile id, so two
  profiles of one provider count as one author.
- A merged task survives a re-plan only when its topology and stages are unchanged as well as its
  brief and acceptance criteria.

## Recovery (2026-12-27)

An ordinary quit or an update cuts turns off just as a crash does. Where this section and the ones
above differ, this section is current, and most of it holds for every topology.

- `attempts` is not looked at when Uriel starts again: a review send-back raises it, so one restart
  could hand a healthy task to the owner. `restarts` counts how often in a row a turn of the task
  was cut off. It is cleared once a turn ends: when a stage is complete, when a review starts and on
  a manual retry. The third one in a row escalates, and the task keeps its folder and thread.
- A worker that was cut off is continued, not repeated. What a solo worker left is committed to its
  branch, and the next worker goes on from there, as after a failed task.
- A cut-off review starts the same round again. Verdicts that are in are kept when the folder still
  holds exactly the commit they were given for.
- Uncommitted files are not discarded any more. Before a stage reuses its folder, and before any task
  folder is removed, they are copied to a checkpoint and a line in the run names the commit. A
  folder that cannot be copied stays where it is. So does one with a git repository of its own in
  it, whose files no checkpoint holds; it is locked, and a line in the run names it once.

## Consequences

- The pipeline worktree accumulates one commit per stage, so the user sees the stage progression
  in `git log` and the integration branch carries every stage file.
- A worktree whose directory and branch both disappeared is recreated from the base ref, so the
  earlier stages survive only as records. The task keeps its completed-stage history but their
  files must be recreated by the resumed stage if they are still needed.
- The multi-stage path is scripted in Replay with a deterministic `pipeline` plan for goals that
  mention "pipeline", so the whole stage lifecycle is testable without a model. Goals that do not
  mention "pipeline" keep the previous two-task Replay plan byte for byte.

## Verification

- Core tests: `teamPlan.test.ts` covers stage validation and legacy `TeamTask` decoding;
  `scheduler.test.ts` covers stage routing, advancing, escalation, final review and reviewer
  preference; `prompts.test.ts` covers the stage prompt and untrusted prior-stage text.
- Server integration tests: `teamPipeline.test.ts` runs a three-stage pipeline (each stage
  committed, cross-provider Plan-mode review, merge), restarts mid-stage without re-running the
  completed stage, and retries a failed stage while keeping the completed one.
- Browser test: `workspace.spec.ts` runs a multi-stage pipeline through the plan gate, both
  worker approvals, the final gate, and the Task Dialog stage list.
