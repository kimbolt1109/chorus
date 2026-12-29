# ADR 032: Memory, the usage summary, per-version prices, and what was left as it is

Date: 2026-12-11
Status: accepted. Amended 2026-12-26 (one-hour cache writes; see the price rule below) and
2026-12-27 (lean team agents follow the owner's settings; quiet threads rest early while memory is
short).

## Context

0.2.6 measured what a live agent costs on this PC and lowered the memory the app and its agents
hold (`docs/research/agent-memory-2026-12-11.md`). 0.2.7 is the last planned upgrade: it finishes
the measured items, prices Claude models at the current list, and writes down every remaining
item as decided or as the owner's. Every number below is from that research document or from the
0.2.7 plan's measured table (`docs/superpowers/plans/2026-12-11-final-release-0.2.7.md`), and the
source is named each time.

## Decision

- **A quiet thread rests and resumes.** A session that has been quiet for its performance
  profile's idle time (5, 10 or 30 minutes) has its process closed and reopens on the next
  message. Measured through the built server, resting one thread dropped the server tree from
  1,033 MB in 19 processes to 159 MB in 3, and the next turn's cache read was identical rested
  and not rested (40,826 tokens), so resting costs no cache reads
  (`docs/research/agent-memory-2026-12-11.md`, "Resting a thread").
- **While memory is short, quiet threads rest early (2026-12-27).** The longest quiet goes first,
  and free memory is read again after each. A team run asks for this when work waits and memory is
  why; the 60-second sweep does it while less than the 1,500 MB reserve is free. A thread has to
  be quiet for two minutes and rests early at most once in ten. One with an open question, work in
  the background, or an approval given for the rest of its session is left alone, because a
  resumed session would ask for that approval again. The server does not know about an unsent
  draft; the draft stays in the composer, and sending it reopens the session (`earlyRest.ts`).
- **A team worker rests while its work is reviewed.** The worker's thread and bridge token stay,
  so a send-back reopens the same thread with resume; only the process goes away.
- **Quota is read when it can have changed.** A read starts a CLI process, so the poll reads a
  tool only when it was never read, ten idle minutes passed, a turn settled after the last read,
  or a window reset since. Before this, the poll read every enabled tool every 60 s (12 starts
  per tool in 12 minutes, 1,440 a day, from the code); after it, a 12-minute sample saw 2
  `claude.exe` starts and 1 `codex.exe` start
  (`docs/research/agent-memory-2026-12-11.md`, "Quota reads, before and after"). Two reset times
  within 60 s are the same reset (`RESET_DRIFT_MS` in `quotaWindows.ts`), because a tool's own
  clock jitters when a 0%-used window rolls forward.
- **A team run caps its agents by free memory.** One live agent is budgeted at 700 MB (the
  largest full session measured at rest, Claude Code at 691 MB in 17 processes, rounded up) and
  1,500 MB is reserved for the app and everything else, so a run starts fewer agents in parallel
  when memory is short, never below one
  (`docs/research/agent-memory-2026-12-11.md`, opening table and derived figures;
  `memoryCap.ts`).
- **The hidden window lowers its memory target.** Closing the window to the tray sets WebView2's
  memory target to Low and showing it restores Normal. On the installed 0.2.6, hiding for 60 s
  dropped the working set from 513 MB to 153 MB while the process stayed at about 380 MB private
  (`docs/research/agent-memory-2026-12-11.md`, "The installed 0.2.6 build").
