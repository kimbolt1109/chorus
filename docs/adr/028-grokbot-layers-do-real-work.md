# ADR 028: GrokBot layers record real handoffs, can be switched off, and the Chief suggests a team

Date: 2026-12-10
Status: accepted

## Context

`packages/core/src/orchestration/layers.ts` called itself "GrokBot-inspired". GrokBot is xAI's own
product pattern: a Chief of Staff bot on top of narrow single-job specialist bots, delegation that
the user can watch as messages between them, nothing risky without approval, and a Chief that looks
across the connected apps and recommends a small team.

Uriel had the contracts, a topology service and a scorecard card in Settings, but nothing called
`recordHandoff`, `completeHandoff` or `validateHandoffWrites` outside tests. The layers were a view
of provider status with no web page, no handoffs and no switch.

## Decision

- **A switch.** `preferences.grokBotEnabled`, on by default. Off: `orchestration.topology` answers
  `enabled: false` with empty lists, nothing is recorded, the Layers page explains GrokBot and offers
  "Turn on", the rail entry is hidden and the TUI says "GrokBot is off".
- **One typed handoff per dispatch** in the team engine, from the Chief to a specialist, closed in a
  `finally` when that specialist settles: solo worker, best-of-N attempt, debate implementer,
  pipeline stage and review fix turn (coder or the role of the task kind, `isolated_worktree`,
  `.git/` forbidden); proposal variants (thinker), reviewers (verifier) and judges (chair), all
  `read_only`.
- **Violations are shown, never fatal.** The paths a specialist touched outside its boundary are
  stored on the finished handoff. Workers are measured by their worktree diff against `baseRef`,
  reviewers by dirty files against `HEAD`. The last 20 finished handoffs are kept.
- **No effect on the engine.** `HandoffRecorderPort` is an optional dependency with a no-op default;
  the real recorder never throws into a team run, and active handoffs are dropped at startup because
  no team driver survives a restart.
- **The Layers page** shows the four layers, the connectors (the development replay provider is
  left out), active handoffs and recent ones as a Chief message with the specialist's reply, and the
  scorecard. It polls every 3 s only while the tab is visible.
- **The Chief suggests a team.** `recommendGroup` (packages/core, pure) looks at the connected
  providers, which OpenCode vendors are connected and the scorecard, and proposes a lead, builders,
  a reviewer, a judge and council voices. Rules: the strongest connected model leads (a score from
  at least three finished tasks outranks the model's own list order; since 2026-12-27 an untested
  model counts as 80 beside others of its tier, and a tool is ranked by the scores
  of its best tier only); a reviewer on another provider
  with native Plan mode beats one that needs an isolated copy; with a third provider the second
  builder comes from outside the reviewer's; models from vendors that are not connected are never
  chosen. "Use this team" saves it as a group with fresh ids and makes it the default.

## Consequences

- A judge or a proposal has no worktree, so it always shows as clean, and `CompletedHandoff` has no
  outcome field, so a failed specialist also shows a tick. Reviewers share the worker's worktree, so
  one reviewer's stray write appears on every reviewer's handoff. Fixing these needs a core change.
- `git diff` never lists `.git/`, so the coder boundary on `.git/` can hardly trip; the read-only
  reviewer check is the one that fires in real runs.
- The suggestion reads model names to guess a tier (`haiku`, `flash`, `mini` and `free` are light;
  `opus`, `pro`, `max` and `sol` are heavy). It is a starting point the owner can edit in Settings.
- The "In use" chip compares members and seats but not the default group.
- Verified: unit and integration tests (a real git solo run records a clean coder and reviewer
  handoff, and a reviewer that writes `stray.txt` is recorded as a `read_only` violation), and the
  page against this PC's real provider status. Not run: a long team run with several topologies.
