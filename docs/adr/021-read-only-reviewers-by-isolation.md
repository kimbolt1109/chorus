# ADR 021: Reviewers and council voices may be kept read-only by isolation

Date: 2026-12-09
Status: accepted (amends ADR 011). For OpenCode, [ADR 026](026-opencode-connected-and-read-only.md)
adds a native read-only Plan mode, so on OpenCode 2.4.6 up to, not including, 3.0.0 it no longer
needs this isolation.

## Context

ADR 011 requires a reviewer to be on a different provider and to support native Plan mode. Plan mode
is what keeps a reviewer from editing. Some tools have no Plan mode. Antigravity has an Ask mode
with no Plan mode. OpenCode and other ACP tools only run in an automatic mode, where the tool never
asks before it edits. Under ADR 011 these tools could never review or vote, which removes useful
independent voices. The v2 design (`docs/superpowers/specs/2026-12-08-chorus-v2-design.md`, section 9.6)
allows them when a reviewer can be kept read-only another way.

## Decision

- The rule from ADR 011 that a reviewer is on a different provider stays.
- The rule that a reviewer supports native Plan mode becomes "can be kept read-only", in one of two
  ways:
  - Native: the tool's own Plan mode, used whenever the tool has one (Claude Code and Codex today).
  - Isolated: the reviewer works in a throwaway detached worktree at the exact commit under review.
    The worktree is deleted afterwards. A merge always uses the recorded commit, never a branch
    name, so nothing a reviewer does can change what is merged.
- A council voice on a tool without Plan mode works in one of two places. On Antigravity it works in
  the live project folder, and Uriel declines every edit and every command request. On OpenCode and
  other automatic tools it works in a throwaway worktree made from a snapshot of the current folder,
  uncommitted work included. Such a voice is offered only in a git project.
- A verdict records `readOnly` as `native` or `isolated`. A group can require `native_only`.
- ASSUMPTION: an isolated reviewer can still run commands, as a builder can. It carries the same
  risk as a builder, not less, so the owner can switch isolation off per group.

## Consequences

Built today:

- Council turns run only on providers that offer Plan mode. The council runner refuses any other
  provider and never falls back to a writable mode.

Still open:

- Isolation for tools without Plan mode. This covers the throwaway worktree, the `readOnly` field
  on verdicts, and the council voice rules above.
- The tests this decision needs: that a reviewer's changes never reach the merge, and that an
  Antigravity reviewer is eligible only when the group allows isolated review.