- **Team agents other than the Conductor start lean behind one switch.** With `Lean team agents`
  on (the default), worker, reviewer, judge, resolver and fixer sessions on Claude Code start
  with only project and local settings and an explicit MCP config, so the team bridge still
  works (since 2026-12-27 with the owner's settings too, see the next rule). At rest a full Claude Code session measured 691 MB in 17 processes and a lean one
  178 MB in 1, a saving of 513 MB and 16 processes per agent, and a cold first turn saved 32,191
  cache-write tokens lean
  (`docs/research/agent-memory-2026-12-11.md`, opening table and "Lean first turns"). The per-role
  lean flags are proven by integration tests with the Replay adapter (Task 1 of the 0.2.7 plan).
  A real lean team run was measured after the release with `smoke:lean` on 2026-12-11 (its first
  two attempts exited `claude_unavailable` with the quota window at 97% and 99%, before any
  prompt): two team runs on Claude Code's `haiku`, both completed. With the switch on, the run
  used 1 lean process (the worker) and 1 full process (the Conductor) and peaked at 1,135 MB
  private; with it off, it used 2 full processes and peaked at 1,843 MB.
- **Lean team agents follow the owner's settings (2026-12-27).** Lean first meant that Claude Code
  did not read the owner's settings at all, so their deny and ask rules and the backend of "Use
  everywhere" did not count for a team's workers. Lean team agents now read those settings, as
  council seats do, and what makes a session heavy is turned off by name through `--settings`: the
  owner's plugins (`enabledPlugins`), their own skills and commands (`skillOverrides`, except names
  the project uses too) and, with `--strict-mcp-config`, every MCP server but Uriel's. Claude Code
  has no setting for only the owner's hooks, so `disableAllHooks` is set when their settings name
  any, or cannot be read; the project's hooks then do not run either. An ask rule can stop a worker
  until the owner answers, as it did before this ADR.

  **Allow rules do not count without the hooks that limit them (2026-12-29).** What an allow rule
  lets through may be just what a `PreToolUse` hook stops, whichever file the two are in. So where
  such a hook of the owner, of one of their plugins or of the project is left out, no allow rule
  counts. This holds for workers, reviewers and judges, also with the switch off, and for a lean
  profile. Uriel starts Claude Code with `--managed-settings`, a policy with
  `allowManagedPermissionRulesOnly`. Claude Code then obeys no rule of any settings file, so the
  policy repeats the ask and deny rules of the owner and the project; a rule for a file below a
  settings folder gets its full path. An "always" given in the session still counts, for that session
  only: a rule saved for the project would not count in the next one, so Uriel offers none.

  A lean team agent does not read the owner's file then. Uriel hands it a copy without allow rules,
  hooks and plugins in a file of the session's own, and the variables in the environment of the
  process, so that no token is written down. The backend counts as before, and the project's hooks
  run again (not for a reviewer or a judge, whose folder another agent wrote to). If only the project
  has such a hook, a worker runs it and the allow rules stay. Council seats and light threads keep
  all hooks instead, and the plugin that brings one. Without such a hook nothing changes.

  Tried with Claude Code 2.1.358 and a rule in each settings file: an allowed `git tag` asks in a
  worker and is refused in a reviewer, and deny rules hold. A `PermissionRequest` hook is never asked
  about an allowed tool, so it does not count here. Two gaps are left. Claude Code passes over the
  policy where an organisation manages it, and then the project's allow rules count. A hook that is
  written only into the list of a marketplace is not seen.

  Codex cannot leave the owner's rules (`~/.codex/rules`) out, and one that allows a command runs it
  outside the sandbox, also in Plan mode. So every lean or light Codex session keeps the hooks when
  the owner's or the project's `hooks.json` or `config.toml` names a `PreToolUse` hook, and the
  plugins too when one of them brings it. For a worktree Codex takes the project's hooks from the
  main repository, and Uriel looks there as well. In a reviewer or a judge only the owner's own
  hooks of that kind run: Uriel asks Codex for the list (`hooks/list`) and turns the others off by
  name for the thread. Tried with Codex 0.180.0. Open: rules that only a hook of the project limits
  still count for a reviewer, because that hook may run a script the worker changed.

  Measured with Claude Code 2.1.358 in an empty home against two loopback stand-ins for the API,
  with a denied file, a file to ask for, one plugin, two MCP servers and a hook in each settings
  file. "First request" is its size in characters:

  | Session     | Denied file | Requests to the owner's backend | Started besides the CLI | Memory | First request | With 150 own skills |
  | ----------- | ----------- | ------------------------------- | ----------------------- | ------ | ------------- | ------------------- |
  | Full        | refused     | 4 of 4                          | 3 MCP servers, 3 hooks  | 212 MB | 61,367        | 85,111              |
  | Lean before | read        | 0 of 4                          | the project's hook      | 143 MB | 61,255        | 61,255              |
  | Lean now    | refused     | 4 of 4                          | nothing                 | 140 MB | 61,255        | 61,255              |

  Without `skillOverrides` the 150 skills added 23,817 characters to a lean session. The owner's own
  agents (`~/.claude/agents`) are still listed, about 270 characters each.

  The owner's own `~/.claude/CLAUDE.md` is part of the first request too. How much it adds was not
  measured, and the table does not contain it: the home was empty, and Claude Code loads no
  `CLAUDE.md` from the folder the probes had to run in. By its debug log a worker looked for that
  file before this change as well: worktrees lie below the owner's home, and Claude Code reads
  `.claude/CLAUDE.md` in every folder above the one it works in.

- **The usage summary is reused until an input changes or 10 minutes pass.** `usage.summary`
  reloads every stored row (110,995 rows in the before measurement) when its inputs change: the
  local day, a store version raised by the writers of `external_usage`, `usage_records` and
  `provider_sessions`, the custom prices, the projects, the last-read times, the scan state and
  the Claude lifetime and Codex thread reads. Until then, and for at most 10 minutes
  (`USAGE_SUMMARY_MAX_AGE_MS`, the scan interval), a repeat request returns the stored summary.
  Measured with `scripts/measure-usage-summary.mjs`, the repeated `7d` call went from 1,189 ms
  to 4 ms with no heap growth, and no total changed
  (`docs/research/agent-memory-2026-12-11.md`, "The usage summary, before and after").
