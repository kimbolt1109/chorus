# 013. Durable workflows and schedules run from the database, never from a hidden queue

Date 2026-12-07

Status accepted

Amended 2026-12-08 (hardening review; see "Hardening"), 2026-12-26 (see "Unattended timers")

## Context

The inventory asks for multi-step workflows, scheduled prompts and a "Needs you" queue that
survive a server restart. Two obvious shapes were possible: keep runs in memory and accept that a
restart drops them, or persist every run and step checkpoint and recover from the database. The
second also needs a local way for a script or another tool to trigger a workflow without a session
token, and a schedule that fires while Chorus is open without turning a missed interval into a storm
of catch-up runs.

## Decision

- Workflows, runs, step states, human questions, scheduled tasks and deliveries are rows in SQLite
  (`MIGRATIONS[1]`). `workflow_runs` and `human_questions` cascade from their parents,
  `schedule_deliveries` cascades from its task. `TeamTask`-style payloads stay in `payload_json`;
  the columns only carry what queries filter on.
- The automation stream is the single change feed for the whole page: every run, question, schedule
  and delivery write appends an `automation` event inside the same unit of work, and a pure reducer
  in `@chorus/core` folds it. Deliveries are capped at the newest 200 in the reducer and in the
  snapshot.
- A run's steps run one at a time. Every step transition is written inside `unitOfWork.run`, so the
  database and the stream never disagree. A step that cannot finish stops the loop: an approval
  parks the run on an open `HumanQuestion`, a failing command waits for its retry timer, and a
  failed agent turn pauses the run for the user.
- A command step retries at `retryDelaysMinutes` (default 5, 20, 80 minutes) and then fails. An
  agent step creates a real thread (visible in the sidebar) and runs one turn through the same
  thread service as the workspace; its output and thread id are checkpointed. An approval step is
  an `approval | choice | input` question; a rejected approval cancels the run, and
  `requireReason` refuses an answer without a written reason.
- `workflows.resume` accepts a paused run and a run whose current step is retrying. `cancel`
  aborts the active turn, interrupts its agent thread and cancels open questions.
- On restart an interrupted agent step becomes paused with a note that the user resumes when ready;
  a running command step re-executes from its checkpoint; a queued run starts under the
  concurrency cap; an `awaiting_human` run keeps its open question. A missed interval or daily
  slot fires exactly one `catchup` delivery and the next slot moves strictly into the future, so a
  laptop that was off for a day does not start one run per missed interval.
- Scheduled destinations: `new_thread` creates a thread and sends the prompt; `continue_thread`
  reuses the target thread, creating and recording one when it is missing; `fresh_session` sends
  the prompt with a `freshSession` flag, and the thread service closes the live session and forgets
  `nativeSessionId` when that queued turn starts, not when the delivery is made. An archived target
  is refused and the delivery log records `skipped: "Target thread is archived"`.
- A local webhook is `POST /api/hooks/:token` with no session token. The unguessable per-hook token
  is the credential; an optional HMAC-SHA256 header (`X-Chorus-Signature-256` or the legacy
  `X-Hub-Signature-256`) is checked in constant time. Bodies are capped at 256 KiB before they are
  read. A sliding 60-second window allows 60 requests per token, then answers `429` with
  `Retry-After`. A duplicate inside `coalesceSeconds` is absorbed and recorded as `coalesced`.
  The raw body only ever reaches a prompt between explicit untrusted-payload delimiters.
- The webhook route is a domain-driven API module: it imports `@/domain/*`, `@/lib/*` and its
  sibling api modules, never `@/infrastructure/*`, and it is registered before static file serving
  so a hook cannot be shadowed by the SPA.
- Timer loops are 15-second `unref`'d intervals that `shutdown()` clears. `app.close()` awaits
  `shutdown()` of both services before closing the thread service, so no timer or turn outlives the
  database.

## Hardening (2026-12-08)

A review of the first implementation changed these points. Where this section and the Decision
differ, this section is current.

- **Command steps take data from the environment, never from the command text.** The shell string
  runs exactly as written. A command that contains a Chorus placeholder (`{{input}}`, `{{body}}`,
  `{{prev.output}}`, `{{step.<id>.output}}` or `{{header.<name>}}`) fails its step without running;
  other `{{...}}` text, such as a Go template, is left alone. Run data reaches the command as
  `CHORUS_WORKFLOW_RUN_ID`, `CHORUS_INPUT`, `CHORUS_PREV_OUTPUT` and `CHORUS_STEP_<ID>_OUTPUT`,
  where `<ID>` is the step id upper-cased with each run of characters outside `A-Z0-9` replaced by
  `_`. Each value is cut at 16 KiB and the set at 28 KiB. Agent and approval prompts still
  interpolate placeholders; there `{{body}}` is always the framed payload.
