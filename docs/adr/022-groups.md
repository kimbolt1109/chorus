# ADR 022: Groups replace Routing and Team defaults as the main setting

Date: 2026-12-09
Status: accepted; its settings part is superseded by ADR 033 (teams and councils are set up per run)

## Context

Uriel chooses team models through two settings sections. Routing is a table of which model handles
each task difficulty. Team defaults names the lead, the reviewers and the judge. The two only make
sense together, and neither says whether the chosen models can do the job. A review, for example,
needs a reviewer on a different provider from some builder (ADR 011). The v2 design
(`docs/superpowers/specs/2026-12-08-chorus-v2-design.md`, section 8, decision D6) makes a group the
unit instead: one named set of members, each with seats and a strength.

## Decision

- A group has a name, members, and a policy.
- A member has a model reference (profile, model and effort), at least one seat (`lead`, `builder`,
  `reviewer`, `judge` or `voice`), and a strength (`light`, `standard` or `heavy`).
- The policy holds the parallel limit, reviewers per task, review rounds, pass score, usage cutoff,
  plan and final approval, review isolation (`native_only` or `allow_isolated`, see ADR 021) and a
  budget.
- Groups are saved in preferences as `groups` and `defaultGroupId`.
- `compileGroup` is a pure function in `packages/core/src/orchestration/groups.ts`. It turns a group
  into the team options the engine already reads. Builders are ordered by strength for each task
  difficulty (for example, a hard task lists heavy builders first, then standard). Reviewers and
  judges come from the members holding those seats, and the lead judges when no judge is set. An
  advanced routing table, when it is set, replaces the compiled lists, so older settings are kept.
- `describeGroup` returns what a group can do. When it cannot do something, it returns one sentence
  naming what is missing.
- Each group comes with a readiness report. The model scorecard is served as `orchestration.scorecard`.
- The New team run dialog offers the saved groups (the default first) beside "Team defaults". A
  group that cannot run a team shows why and cannot be started; a runnable group is sent as
  compiled team options, keeping the team defaults check command. The Layers suggestion card's
  "Start a team run" opens the same dialog.

## Consequences

Built today:

- The group contract and the settings page for groups.

Still open:

- Routing and Team defaults still exist as settings sections beside Groups.