- **Claude models are priced per version from the 2026-12-11 list.** Each Claude version has its
  own entry from Anthropic's price list of 2026-12-11, cache write at the 5-minute rate, with
  Haiku 5.5's long-prompt tier over 100,000 prompt tokens (0.10/0.50 per million input/output at
  or under, 0.50/2.50 over). Every Opus was previously priced at the retired $15/$75 and every
  Sonnet at $3/$15, so the Usage page's dollar values went down: Opus 5.5 is 4/20 and Sonnet 5.5
  is 2/10. The GPT and Gemini models in the owner's records were priced the same day from their
  vendors' own pages (OpenAI's Standard short-context rates and Google's Paid Standard rates,
  fetched 2026-12-11; see `modelPricing.ts`). A version no entry matches is unpriced, never
  priced as a neighbour.
- **One-hour cache writes cost twice the input price (2026-12-26).** Anthropic keeps a cache write
  for five minutes or for one hour and charges 1.25 or 2 times the input price. Claude Code writes
  the split into its transcripts (`usage.cache_creation.ephemeral_1h_input_tokens`; checked with
  Claude Code 2.1.358 in an empty home against a loopback stand-in for the API). The one-hour part
  is stored beside the total, and the rest keeps the five-minute rate. Two recorded sessions, priced
  this way, give the cost Claude Code itself reported ($0.0077917 and $0.0022831); at the
  five-minute rate they came out 37% and 23% low. A cache-write price the owner typed in is used for
  every write. The one-hour column is added when the database opens, without a new schema version,
  so the previous release can still open it (`addedColumns.ts`). Transcripts still on disk are read
  again once; rows of deleted transcripts, and Claude Code's own totals for earlier days, have no
  split and keep the five-minute rate.

## Left as it is

One entry per remaining item, with its reason.

- **Lean chosen per task by the Conductor: not built.** The Conductor cannot see the owner's
  hooks, plugins or MCP servers, so its choice would be a guess, and a rule safe enough to bound
  it (research and docs tasks only) saves nothing on a run of implement tasks.
- **Lean per session for Codex: not built.** Codex at rest measured 24 MB in 1 process
  (`docs/research/agent-memory-2026-12-11.md`, opening table), and its lean setting is wired per
  tool, not per session. Built since: see [ADR 043](043-light-threads.md).
- **The Conductor stays full.** It is one process per run, and its plan decides the run's
  quality.
- **More than 40 source files over the roughly 400-line guide: not split.** Splitting working
  files for a line count risks regressions and helps no user.
- **The first summary after a change still loads every row.** About 58% of a summary call is
  loading rows from SQLite (0.7 to 2.2 s and 130 to 195 MB heap on 108,823 rows, in the 0.2.7
  plan's measured table). Loading fewer rows, totals in SQL or a worker thread would each change
  logic whose totals are verified, or the packaging.
- **The server peaks near 610 MB in its first 20 s after launch: explained, left.** The peak is
  the first scan plus the one summary the Today page asks for; at rest the installed server
  measured 82 to 101 MB over 10 minutes including a periodic scan (0.2.7 plan's measured table).
- **The save check cannot see an edit made in the same millisecond as the file's last write:
  accepted.** That is the usual limit of a check by modified time.
- **Cost per passed task: traced, not built.** The join from a task to its tokens exists through
  the session ledger and is traced in the research document ("Cost per passed task"); nobody
  asked for the feature.
- **A failed quota read is retried after 10 minutes or after the next turn: accepted.** The next
  turn or a manual read refreshes it sooner.
- **How much of the hidden-window saving is the memory target: not measured.** Separating it
  would need a 0.2.3 control installed again.
- **Team worktrees live under the data folder, so agents read instruction files in the folders
  above it: the product does not move worktrees.** The file concerned is the owner's; see
  `HUMAN_WORK_LIST.md`.
- **Built-in prices that step 7 of Task 4 could not verify, by name:** `gemini-3.5-flash`, which
  is not on Google's price page (only Gemini 3.5 Flash-Lite is), so the generic Gemini entry
  still prices it unverified; OpenAI's long-context rates (over 272K tokens), which a single
  price per model does not express, so the Standard short-context rate is used; and every other
  GPT or Gemini model the generic entries match but the vendors' pages fetched on 2026-12-11 do
  not list.

## Consequences

The owner will notice lower dollar values on the Usage page (every Opus and Sonnet repriced to
its own version), a **Lean team agents** switch in Settings where team defaults live, team
agents on Claude Code starting without the owner's own hooks, plugins and MCP servers (the
Conductor and the owner's own threads keep them), and a Usage page that answers a repeat request
in milliseconds until something changes. A future model version the table does not know shows as
unpriced until a price is set for it. The tray-restored streaming check still needs a quit from
the tray to run; it is listed in `HUMAN_WORK_LIST.md` and does not block this release.
