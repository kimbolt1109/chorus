# ADR 004: Scheduler test layout, shared fixtures, and how the scheduler stays live

Date: 2026-12-06
Status: accepted
Amended 2026-12-27 (see "Limits that pass", "Reviewers that join late" and "Quota that comes back")

## Context

`nextTeamActions` implements rules a to k, and each rule needs table-driven scenarios. One
test file for all of them would pass ~1000 lines, past the ~400-line split guideline, and the
conventions name colocated tests `<module>.test.ts`. The scenarios also share fixtures
(profiles, routing tables, tasks, scheduler input), and the scheduler can strand a run when
a task asks for more workers than the team can ever field.

## Decision

- Unit tests sit next to each step module in `team/scheduling/` as `<module>.test.ts`.
- End-to-end scenarios that drive `nextTeamActions` are split by rule family, next to
  `scheduler.ts`: `scheduler.test.ts` (rules a to d, g, j, k), `schedulerStarts.test.ts`
  (rules h and i), `schedulerReviews.test.ts` (rules e and f), and
  `schedulerProperties.test.ts` (seeded invariants and liveness), and `schedulerRuns.test.ts`
  (whole simulated runs). These are the only test files whose name is not a module name.
- `team/team.fixtures.ts` is shared by all of them. It lives in `src/` so colocated tests
  can import it, and `tsconfig.build.json` excludes `src/**/*.fixtures.ts` so it never
  reaches `dist`.
- The scheduler never waits on something that cannot happen:
  - A ready task whose preferences are all out of quota or disabled is escalated, with or
    without a free slot. Since the amendment only when nobody can say when quota comes back.
  - A ready best_of_n task asks for `min(n, ceiling)` workers, where the ceiling is the
    smaller of `maxParallel` and the session limits of the usable preference profiles. The
    start action's `variant.of` reports the workers actually staffed.
  - A best_of_n or debate task whose ceiling is below two workers is escalated with a
    reason, because one worker is not a comparison.
  - A pending task that depends on an id the plan does not contain is escalated with
    "dependency <id> missing".
  - A review round that has to wait for slots holds them: no new task starts in that call.
    Since the amendment only a round that can never have all its reviewers at once waits like
    this; every other round opens with the first free slot.
- Area matching is case-insensitive and ignores repeated slashes and `.` segments, because
  the first target is Windows. This only ever adds conflicts, which costs parallelism, not
  correctness.

## Consequences

- Each step module is reviewable beside its own test; rule scenarios stay readable.
- Fixture changes touch every scheduler test, so keep the fixtures generic.
- A best_of_n task can start with fewer attempts than planned. The server must compare
  finished workers with `variant.of`, not with the plan's `n`.
- `TeamPlanSchema` does not validate `dependsOn` references or cycles. Validating them when
  a plan is accepted is cheaper for the user than the escalation above, and a dependency
  cycle still stalls the run until it is cancelled.

## Limits that pass

Short memory used to be handed to the scheduler as a smaller `maxParallel`, so a best_of_n or
debate task was escalated for a shortage that ends by itself.

- `SchedulerInput.slotLimit` is the number of sessions memory has room for right now. It limits
  what starts, never what a task may ask for: the ceiling above keeps the configured
  `maxParallel`, and nothing is escalated because of `slotLimit`.
- A task that needs more workers than there are free slots waits while anything of the run is
  open. With nothing open, waiting would free no slot, so it starts with the slots there are.
- When even two workers do not fit, both start actions carry `oneAtATime`. The server makes both
  folders first, from the same commit, then runs the workers one after another in a single slot.
  A session on each of their accounts is reserved until their turn, so other work that starts in
  between cannot take an account past the session limit its owner set.
- A start that short memory makes smaller, one by one or with fewer attempts, waits until quiet
  sessions were asked to make room (ADR 032). `slotShortage.ts` finds it by asking the scheduler a
  second time as if there were no `slotLimit`; the driver uses the same answer to see whether
  memory is what holds work back, also beside a free slot.
- `schedulerRuns.test.ts` plays whole runs with seeded random plans, limits, busy accounts and
  memory. It fails on more sessions than allowed, in the run or on an account, on a run that stops
  with work left, and on a task given up although it could start with every slot and account free.

## Reviewers that join late

