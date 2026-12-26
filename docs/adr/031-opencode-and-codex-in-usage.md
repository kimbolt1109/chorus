# ADR 031: OpenCode's new tables and Codex's per-thread totals in the usage numbers

Date: 2026-12-10
Status: accepted. Builds on ADR 019 and ADR 030. Amended 2026-12-26 (forked Codex sessions).

## Context

After ADR 030 the owner pointed out that OpenCode and Codex were far too low as well. Comparing each
tool with its own figures showed why, and that Uriel's earlier check had only compared Uriel with the
files Uriel reads.

- **OpenCode** reported 7.9b for itself (`opencode stats --all`); Uriel showed 0.90b. `opencode.db`
  holds two generations of tables. Uriel read the early `message` table (3,146 assistant rows).
  OpenCode 2.x writes new sessions to `session_v2`, `session_message` and `session_part`: 46,254
  assistant rows with `tokens.input`, `output`, `reasoning`, `cache.read` and `cache.write`. Summing
  the new rows reproduces OpenCode's own figures exactly. All 91 early sessions also exist in the new
  tables, and 3,144 of the 3,146 early assistant rows share their id with a new row: they are migrated
  copies.
- **Codex** keeps a `threads` table in `~/.codex/state_N.sqlite` with a `tokens_used` per thread:
  467 threads and 5.804b in total, from May 16. Uriel read the rollout files, and only 70 of the 467
  threads still have one. Those 70 add up to exactly Uriel's 0.46b, so `tokens_used` is the same
  measure as Uriel's total. The other 397 threads have no file and no split into input, output or
  cache; `thread_history_1.sqlite` keeps conversation items but no token events.

## Decision

- **OpenCode reads both generations.** The early table is read first and the new `session_message`
  assistant rows after it, joined to `session_v2` for the folder. A message found in both ends up as
  one row from the newer table, because stored rows are keyed by source and message id and a new row
  replaces its stored copy. The two early rows with no new copy still count. `outputTokens` stays
  output plus reasoning, as the early parser did, so both generations have the same shape.
- **Each table has its own cursor.** The scan position is a small JSON with one watermark per table.
  An old plain-number position means "early table read to here, new table never read", so a database
  Uriel already scanned is re-read once. An OpenCode with only the early tables still works.
- **Codex adds what its files no longer hold.** `CodexThreadTotalsReader` (behind
  `CodexThreadTotalsPort`) reads the highest `state_N.sqlite`, read-only, only threads with
  `tokens_used` above zero. For each thread, the extra is `tokens_used` minus what the stored rows of
  that session already add up to, never below zero. A positive extra is added as a total-only amount:
  no input, output or cache split, no dollar value, the thread's model and folder, dated at the day
  the thread began, and counted as one session. It counts in every range whose window holds that day.
  A thread whose rows cover it adds nothing, so nothing is counted twice.
- **Told plainly.** Codex's coverage becomes `daily_summary` with a sentence that says how many
  threads, how many tokens, that Codex deleted or cut them short, and that they are dated at the day
  each began. The hero chip reads "totals only" for any tool.
- **A failed read keeps the last good one.** Both the Codex and the Claude Code summary readers return
  the last good reading when a later read fails (a database Codex has locked, a file being written),
  so the page does not flicker down by billions. They return nothing when the file is gone, when the
  layout is no longer the one they know, or when there has never been a good read.
- **A forked Codex session counts only its own turns (2026-12-26).** The running total of a fork goes
  on from its parent's, in the rollout file and in `tokens_used`, so the parent was counted again
  for every fork. A fork's first total is now split by the size Codex gives for that turn
  (`last_token_usage`); in the older layout, which copies the parent's lines into the fork's file,
  everything before the fork's own `thread_settings_applied` line is the parent's. The parent's part
  is stored as `inherited_tokens`: it is no use, but it covers its share of `tokens_used`, so it
  does not come back as a total-only amount. A first turn that ends at the usage limit repeats the
  parent's total with the parent's last turn. Codex writes a `token_usage_record` line for each
  answer of the model, so a first total without one before it is the parent's as a whole. Checked
  with real forks made by Codex 0.172.0 (with and without the limit) and 0.180.0 (without it) in an
  empty home against a loopback stand-in for the API; the older layout is known from Codex's source
  only. Every rollout file is read again once. A fork whose file shows neither sign, or whose file
  Codex has deleted, is still counted with its parent's tokens: too much rather than too little.
  `scripts/check-usage-totals.mjs` still takes a fork's whole final total, so it reports a
  difference on a machine that has forks.
- **Free routes cost nothing.** A model whose id ends in `-free` is priced at zero (a custom price
  still wins), so it is not offered "Set a price".
- `usageSummary.ts` was split into the summary, its assembly and the valuing of a step; the real-data
  summaries for all, 90 and 30 days are byte-identical before and after.

## Consequences

Measured on this PC with the built server and the real files, range all: OpenCode 7.92b (input 340.4m,
output with reasoning 40.7m, cache read 7.52b, cache write 23.1m, matching `opencode stats --all`),
Codex 5.804b (exactly the sum of `tokens_used`: 461.9m by kind from rollouts and 5.34b total-only from
381 threads), Claude Code 38.87b, all tools 52.59b. 30 days: 19.95b; 90 days: 32.84b.

`scripts/check-usage-totals.mjs` proves OpenCode's figures from SQL over the raw tables and Codex's
total-only part from the per-thread totals, besides everything it already proved, and exits 0 only
when every pair matches.

A Codex thread that ran for weeks is counted wholly on its first day. Twenty threads with no tokens
are left out. The unpriced list is 22 models, mostly relay ids, and offers "Set a price" for each.
If OpenCode or Codex change their layouts again the readers return less and the totals fall back to
what can still be read.
