# ADR 030: Claude Code's earlier history is added to the usage totals from its own summary

Date: 2026-12-10
Status: accepted. Builds on ADR 019.

## Context

The owner's Claude Code `/stats` showed 38.6b tokens for Claude Code alone, while Uriel's Usage page
showed about 12b for every tool. Uriel's own counts were right: recomputed independently from the raw
files, every figure matched exactly. The gap is history Claude Code has deleted. It removes
transcripts older than about 30 days (the oldest left on this PC was from Nov 10), so about 25b
tokens of Claude Code history survive only in `~/.claude/stats-cache.json`. The v2 spec planned
"summary only" days from that file and the core contract and the web page already show a
`daily_summary` coverage, but nothing on the server produced it.

## Decision

- **A reader.** `claudeStatsCacheReader` (infrastructure, behind `ClaudeLifetimePort`) reads
  `stats-cache.json` (format version 5) defensively and caches by size and modified time. A missing
  file, bad JSON or another version gives nothing, and the totals are then what is on disk.
- **Claude's own method.** Claude Code's total is the lifetime totals in that file plus the
  transcripts newer than its `lastComputedDate`. Uriel does the same: for every model and kind
  (input, output, cache read, cache write) the earlier history is the lifetime figure minus what the
  stored rows already add up to for the days before `lastComputedDate`, never below zero. It cannot
  count a token twice, even if Claude Code deletes a transcript Uriel has already read, because Uriel
  never deletes rows it has read.
- **Where it goes.** In range "all" the earlier amounts, split by kind and model, join the totals,
  the Claude Code row and the models, and are priced by the same table. They do not touch the days,
  the active-day count, the projects or the "through Uriel" share, because they have no date.
  Sessions are the one exception (see Consequences). Days that Claude Code recorded only as a total (its daily list, from Sep 23 here) are drawn
  on the chart as totals only and are not added again. In the 7, 30 and 90 day ranges those days are
  added as totals only, with no input, output or cache split and no dollar value.
- **Told plainly.** Claude Code's coverage becomes `daily_summary`, with a sentence that says how
  much was taken from its own totals and from which dates, and the hero shows a "daily totals only"
  chip when its parts do not add up to its total.
- **The boundary day.** Rows from the `lastComputedDate` day onward are counted as rows. Taking that
  day as already inside the lifetime totals left Claude Code at 37.8b, 0.78b under the 38.6b that
  Claude Code displays; counting it gives 38.7b. The second reproduces the number the owner compares
  with, so it is the rule. If the file already holds part of that day, up to about 0.5 to 0.8b
  (about 2%) is counted twice; the other reading would be short by the same size.

## Consequences

Measured on this PC with the built server and the real files: Claude Code all time 38.74b (input
122.6m, output 189.7m, cache read 37.16b, cache write 1.26b), all tools 40.10b with Codex 462m and
OpenCode 901m; 90 days 19.04b; 30 days 11.05b, unchanged because no summary day falls in it. Output
reads about 3% above Claude Code's own display and the total 0.2% above.

Nothing extra is stored. `scripts/check-usage-totals.mjs` proves the all-time total a second way,
from the raw files, and exits 0 only when both it and the per-message figures match.

Models that appear only in Claude Code's totals and have no price are listed as unpriced, so the page
offers to set a price for them and their dollar value is missing, as it is for any unpriced model.
Sessions: the file also holds Claude Code's own `totalSessions`, which covers the days before
`lastComputedDate`. In range "all" the Claude Code session count is that figure plus the stored
sessions that began on or after that day, and never less than the stored count (so 50 became 164
here against Claude Code's 153 plus newer ones). Ranges with a start have no such count and keep the
stored one. If Claude Code changes the file's format the reader returns nothing and Uriel falls back
to what is on disk.