- **On Windows a command may not name the variables in its own text.** `cmd.exe` expands `%VAR%`
  before it parses the command line, so `%CHORUS_INPUT%` would paste webhook text into the
  command and `x & calc` would run. A command step that contains `%CHORUS_` is rejected by
  `workflows.save` and, for a definition saved earlier, fails at run time. The author reads the
  value inside the program instead: `$env:CHORUS_INPUT` in PowerShell, `process.env.CHORUS_INPUT`
  in Node, `os.environ["CHORUS_INPUT"]` in Python. POSIX shells are not restricted, because they
  expand `$VAR` only after parsing; the failure note for a `{{...}}` placeholder tells the
  author to read the variable quoted, as `"$CHORUS_INPUT"`.
- **Per-step timeout.** A command step's `timeoutMs` (default 300,000; 1,000 to 3,600,000) is passed
  to `CheckCommandRunner.run` in its options and replaces the runner's default timeout for that
  call. The same options carry the abort signal and the environment above.
- **Webhook headers are sanitized before they are stored, broadcast or interpolated.** A header is
  dropped when it is `authorization`, `proxy-authorization`, `cookie`, `set-cookie` or one of the
  two signature headers, or when its name contains `token`, `secret`, `signature`, `api-key`
  (also `api_key` and `apikey`), `auth`, `cookie`, `password` or `session`, so senders' own
  credential headers such as `x-gitlab-token` and `x-api-key` go too. Stored headers reach every
  connected client, including paired phones, which is why the list is a pattern and not a fixed
  set. Control characters, including CR and LF, become spaces; values are cut at 1,024
  characters; at most 64 headers are kept. A workflow run stores its sanitized headers
  (`WorkflowRun.headers`), so `{{header.<name>}}` still resolves after a restart. A body that contains the begin or end
  delimiter of the untrusted-payload frame is neutralized by prefixing `[escaped] `.
- **The coalescing table is bounded.** Expired entries are pruned once it passes 1,000 entries, and
  the oldest entry is evicted above 2,000.
- **Runs snapshot their steps.** `WorkflowRun.steps` copies the workflow's steps when the run is
  created, and the runner reads that copy, so editing a workflow does not change a run in flight.
  A run stored before the field existed falls back to the workflow's steps.
- **Step completion is one write.** Completing a step, advancing `stepIndex` and, for the last step,
  completing the run happen in a single run update. Answering an approval writes the answer and the
  run transition in one transaction; an approval that is the last step completes the run in that
  same transaction. When a run ends, by finishing its last step or by a rejected approval, the
  runner starts the next queued run of the same workflow under the concurrency cap instead of
  leaving it queued.
- **Restart recovery is stricter.** A run whose current step already completed advances to the next
  step instead of re-running it, a run whose index is past the last step completes, and a run with
  neither a snapshot nor a definition fails with a note. A command that finished successfully is
  recorded as completed even when shutdown began a moment later, so a restart does not run a
  non-idempotent command twice; any other result during shutdown is dropped, nothing else is
  written, and no next step starts.
- **Server-generated webhook tokens.** `workflows.save` and `schedules.save` accept an empty token
  on a webhook trigger and fill it with 24 random bytes in hex. A stored token must still be at
  least 16 characters.
- **Daily times are `HH:MM`, 00:00 to 23:59,** in the stored schemas and in the save inputs.
- **Saving keeps the next slot.** Saving an enabled workflow or schedule without changing its timed
  triggers keeps its `nextRunAt` instead of recomputing it.
- **Shutdown refuses new work.** `workflows.start`, `schedules.runNow` and webhook triggers answer a
  conflict once shutdown has begun. `ScheduleService` tracks in-flight deliveries and its
  `shutdown()` awaits them.
- **Removing a project cleans up its automation.** `projects.remove` refuses while any of the
  project's workflows has an active run. Otherwise it deletes the project's workflows and
  scheduled tasks, and through the cascades their runs, questions and deliveries, in the same unit
  of work, appending `workflow.removed` and `schedule.removed` events.
- **Migration 4 adds `human_questions_by_run`** on `(workflow_run_id, status, created_at)` for
  per-run question lookups. The database is at `user_version` 4: the base schema, this feature, the
  usage records, and that index.

