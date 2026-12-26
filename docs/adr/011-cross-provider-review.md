# 011. Required team reviews use a different provider

Date 2026-12-07

Status accepted

## Context

The design requires independent, read-only team reviews. The scheduler previously fell back to
another account or another model on the worker's provider. The owner chose to require a different
provider whenever the run asks for a review.

## Decision

- A required reviewer must use a different provider from the worker and support native Plan mode.
  Different profiles of one CLI are one provider. ACP flavors identify distinct providers. Replay
  can rehearse a team with zero reviewers and cannot submit a required review verdict.
- The scheduler waits when an eligible reviewer is busy. A task escalates when all eligible
  reviewers are out of quota or none are configured. Model-specific quota pools and account-wide
  limits both apply to routing.
- A provider that wrote part of the branch under review, in an earlier attempt that a retry kept or
  in an earlier stage, does not review it while a provider that wrote none of it can. When none can,
  one that did (never the current worker's) reviews it and the run posts a notice.
- The server locks reviewer and judge threads to their assigned model and Plan mode. Their
  tool requests can be declined and their questions can be answered.
- On restart, an unfinished task with an ineligible prior review returns to review before merge.
  The prior verdict stays in the task history.

## Verification

The scheduler tests cover provider identity, permission capabilities, quota pools, and busy
reviewers. The server tests cover reviewer permissions and recovery. The Replay browser test
verifies the blocker for a team whose worker and only reviewer share a provider.
