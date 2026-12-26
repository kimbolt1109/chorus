# ADR 038: Every merge is checked, and a helper that weakens tests waits for the owner

Date: 2026-12-26
Status: accepted

## Context

The check ran on each task before review and once on the integration branch after all merges. Two
branches that each passed alone and failed together were found only at the end, after dependants had
been built on them. A conflict resolver or integration fixer committed whatever it changed, unreviewed,
so it could turn a run green by deleting a test.

## Decision

- **The check runs after each merge** and is compared with the integration branch as it was before
  that merge (or with the base commit, the way reviews compare). A new failure is posted with the
  task's name. Nothing is reverted: a task may be red on its own until a dependant lands.
- **The same files are not checked twice in the integration folder.** The final check reuses the last
  merge's result. A run in a task folder is not reused: that folder can hold installed dependencies
  and other ignored files that a tree id does not see. After an agent's turn the check always runs.
- **A deleted test file or an added skip marker in a resolver's or fixer's change holds the run.** It
  stops at the final approval gate even when it asks for none, the summary lists what was weakened,
  and one reviewer from another provider reads the change.
- **Approval is the final gate, not a task escalation.** An escalated task can only be retried or
  skipped, and neither means "I accept this". The task whose merge the resolver made is marked, and
  is merged on the integration branch only; nothing reaches the owner's branch without approval.

## Consequences

- A run with N merges runs the check about N times where it ran it once. `checkBeforeReview: false`
  does not turn this off; it is about reviews.
- A server restart during a merge check loses that merge's verdict. The final check still runs.
- Detection reads file names and added lines. A test emptied in place, or excluded by configuration,
  is not seen.
