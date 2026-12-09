# ADR 019: Usage totals are read from each tool's own records

Date: 2026-12-09
Status: accepted

## Context

The v2 design (`docs/superpowers/specs/2026-12-08-chorus-v2-design.md`, section 11, decision D3)
asks for one usage view for every tool on this PC: Claude Code, Codex, OpenCode and Antigravity.
Each tool already records its own sessions and token counts, and Uriel records the sessions it
starts. If Uriel's sessions were counted from Uriel's records and again from the tool's records,
totals would be too high. The owner chose totals in tokens and in API-equivalent value, with
Uriel's part shown as a share of those totals.

## Decision

- Totals come from each tool's own records:
  - Claude Code: `assistant` rows with `message.usage` in the JSONL transcripts under the Claude
    config folder. A message is counted once per message id and request id, keeping the last row.
    Rows whose model is `<synthetic>` are skipped.
  - Codex: the rollout files under the Codex sessions folders. Each step is the growth of the
    cumulative `total_token_usage` since the previous row in the same file. `last_token_usage` is
    never summed, because it repeats across rows.
  - OpenCode: the assistant messages in its SQLite database, opened read-only.
  - Antigravity: no token records of its own, so Uriel's own records count for it. Its limits come
    from `agy usage --json`.
- Uriel's own records count only for a tool that has no records of its own.
- "Via Uriel" is a share of the total, never added on top of it. Uriel keeps a session ledger
  (`provider_sessions`) with every session id it starts. A session counts as Uriel's when its id is
  in that ledger.
- API-equivalent value uses the recorded cost when that cost is above 0, as OpenCode records one.
  Otherwise it uses the price table. A cache write is priced at the cache-write price, or at the
  input price when no cache-write price is set.
- Only counts are stored, never message text.
- The readers only read. The OpenCode database is opened read-only. `APP_HOME_DIR` points the
  readers at another home folder, and the tests use a temporary folder.

## Consequences

Built today:

- The readers for Claude Code, Codex and OpenCode, and the scanner that runs them.
- The summary service.
- The `usage.summary` and `usage.rescan` RPC methods.
- The Usage page.

Still open:

- The check script from spec section 11.6, `scripts/check-usage-totals.mjs`, which recomputes the
  totals by a second route. It is not in the tree at this commit.
