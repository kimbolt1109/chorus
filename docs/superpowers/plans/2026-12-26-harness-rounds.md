# Harness improvement rounds (started 2026-12-26)

Branch `feat/harness-rounds` = `main` + PR #13 (playbook, still open). Worked in `.worktrees/harness`
because the owner's `uriel` command runs `apps/tui/dist` from the main checkout.

## Brief

Goal: Uriel's orchestration gives better team/council results at lower cost and memory, backed by
current research, with every change proven by a local check.

Words: "best in the world" -> measurable bar below (not provable as a ranking); "memory efficient" ->
bounded memory (peak and resident set measured); "harness" -> the layer that plans, prompts, verifies,
routes and records around agent CLIs; "math" -> exact operating characteristics, not hand-waving.

Keep: stack (TypeScript monorepo, Tauri shell), current behaviour and stored data, verified usage totals.

Bar: the verification-first loop of mature coding harnesses; the measured memory study in
`docs/research/agent-memory-2026-12-11.md`.

Approach: audit code and research first, then 3 rounds, each shippable. A full Rust rewrite is not
planned: add Rust only where a measurement says it wins.

Done when (per round):

- `pnpm run build`, `pnpm run lint`, all workspace tests pass on Windows.
- Each backlog item has its acceptance check run and recorded here.
- An adversarial review of the round's diff has no confirmed bug left.

Assumed: no publishing (push/merge/release) and no real-model quota spend without the owner's yes;
the running Uriel is never stopped.

## Status

- [x] Baseline: PR #13 verified on Windows. Build passed; lint failed only on this file's format;
      a few tests timed out under load.
- [x] Research and audit, and a ranked backlog of 18 items.
- [x] Round 1: items 1-7, reviewed and fixed. Build and lint pass, and 5,054 tests pass with
      3 skipped (core 560, server 3,045, web 1,146, terminal 303).
- [x] Round 2: items 8-14, reviewed and fixed. Build and lint pass; core 727, server 3,389 with
      3 skipped, web 1,157 and terminal 308 tests pass.
- [x] Round 3: items 15-18, reviewed and fixed. Build and lint pass, and 5,885 tests pass with
      3 skipped (core 894, server 3,520, web 1,162, terminal 309).
- [x] Research report: `docs/research/harness-research-2026-12-26.md` (34 cited sentences judged
      against their sources).

## Round 1

| #   | Change                                                     | Commits                            | Local evidence                                                 |
| --- | ---------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------- |
| 1   | Transcript scanner decodes only usage lines                | c54433c                            | 1.2 GB of transcripts: peak RSS 1556 to 202 MB, 91 to 50 s     |
| 2   | Command output is bounded and not recopied per chunk       | 94fb2be                            | 32 MB line 4879 to 25 ms; 20k appends at 256K 2571 to 6 ms     |
| 3   | Send-backs respect session limits; skipped is not merged   | 0acf626                            | core 552/552 and routing 30/30; dependency test red then green |
| 4   | One pass rule; failed and lone attempts scored             | 2b85076, 7c89438, e5344c2, 8b8b3f3 | lesson scoring 6/6; playbook 20/20                             |
| 5   | Sessions follow mode and model; a lost session starts over | cf30c92, f098107                   | threads and providers 290/290                                  |
| 6   | Council judges get context; follow-ups return at once      | 09217a0, ade8041                   | council and API 147/147                                        |
| 7   | Reviewers load nothing a worker wrote                      | cf30c92 and the reviewer commit    | isolation, settings-diff and session tests red then green      |

An adversarial review of the round's diff (four areas, a reviewer and a skeptic for each) reported
13 problems and the skeptics confirmed all 13. Each was fixed with a test that failed first:
`9d02927` (isolation, session settings), `288e0e6` (check restore, verdict reasons, pipeline
retry), `a7b63bf` (council follow-ups, block repair and parsing), `586a10f` (terminal memory). The
serious one: OpenCode agent and mode files, missing from the settings list, gave a read-only
reviewer shell and edit rights.

Item 7 limits:

- An ACP agent does not say where its "always allow" is stored. If one writes it into the task
  folder, that task is escalated instead of reviewed.
- Instruction files (`CLAUDE.md`, `AGENTS.md`) are not compared; they are text.
- A project `.env` is compared only before an agent whose CLI declares that it loads one (Qwen,
  which has a setting for excluding project variables). OpenCode was probed offline and ignores it.
  What Antigravity loads from a project folder was not checked.
- A later pipeline stage still loads settings an earlier stage wrote. Both are workers with the same
  permissions.

## Round 2

