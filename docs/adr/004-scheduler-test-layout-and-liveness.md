# ADR 004: Scheduler test layout, shared fixtures, and how the scheduler stays live

Date: 2026-12-06
Status: accepted
Amended 2026-12-27 (see "Limits that pass")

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
    without a free slot.
  - A ready best_of_n task asks for `min(n, ceiling)` workers, where the ceiling is the
    smaller of `maxParallel` and the session limits of the usable preference profiles. The
    start action's `variant.of` reports the workers actually staffed.
  - A best_of_n or debate task whose ceiling is below two workers is escalated with a
    reason, because one worker is not a comparison.
  - A pending task that depends on an id the plan does not contain is escalated with
    "dependency <id> missing".
  - A review round that has to wait for slots holds them: no new task starts in that call.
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
- `schedulerRuns.test.ts` plays whole runs with seeded random plans, limits, busy accounts and
  memory. It fails on more sessions than allowed, on a run that stops with work left, and on a
  task given up although it could start with every slot and account free.