A round used to wait until every reviewer could start at once, so finished work lay idle while
slots stood empty, and a slot came free only when the last reviewer had answered.

- With `slotLimit >= reviewersPerTask` a round opens as soon as one slot is free. Its panel is
  chosen then and kept on the task as `reviewPanel`: those that can start take a seat, the others
  wait. `seat_reviewers` seats them later, after merges and before new rounds and new tasks.
- A reviewer who waits only because its account is busy does not hold back new tasks. One that
  can no longer review is replaced by somebody who is not on the panel yet, or its seat is dropped
  and the run says "only k of n reviewers".
- A reviewer's slot is free as soon as its session has closed, and the scheduler looks again then.
  The last one's slot is kept until the round has closed: the fix of rejected work goes first.
- With fewer slots than reviewers a round still waits for a run with nothing else open. All its
  reviewers then take their turns one after another; it used to go on with as many as fitted.
- The look for changes, the check and the reviewed commit belong to the round and happen once,
  when it opens. Reviewers wait for them. One round of a run opens at a time, because two checks
  side by side slow each other down and can both fail for it. Work that waits only for that does
  not hold back new tasks.
- The look for changed agent settings is the exception: it is taken again right before each reviewer
  opens, because another agent can have the worker write in the folder while a seat waits. When it
  finds some, the round ends the way it does at its opening, and no fix is sent into that folder.
  `guardTaskFolders` takes the same look before every turn of a team agent, whoever starts it: a
  worker woken by a teammate's question, a stage of a pipeline, another account that goes on with
  kept work, a try after an outage. The task then stops for the owner.
  Only a worker that is asked for a better answer in the session it has open is not looked at, since
  no CLI starts for it. If one has to after all, the look comes first.
- What Uriel's own check leaves is not the agent's. Settings files that git ignores, such as a `.env`
  the check copies into place, are taken out after it when they were not there before it.
- What the project itself puts into a new folder is the owner's, not an agent's. A git hook that
  writes a `.env` into every worktree stopped each task at its first turn, and a retry the same way.
  Now the settings are read as soon as git has made a folder, before any agent opens in it, and the
  looks above compare with that. Whoever changes, replaces or deletes such a file is still stopped.
  - On the commit the run started from, all that is there counts as the project's, while no agent of
    the run has its CLI open. A program of one that has can write into a new folder before the look.
    On any other commit the hook can have made the file from what an agent wrote, as
    `cp .env.example .env` does. In both cases a file counts only when a folder of the run already got
    the same one, by path and digest. The integration folder is made before any worker opens, so what
    a hook writes alike everywhere is always known.
  - The price: when a hook writes something else into each folder, such as a port of its own, a task
    that starts while others are at work is refused. A retry after them starts.
  - A file that git does not ignore never counts, new or tracked. The worker's commit would take it
    up, and git merges no such work into the integration folder, which got the file as well. The task
    is refused before its first turn; the project has to ignore the file.
  - The run keeps paths and digests (`givenSettings`), never contents. One stored without them goes
    by the old rule. A hook that copies 400 files makes 49 KB of it, so clients are not sent it.
  - Uriel's own check leaves such a file as it was. Its contents are held in memory meanwhile, so
    when a restart cuts off a check that had changed it, the task stops for the owner.
- A resolver or fixer answers only for settings files that it wrote itself. The integration folder is
  made again before it opens there when some that are in no commit were left in it. When a hook puts
  others there than before and its CLI loads them, it is not started: the merge fails, or the check
  stays red, with that reason. The run is not failed for it.
- The test "waits for the whole round when work is open and fewer slots are free than reviewers"
  described the old rule. It is now "opens a round with one free slot, and the other reviewer
  waits for its own".

## Quota that comes back

An account without quota used to end the task, although its provider had named the reset.

- The scheduler is given `now`. A task whose accounts open again at a known time is parked with
  `park_task` instead of escalated, whatever step it is at. [ADR 042](042-tasks-wait-for-resets-and-outages.md)
  has the rules.
- The liveness property is now: every idle run with a ready task has an action or a stored wake
  time. `schedulerProperties.test.ts` checks it for single states, and `schedulerRuns.test.ts` for
  whole runs with quotas, resets and a clock. No run there starts on a closed account, gives a task up
  before a known reset, or loses a review round or a verdict through a limit.