## Unattended timers (2026-12-26)

A review of long nights without a person at the desk changed these points. Where this section and
the ones above differ, this section is current.

- **A workflow keeps at most one timed run waiting.** While a run that an interval or daily slot
  queued has not started, later slots only move `nextRunAt`, and the log says so once. A paused run
  or an unanswered approval used to collect one queued run per slot, and all of them ran when it
  ended. Runs a person or a webhook asked for still queue one by one. Turning a workflow off
  cancels its waiting timed run. A start keeps the oldest waiting timed run of each workflow and
  cancels the rest, so a pile from an earlier version goes away.
- **A failure stays with its own workflow, schedule or step.** Each one a tick or a start handles is
  tried on its own; an error is logged and the next one follows. A workflow's run and its next time
  are stored in one transaction, so a refused write leaves the slot for the next tick. A retry the
  database refused is tried again after 15 seconds.
- **A refused write never leaves a run behind.** The result of a step that has ended is offered to
  the database every 15 seconds until it is stored; the step itself does not run again, because its
  command or its agent turn already did its work. Every tick also looks for stored runs that this
  server is not moving, such as one whose start or recovery was refused, and recovers them the way a
  restart does. A step that throws instead of returning a result ends its run as failed.
- **A timer never opens a second session for a schedule that still has one.** While the run of the
  schedule's last delivery is queued, running or waiting for an answer, a timed or catch-up slot is
  logged as `skipped` with that reason. A finished run with an idle session does not count. A
  message a person or a webhook sends is never held back.
- **An account opens at most `maxConcurrentSessions` scheduled sessions from a timer.** A due slot
  past that number is logged as `skipped` at once, with the reason. It still starts if one of them
  ends before the schedule's own next slot, and its log entry then becomes `started`: skipping it
  for good would mean that the third of three schedules at 09:00 never runs. `nextRunAt` stays in
  the past until then. The count lives in memory, because a restart ends every run.
- **A prompt a restart lost is logged as failed.** A message still queued when the server stops is
  never sent. At the next start its delivery changes from `started` to `failed` with a note, and
  the server sends `delivery.added` again with the same id. The reducer in `@chorus/core` replaces
  the entry; a client from before this change ignores it, as it ignored any known id.
- **A command step that does not pass keeps the end of its output** in its step state, also while it
  waits for a retry. Later steps never see it: `CHORUS_PREV_OUTPUT`, the step output variables and
  the prompt placeholders carry the output of completed steps only. NUL characters are left out of
  the environment, because a process with one in its environment does not start.

## Consequences

- A workflow run is only as durable as its step checkpoints: a killed server leaves the run in
  `running`, and recovery rewrites it. The UI must be able to explain a paused run rather than
  hide it.
- Command steps run in the project directory, not a worktree. A command that mutates files is
  visible to the next step only through the project checkout.
- A command that used to read run data through a placeholder must read it from the environment
  instead. The step fails with a message that names the variables, so the change is not silent. On
  Windows that means reading it inside the program, not through `%CHORUS_...%` in the command.
- Webhook tokens are stored in the workflow or schedule row. Rotating a token means saving the
  workflow with a new value or an empty one, which the server fills; an old token stops resolving
  immediately.
- The automation snapshot carries every question. A long-lived local database accumulates resolved
  questions; the UI only shows the newest resolved ones.
- A run keeps the steps it started with. To apply an edited definition, start a new run.

## Verification

- Core tests cover the schemas, defaults and the pure automation reducer (idempotency, ordering,
  the 200-delivery cap).
- Server unit tests cover the schedule clock (interval, daily rollover, month end) and the webhook
  policy (HMAC, rate limit, coalescing and its pruning, framing and delimiter breakout, header
  sanitizing, placeholder detection) and the command-step policy (`commandStepPolicy.test.ts`:
  the Windows `%CHORUS_` rejection and the per-platform failure notes).
- `automationLifecycle.test.ts` runs a command → approval (required reason) → agent workflow, both
  restart-recovery paths, catch-up and archived-target deliveries, and a signed webhook through a
  real HTTP request including a coalesced duplicate. It also checks that a command step refuses
  shell interpolation, receives `CHORUS_INPUT` from the environment, and that a rejected approval
  starts the next queued run.
- The browser test runs a workflow with a required reason through the Needs-you tab, follows the
  agent thread, creates a scheduled task, runs it, and verifies the delivery log survives a reload.
