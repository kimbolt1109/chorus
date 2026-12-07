# 013. Durable workflows and schedules run from the database, never from a hidden queue

Date 2026-12-07

Status accepted

## Context

The inventory asks for multi-step workflows, scheduled prompts and a "Needs you" queue that
survive a server restart. Two obvious shapes were possible: keep runs in memory and accept that a
restart drops them, or persist every run and step checkpoint and recover from the database. The
second also needs a local way for a script or another tool to trigger a workflow without a session
token, and a schedule that fires while Chorus is open without turning a missed interval into a storm
of catch-up runs.

## Decision

- Workflows, runs, step states, human questions, scheduled tasks and deliveries are rows in SQLite
  (`MIGRATIONS[1]`, `user_version = 2`). `workflow_runs` and `human_questions` cascade from their
  parents, `schedule_deliveries` cascades from its task. `TeamTask`-style payloads stay in
  `payload_json`; the columns only carry what queries filter on.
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
  reuses the target thread, creating and recording one when it is missing; `fresh_session` closes
  the live session and forgets `nativeSessionId` before sending. An archived target is refused and
  the delivery log records `skipped: "Target thread is archived"`.
- A local webhook is `POST /api/hooks/:token` with no session token. The unguessable per-hook token
  is the credential; an optional HMAC-SHA256 header (`X-Chorus-Signature-256` or the legacy
  `X-Hub-Signature-256`) is checked in constant time. Bodies are capped at 256 KiB before they are
  read. A sliding 60-second window allows 60 requests per token, then answers `429` with
  `Retry-After`. A duplicate inside `coalesceSeconds` is absorbed and recorded as `coalesced`.
  The raw body only ever reaches a prompt between explicit untrusted-payload delimiters.
- The webhook route is a domain-driven API module: it imports `@/domain/*`, `@/lib/*` and
  `@/chorus/core`, never `@/infrastructure/*`, and it is registered before static file serving so
  a hook cannot be shadowed by the SPA.
- Timer loops are 15-second `unref`'d intervals that `shutdown()` clears. `app.close()` awaits
  `shutdown()` of both services before closing the thread service, so no timer or turn outlives the
  database.

## Consequences

- A workflow run is only as durable as its step checkpoints: a killed server leaves the run in
  `running`, and recovery rewrites it. The UI must be able to explain a paused run rather than
  hide it.
- Command steps run in the project directory, not a worktree. A command that mutates files is
  visible to the next step only through the project checkout.
- Webhook tokens are stored in the workflow or schedule row. Rotating a token means saving the
  workflow again; an old token stops resolving immediately.
- The automation snapshot carries every question. A long-lived local database accumulates resolved
  questions; the UI only shows the newest resolved ones.

## Verification

- Core tests cover the schemas, defaults and the pure automation reducer (idempotency, ordering,
  the 200-delivery cap).
- Server unit tests cover the schedule clock (interval, daily rollover, month end) and the webhook
  policy (HMAC, rate limit, coalescing, framing).
- `automationLifecycle.test.ts` runs a command → approval (required reason) → agent workflow, both
  restart-recovery paths, catch-up and archived-target deliveries, and a signed webhook through a
  real HTTP request including a coalesced duplicate.
- The browser test runs a workflow with a required reason through the Needs-you tab, follows the
  agent thread, creates a scheduled task, runs it, and verifies the delivery log survives a reload.
