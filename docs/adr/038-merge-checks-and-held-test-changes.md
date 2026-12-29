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
  task's name. Nothing is reverted: a task may be red on its own until a dependant lands. The task is
  `merged` before that check runs, so what depends on it does not wait for the check; the next merge
  and the end of the run do.
- **The same files are not checked twice in the integration folder.** The final check reuses the last
  merge's result. A run in a task folder is not reused: that folder can hold installed dependencies
  and other ignored files that a tree id does not see. After an agent's turn the check always runs.
- **A deleted test file, a test taken out of a file that stays, or an added skip marker in a
  resolver's or fixer's change holds the run.** It stops at the final approval gate even when it asks
  for none, the summary lists what was weakened, and one reviewer from another provider reads the
  change. A renamed test, or one moved unchanged to where a runner still looks, does not count.
- **A helper's change stays only once it was examined.** The commit the turn started from is noted on
  the run. A turn that fails, is cancelled or is cut off by a restart is undone before anything else
  is merged or checked: its commits and files are copied to a checkpoint, then the integration
  branch goes back. Only Uriel's own integration folder is ever reset.
- **A fixer that does not finish gets one more run of the check,** so a failure that does not come
  back does not fail the run.
- **Approval is the final gate, not a task escalation.** An escalated task can only be retried or
  skipped, and neither means "I accept this". The task whose merge the resolver made is marked, and
  is merged on the integration branch only; nothing reaches the owner's branch without approval.

## Consequences

- A run with N merges runs the check about N times where it ran it once. `checkBeforeReview: false`
  does not turn this off; it is about reviews.
- A server restart during a merge check loses that merge's verdict. The final check still runs.
- Detection reads file names and the lines of the patch, not the language. A test emptied in place,
  excluded by configuration, or removed in a form the line patterns do not know is not seen.
- A resolver that commits the merge itself has its commit accepted (since 2026-12-27) when it is the
  tip of the integration branch and holds both the branch as it was before the turn and the task's
  commit. Its changes to tests are looked at like any other. Whoever drops one of the two sides fails,
  also when the files look resolved.
- What a check changed is put back before anything else is done in its folder. When git cannot, as on
  a full disk, it is tried again for two minutes (since 2026-12-29). A task then stops with the reason,
  and a retry goes on from its branch in a new folder. In the integration folder the next merge, check
  or fixer tries once more, and does not start when it still cannot.
- The integration folder is put back on the run's branch when a resolver, or the owner, left it on
  another one or on none; a merge there would be missing from the run. What was in the folder and on
  no branch is copied to a checkpoint first, and a line in the run names the commit.