| #   | Change                                                                      | Commits                                     | Local evidence                                                                            |
| --- | --------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 8   | History is read by rows; streamed text is saved in snapshots; old events go | 1466c63                                     | 111,000 rows: under 30 MB live heap, same totals, a quarter slower; deltas write under 3x |
| 9   | A best-of-N judge sees each attempt's diff and check result                 | 230a383                                     | seeded order and evidence tests; a winner that fails review or check scores as failed     |
| 10  | The lesson screen reads clause by clause and holds risky lessons            | ef70e3d, 9cce49f, 3b03793, 17bd48b          | the audit's and the reviewers' probe rules are tests                                      |
| 11  | A failed check is compared with the branch point; an empty diff goes back   | d947d3f, 71ad0f4, a8b4b36                   | red-base, missing-dependency and empty-diff tests                                         |
| 12  | A paired device without write access is refused write-class calls           | 2b0414c, f6223b3, bef104b, 1fce010, 3460cc0 | a table test names every RPC method; end-to-end tests with a read-only device             |
| 13  | Every council ballot counts once; a pass must show its checks               | eef6c44, a7b7a7e, 670fbad                   | a ballot passes only as a permutation; the audit's empty pass is refused                  |
| 14  | A silent turn fails at a limit; turns a CLI starts by itself are kept       | cdf7914, 14223d5, 588b3a6, 4f375d2          | fake-clock tests                                                                          |

An adversarial review of the round's diff (four areas, a reviewer and a skeptic for each) reported
21 problems and the skeptics confirmed 20. Each was reproduced and then fixed with a test. The
serious ones: a device without write access could read every webhook token and signing secret,
which is all it takes to fire a hook; an "always allow" the owner gave carried over to that
device's next turn; and a check that failed for missing dependencies was reported as failing
before the task.

Limits:

- The lesson screen matches English words. It can be reworded around (ADR 037), refuses some honest
  rules, and does not say why a lesson is held.
- A new paired device still starts with write access. In ask mode the CLI's own saved allow rules
  apply. A thread once given "always allow" stays closed to read-only devices, without saying why.
- The branch-point comparison reads failure lines as text and was not tried on captured real runs.
- With no reviewers in a team, a "no change" that gives a reason passes from the second round.
- Events older than 30 days are deleted at start and once a day. A killed server keeps only the
  last snapshot of a running thought or command.
- The web cross-check and verification sections, the terminal's seat positions and the gateway's
  `verificationPassed` read the latest round, not the one the chair decided on (fixed in round 3,
  1845c83).
- The idle limits have no settings control, and an ACP agent's own limit fires first.
- Not checked against a live CLI or a real model.
- Over the 400-line guide: `threadSessionRunner.ts` (791), `teamReviewMergeRunner.ts` (603),
  `councilRounds.ts` (571), `councilView.ts` (547), `teamWorkerRunner.ts` (519).

## Round 3

| #   | Change                                                                             | Commits                                                       | Local evidence                                                |
| --- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------- |
| 15  | The goal reaches every agent whole; a long handoff keeps turn one and last reply   | 365a414, 6d30e70, b8a637f                                     | a goal limit appears once in each prompt; 40-run handoff test |
| 16  | The check runs after each merge and names the culprit; weakened tests wait for you | a22b20f, 094a6a7, 760c7c4, 807ee4d, 980b2fe                   | two branches that fail together; a fixer that deletes a test  |
| 17  | An unknown model runs a plain council; quotes are capped; usage is stored          | d78ae81, 413926a, 1845c83, 904d3f3, 5f6688f                   | five voices: cross-check prompts at 28% of their old size     |
| 18  | A passing provider error is retried once; a retry keeps the work already done      | b5d5f07, 14910eb, 60d40bf, 59a1fda, 5df99d5, 3ab1d1a, 4899e45 | fake-clock retry and kept-work tests                          |

A second adversarial review covered round 3 and round 2's fixes (five areas, a reviewer and a
skeptic for each). It reported 20 problems and the skeptics confirmed 19. One of those is older
behaviour (a message steered into a running turn is not stored) and is left. The other 18 were
fixed, with four gaps found alongside them (3f69268 closes one in item 12's permissions). The
serious ones: a resolver that failed could leave a deleted test for the next merge to commit
unseen; a retry could delete a failed worker's uncommitted files without a word; a long handoff
could drop every reply; and a read-only device's message could reach a session still in auto mode.

Limits:

- The fix commits of this round have their tests and a spot check, not a second review.
- The check runs after every merge, so a run with N merges runs it about N times;
  `checkBeforeReview: false` does not turn that off.
- Weakened tests are found line by line: an emptied test body, a test inside a block comment, or
  one excluded by configuration is not seen. A held change is approved at the run's final gate.
- A folder kept because its work could not be carried over is locked; remove it with
  `git worktree remove -f -f <path>`.
- Retries of best-of-N and debate tasks start new branches, and a server restart drops verdicts
  already returned in an unfinished review round. Retrying one task twice at the same moment is
  not guarded, as before.
- A pipeline retry still deletes a failed stage's uncommitted files without saying so, as before.
- A pipeline task may now get one reviewer instead of two, since a provider that wrote the branch
  does not review it while another can.
- A resolver that commits by itself still fails the merge.
- A badly formatted failing council verdict that names no fix and no unmet check can still be
  repaired into a pass. In the terminal, a debate voice that answered only the first round shows
  no answer.
- A gateway request with no model name still runs `fugu`. The chair and the second debate round
  still quote answers in full.
- Not checked against a live CLI or a real model.
- Over the 400-line guide: `threadSessionRunner.ts` (793), `teamReviewMergeRunner.ts` (643),
  `councilView.ts` (550), `teamService.ts` (535), `teamWorkerRunner.ts` (530), `prompts.ts` (426),
  `teamPipelineRunner.ts` (426), `teamIntegration.ts` (409).
