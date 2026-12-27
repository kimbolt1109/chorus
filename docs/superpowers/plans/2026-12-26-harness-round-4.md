# Harness round 4 (started 2026-12-26)

Continues `2026-12-26-harness-rounds.md` on branch `feat/harness-rounds`. The owner asked for less
memory per session, better tool use and reading, a full review, a free choice of language, and rules
that are derived and checked with mathematics.

## Brief

Goal: Uriel holds less memory per session, shows and reads tool output truthfully, survives restarts and
failures without losing work, and decides with rules whose gain and worst case are known.

Keep: stored data, current behaviour that is not named below, and today's number wherever a new formula
gains little.

Avoid: a rewrite for its own sake; a formula with a small gain; a saving that hides work from the owner.

Done when:

- Memory: the process tree for 1, 3 and 5 sessions, measured before and after the same way.
- Tokens and bytes: size of prompts, snapshots and streams before and after.
- Rules: gain and worst case computed, and a second independent derivation agrees.
- Safety: build, lint and all tests pass, and a fresh review of the diff has no confirmed bug left.

Assumed: no push, merge, release or real-model quota without the owner's yes.

## What the review found

Three groups of agents worked first: 11 audits, each with a skeptic who re-ran the evidence; 7
mathematical areas, each derived twice; and a research pass with an opponent. About 100 findings came
back, nearly all reproduced on temporary folders with stand-in agents.

### Decided against

| Idea                                         | Why not                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Rewrite the server in Rust                   | Saves about 73 MB once, a tenth of one full Claude Code session                             |
| Rust scanner for transcripts                 | The TypeScript fix takes the lasting memory gain; Rust adds only the first scan             |
| Charge a lean agent 300 MB instead of 700 MB | The commands an agent runs cost more than the agent; overflow would rise from 1-2% to 2-14% |
| Always-valid tests for lessons               | No gain over the exact rule at the same error                                               |
| Batch or bisect merges                       | There is almost never a queue of merges to batch                                            |
| Reorder tasks by critical path               | 4-5% at best, and one run in five gets slower                                               |
| Learned ranking of the eight lessons         | The limit of eight rarely binds                                                             |
| Shorter compaction window for Haiku          | Saves cents and risks a failed session                                                      |
| Ranked file list for the planner             | 49% of files found against 40% for the most recent files                                    |
| One attempt at a time in best-of-N           | Safe only when the check decides the task, which is rare                                    |
| A stronger model for the last fix            | One benchmark, one model; wait for own records                                              |

## Work

Status: `[ ]` open, `[x]` merged into the branch with its checks, `[-]` dropped with a reason.

### Wave 1

- [x] W1 Team safety: merge on top of the owner's own merge, dead runs, restarts that drop work, double
      retries, killed checks, resolvers that commit.
- [x] W2 Tool events: the full command on approvals, PowerShell as a command, real diffs for ACP edits,
      titles that name the target, failure reasons, marked cuts.
- [x] W3 Web thread view: redraw only what changed, no lost turns after a long disconnect, kept drafts,
      approval keys that cannot fire while typing.
- [x] W4 Web around the thread: sidebar, council, team, automation and phone pages.
- [x] W5 Terminal client: orderly stop, reconnect, truthful messages, starting the right server.
- [x] W6 Provider sessions: background approvals, lean Codex agents, project rules for Codex, signs of
      life, private memory notes off for judges and reviewers.
- [x] W7 Conversation memory: failed turns, forks, lost sessions, reverts, compaction, Hermes.
- [x] W8 Streams and storage: snapshot size limit, council summaries, unreadable rows, quick start.
- [x] W9 Automation, backends and usage: pile-ups, crashes, settings that get deleted, prices, scanner.
- [x] W10 Councils and learning: lean voices, repaired verdicts, ballots, three voices, trial limits.
- [x] W11 Git and files: snapshot index, clean-up, attachments, read-only devices.
- [x] W12 Processes: job launcher, terminal leak, start-up, measuring script.

All twelve were built in their own worktrees, reviewed by a second agent, fixed and merged one at a
time. The merged branch: build and lint clean, 7,264 tests pass (core 1,005, server 4,550, web 1,312,
terminal 397), plus the Rust suites; three live tests stay skipped because they spend quota. Merging showed four clashes that no package could see alone: kept
copies of unfinished work were deleted after a merge, a team run could continue without a task whose
row was unreadable, two rules for settling a crashed turn disagreed, and status commands inherited the
server's session token.

### Wave 2

- [x] X1 Team scheduling: wait for memory, rest at once, seat reviewers one by one, merged before check.
- [x] X2 Team context: owner messages, team tools, failure excerpts, fair diff shares, culprit merges.
- [x] X3 Shared, lazily started MCP servers.
- [x] X4 Streamed answers without resending the whole text.
- [x] X6 Team against one agent: the experiment.
- [x] Z1 Server follow-ups: the owner's deny rules for lean team agents, long paths, exit codes.
- [x] Z2 Client follow-ups: two ways the terminal lost an edit, delete warnings, Stop while waiting.

Built, reviewed, fixed and merged the same way. Build and lint clean, 8,250 tests pass (core 1,251, server
5,079, web 1,465, terminal 455). Two of the builders' choices were changed while merging: a running reply is
also saved every 30 seconds, because saving it only when it has grown fourfold could lose most of a long
answer when the server is killed; and the review rounds that X1 had moved to their own modules took over
X2's change lists there.

### Wave 3

- [x] X5 Light mode for one chat thread (after X3 and Z1, which it builds on).
- [x] Y1 Quota: wait for the reset, a reserve that depends on time left, longer outages.
- [x] Y2 "Remember this": a project fact into the instruction file that every CLI reads.
- [x] Z3 Follow-ups from wave 2: agent settings checked before a fix turn, a stricter "Read-only" label on
      approvals, two more lost drafts, tests that fail only on a busy computer.

Built, reviewed, fixed and merged the same way. Build and lint clean, 9,017 tests pass (core 1,334, server
5,464, web 1,736, terminal 483); four stay skipped. Measured, a light Claude thread saves little once MCP
servers start at their first use (2 MB and 3% of the first request with a few skills, 24% with 150), and the
switch says so.

### Wave 4: faults between packages

Six reviewers followed whole situations through the merged code, and a second agent checked each finding: 32
faults and about 20 smaller ones, nearly all older than round 4.

- [x] V1 One server per data folder; a terminal may join the open app if its owner allows it.
- [x] V2 Team runs: refused work that comes back, work on another branch that is lost, repeated attempts.
- [x] V3 Approvals that name the folder, the reason and what "always" grants; Stop ends Codex commands.
- [x] V4 A full disk no longer hangs a chat or ends the server; a revert keeps a copy and respects other chats.
- [x] V5 Terminal: messages, answers and keys that acted on the wrong thing.
- [x] V6 Web: drafts at the final gate, slow commits and pushes, honest texts.

Built, reviewed, fixed and merged the same way. Build and lint clean, 9,811 tests pass (core 1,370, server
5,838, web 1,878, terminal 725); four stay skipped. After the merge one label had to change: the button on a
running command says "Stop the turn" while its turn runs and "Stop background work" after it.

### Wave 5: leftovers and a last look

- [ ] L1 Folders: settings that the project's own git hook writes, and files behind links in a restore.
- [ ] L2 Terminal: message ids, Stop for helpers of an idle chat, dialogs that open late.
- [ ] L3 Server: a phone request that blocks the settings, questions of Codex helpers.
- [ ] S1 to S3 Three reviewers of the merged code: one chat, a team run, starting and upgrading.
