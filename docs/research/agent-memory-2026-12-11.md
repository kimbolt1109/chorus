# What a live agent costs (measured 2026-12-11)

Measured on the owner's PC (16 GB) with `scripts/measure-process-tree.mjs`, one process at a
time, free memory checked before each start (at least 3 GB), 45 s at rest, then three samples
5 s apart; the table shows the median. Each tree was killed by pid (`taskkill /T /F`) and
confirmed gone. No prompt was sent and no tokens were spent.

| Tool | Variant | Processes | Private MB | Working set MB |
| --- | --- | --- | --- | --- |
| Claude Code | full session (`--model haiku --permission-mode default`, owner's hooks run) | 17 | 691 | 651 |
| Claude Code | lean session (project/local settings only, empty MCP config) | 1 | 178 | 125 |
| Claude Code | one quota read (`get_usage`, sampled every second) | 1 | 197 peak | n/a |
| Codex | `app-server` at rest | 1 | 24 | 53 |
| OpenCode | `acp` at rest | 3 | 519 | 319 |

Claude Code full, by process name (private MB): `claude.exe` 245, `node.exe` x4 249,
`uv.exe` 122, `python.exe` x2 54, `cmd.exe` x3 14, `conhost.exe` x4 5, `uvx.exe` 1,
`browser-use.exe` 1. The helpers are the owner's session hooks, plugins and MCP servers;
Claude Code itself is only about a third of the tree.

One quota read answered in 4 s with a 197 MB peak.

Derived figures:

- `AGENT_MEMORY_MB` for Task 16 is 700: the largest full session (Claude Code, 691 MB)
  rounded up to the next 100.
- Lean on Claude Code saves 513 MB and 16 processes at rest. Whether team agents run lean
  stays the owner's decision; no product code was changed for it. By construction the team
  bridge still works lean: lean sessions are started with an explicit MCP config file holding
  the bridge server (`prepareSessionArgs` writes it whenever lean is on). What lean removes
  that a team agent might miss is the owner's user-level hooks, plugins and MCP servers.
  The token overhead of a full start is measured under "Lean first turns" below.

Codex note: 24 MB is the app-server at rest before any thread starts; it says nothing about
a working Codex session's later size.

## Lean first turns (Task 9, measured 2026-12-11)

Six first turns through the built server on Claude Code (`haiku`, effort low, prompt "Reply
with exactly OK."), three with the profile's `lean` off and three on, each in a fresh folder
and thread. Token figures are Claude Code's own session records for the turn
(input = uncached input, plus cache write and cache read); the server's normalized run tokens
(input including cached) are in parentheses.

| lean | run | input | cache write | cache read | output |
| --- | --- | --- | --- | --- | --- |
| off | 1 | 2 | 76,738 | 0 | 4 |
| off | 2 | 2 | 45,024 | 31,715 | 4 |
| off | 3 | 2 | 45,020 | 31,715 | 4 |
| on | 1 | 2 | 44,547 | 0 | 4 |
| on | 2 | 2 | 14,587 | 29,960 | 4 |
| on | 3 | 2 | 14,585 | 29,960 | 4 |

Normalized run input totals: off 77,926 / 77,927 / 77,923; on 45,735 / 45,735 / 45,733.

Averages: cold first turn cache write 76,738 off vs 44,547 on (lean saves 32,191 cache-write
tokens). Warm turns: cache write 45,022 off vs 14,586 on; cache read 31,715 off vs 29,960 on.
Lean's whole first-turn context is about 42% smaller, and at rest it saves 513 MB and 16
processes (table above). Recommendation: lean on for team agents, unless the owner wants their
own hooks, plugins or MCP servers inside worker sessions. The team bridge MCP is not affected:
a lean session is started with an explicit MCP config file holding the bridge server
(`prepareSessionArgs` writes it whenever lean is on), over and above `--strict-mcp-config`.

## Resting a thread (Task 12 step 4, measured 2026-12-11)

Through the built server, full profile, one thread: turn 1, then the Maintenance panel's stop
(`maintenance.stopChild`, which closes the thread's session), then turn 2. A second thread ran
the same two turns with no stop between them. Three repetitions of the pair gave the same
result; the figures below are the last pair.

- Process tree of the server process: 1,033 MB private / 19 processes before the stop,
  159 MB / 3 processes after. Resting released 874 MB: the agent's tree (claude.exe 258 MB,
  its node helpers 426 MB across 5 processes including the server's own, uv 210 MB, python
  54 MB, the rest small).
- Turn 2 cache read, from Claude Code's own records: rested 40,826 tokens, control 40,826.
  Identical: the provider's prompt cache is keyed by the prompt's content, not by the local
  process, so resting costs no cache reads. Cache write was lower rested (36,588) than control
  (41,733) in this pair.

## Cost per passed task (Task 10, traced from the code)

The join from a team task to its tokens exists today, through the session ledger:

1. `TeamTask.workerThreadIds` (and `activeThreadId`) name the worker threads.
2. Each thread's sessions are recorded by `ProviderSessionLedger.note` into `provider_sessions`
   (`source`, `session_id`, `thread_id`) whenever a native session id becomes known. The ledger
   accumulates every session a thread ever had; `Thread.nativeSessionId` alone only remembers
   the latest, so the ledger, not the thread row, is the exact source.
3. `external_usage` rows carry the same `session_id`, a `model`, and input / output / cache
   read / cache write / reasoning tokens per message. Joining ledger `session_id` to
   `external_usage.session_id` and grouping by the row's model gives a task's tokens per model.

Exactness by tool:

- Claude Code: exact. The ledger id and the transcript `sessionId` are the same UUID.
- Codex: exact for rows read from rollout files, whose thread id is the ledger id. Threads
  whose rollout files were deleted still contribute totals-only rows keyed by the same thread
  id (from `state_N.sqlite`), but those rows have no cache split and no priced value.
- OpenCode: exact by construction (the ACP session id is the database session id); not
  verified against a live run in this pass.
- Antigravity: no ledger (`ledgerSourceFor` returns null) and no external rows, because the
  tool keeps no records. Its tokens exist only in Chorus's own per-run usage records
  (input including cached, output, cached; no cache-write split).

What is lost: rows for files a tool deletes before the scanner reaches them (rows already
scanned stay in `external_usage`); Claude Code's older daily totals from `stats-cache.json`,
which have no session id by design; and any session whose id was never noted to the ledger.

A task counts as passed when it has verdicts and every verdict is a pass at or above the run's
pass score (the scheduler's rule in `decideReviewedTask`); merged tasks meet it by construction.

A pure function with this shape would compute the table (no product code was changed):

```ts
function costPerPassedTask(input: {
  tasks: readonly TeamTask[]; // verdicts, workerThreadIds, passScore per run
  ledger: readonly { threadId: string; sessionId: string }[];
  externalRows: readonly ExternalUsageRow[]; // sessionId, model, amounts
  internalRecords: readonly UsageRecord[]; // fallback for tools with no external rows
  valueOf(model: string, amounts: UsageAmounts): number | null;
}): { model: string; passedTasks: number; tokens: UsageAmounts; dollarsPerPassedTask: number | null }[];
```

One judgment call is left in that signature: a task whose workers used two models would count
once under each, unless the caller instead attributes the whole task to its assignee's model.

## Quota reads, before and after (Task 14, measured 2026-12-11)

Before: the poll read every enabled tool every 60 s, starting a CLI process per read — 12
starts per tool in 12 minutes (1,440 a day), around the clock. That figure is from the code
(the 60 s poll in `index.ts` calling `readQuota` unconditionally); it was not re-measured
with the old build.

After: the built server was booted on a temp data dir with background work on and its child
processes were sampled every 2 s for 12 minutes. Distinct `claude.exe` children: 2 — the
startup probe at 2 s and one quota read at 60 s. Distinct `codex.exe` children: 1 — one quota
read at 63 s. No further starts in the remaining eleven minutes: the next reads fall to the
ten-minute idle rule (and immediately after any turn settles). A quota read itself peaks at
197 MB (table above), so this also removes twelve 200 MB spikes per tool per twelve minutes.

## The installed 0.2.6 build, at rest and hidden (Task 15, measured 2026-12-11)

Measured on the installed release build with `scripts/measure-process-tree.mjs` (the Uriel.exe
tree: shell, server, WebView2). No thread was running.

| State | Private MB | Working set MB |
| --- | --- | --- |
| 20 s after launch (providers probing) | 953 (server 610) | 1,011 |
| Settled, about 1 to 3 minutes after launch (three samples) | 383 | not recorded |
| Window open, before closing | 383 | 513 |
| Hidden to the tray for 60 s | 379 | 153 |
| Shown again, 12 s later | 380 | 218 |

- Hiding keeps the process and its private bytes and drops the working set by 360 MB (513 to
  153): the memory WebView2 lets Windows page out. Showing the window brings it back lazily.
- The server's own start-up peak is real: 610 MB at 20 s, then 82 MB once the first probes and
  reads finish. At rest the whole app is 383 MB, in line with the 360 MB measured on 0.2.3. The
  start-up peak was not measured on 0.2.3, so it is not known to be new.
- Limits: one run, and no control. The same close was not measured on 0.2.3, so how much of the
  360 MB is the Low memory target and how much is Windows trimming a hidden window anyway is
  not separated. A thread was not streamed after showing the window again; the window is
  visible and all six WebView2 processes are alive.

## A real team run, lean and full (measured 2026-12-11)

`pnpm --filter @chorus/server run smoke:lean` is `apps/server/tests/smoke/leanTeam.mjs`: it boots
the built server on a temporary data folder, runs the same one-file goal twice on one Haiku-class
model (switch on, then off), samples `claude.exe` command lines and the server tree's private
memory every 2 s, and prints one JSON object with each run's status, lean and full process counts
and peak private MB.

Its first two attempts, on the Task 1 build, exited before any prompt with `claude_unavailable`:
Claude Code was signed in and its busiest quota window was at 97% used, then 99% (the script
requires under 95%). A third attempt on the built 0.2.7 server, later the same day with 6,361 MB
free, ran both team runs to `completed` (exit 0, `ok: true`, model `haiku`):

| Switch | Lean processes | Full processes | Peak private memory |
| ------ | -------------- | -------------- | ------------------- |
| on     | 1 (the worker) | 1 (Conductor)  | 1,135 MB            |
| off    | 0              | 2              | 1,843 MB            |

One goal, one worker, one run each, so the 708 MB difference in peak is one sample of one worker,
not an average.

## The usage summary, before and after (measured 2026-12-11)

`node --expose-gc scripts/measure-usage-summary.mjs` on the built server, before the memo
(Task 3) and after it. The script boots on a temporary data folder, rescans the tools' own
records, then calls `usage.summary` for `7d`, `all` and `7d` again; the third call repeats the
first. Totals between the two runs differ because the owner's tools kept writing records
(110,995 stored rows before, 111,246 after).

Before:

```
booted, before any scan: rss 93 MB, heapUsed 19 MB, process peak 94 MB
full first scan took 74 s
after the first scan, collected: rss 1134 MB, heapUsed 18 MB, process peak 2053 MB
usage.summary 7d: 2916 ms, heapUsed 18 -> 174 MB, rss 1134 -> 1136 MB, total tokens 12271973335
usage.summary all: 2108 ms, heapUsed 18 -> 81 MB, rss 1134 -> 1135 MB, total tokens 57462943567
usage.summary 7d: 1189 ms, heapUsed 18 -> 81 MB, rss 1133 -> 1134 MB, total tokens 12271749888
external_usage rows 110995 (claude_code 46817, codex 2191, opencode 61987)
```

After:

```
booted, before any scan: rss 90 MB, heapUsed 19 MB, process peak 91 MB
full first scan took 49 s
after the first scan, collected: rss 1131 MB, heapUsed 18 MB, process peak 2047 MB
usage.summary 7d: 1633 ms, heapUsed 18 -> 212 MB, rss 1131 -> 1134 MB, total tokens 12305027831
usage.summary all: 900 ms, heapUsed 19 -> 221 MB, rss 1131 -> 1134 MB, total tokens 57541676210
usage.summary 7d: 4 ms, heapUsed 19 -> 19 MB, rss 1131 -> 1131 MB, total tokens 12305027831
external_usage rows 111246 (claude_code 46853, codex 2191, opencode 62202)
```

The repeated `7d` call went from 1,189 ms to 4 ms, with no heap growth. The first call for each
range still loads every row, as before (Inventory 12 in the 0.2.7 plan).
