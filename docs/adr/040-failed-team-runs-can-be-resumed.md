# ADR 040: A failed team run can be resumed

Date: 2026-12-27
Status: accepted

## Context

`failed` was the end of a run. The conductor hitting a usage limit after the final feedback, or one
git command that failed while the scheduler was readied, ended a run whose tasks were already merged:
nothing could be finished, retried or sent back, and the folders of workers that were still busy were
removed with what they had not committed.

## Decision

- **Planning that fails with merged work goes back to the final gate.** The gate shows the reason, and
  the feedback and the last summary are kept. The owner finishes with what is merged or sends feedback
  again.
- **`teams.resume` takes a run out of `failed`.** The run notes what it was doing when it failed
  (`failedWhile`). It plans again when it has no plan, when planning is what failed, or when its plan
  has nothing left to do and nothing is merged. Otherwise it goes on: the integration folder and the
  task folders are made again from their branches, and each task is treated as after a restart (ADR
  012). That does not count as one more restart, because the owner asked for it.
- **What is merged is read from the run's branch,** not from its tasks: a new plan that changes a
  merged task makes it pending again. This decides whether failed planning goes back to the final
  gate, whether a resumed run plans again, and whether a plan of which nothing was merged ends in
  `failed` or, with an earlier plan's work on the branch, at the final gate.
- **A run works only in the folder Uriel made for it.** Its branch is free while it is failed, so the
  owner may have it checked out in the project or in a worktree of their own. Resume is then refused
  before anything changes, and names the folder. When git could not delete all of the old folder, the
  integration folder is made beside what is left, and a task's leftover is moved aside, because the
  session of its agent belongs to the path.
- **A run saved by an older build** has no `failedWhile`. A plan nobody began is then asked for again,
  because it may be one the owner had turned down.
- **A failing run leaves folders with unsaved files as they are,** with a line in the run that names
  them. Clean ones are removed; their branches hold everything.
  The integration folder is removed even then, because a resumed run would merge on top of what is in
  it. As at Finish and Cancel, what was not committed is copied first and a line says where; a folder
  with a git repository of its own stays.
- **A git step that fails while the scheduler is readied is tried once more** before the run fails.
  So is one that fails while a run is picked up after a restart or a resume.

## Consequences

- `failed` is final only for as long as nobody resumes the run. `completed` and `cancelled` stay final.
- A run that fails, is resumed and ends can be read by the playbook twice, with different evidence.
- The folders of a failed run that is never resumed stay on the disk when they hold unsaved files.
