# ADR 024: Backends are saved custom providers per tool, taken over from Switchboard

Date: 2026-12-09
Status: accepted

## Context

The owner already uses Switchboard, a separate app, to switch each coding CLI between its official
account and saved custom providers. Switchboard does this by rewriting the tool's global settings
file. The v2 design (`docs/superpowers/specs/2026-12-08-chorus-v2-design.md`, section 19, decisions
D12 and D13) takes those features into Uriel's own provider list, so the owner does not need a
second app. Its rules are that tokens are stored encrypted for the current Windows user, and that
"Use everywhere" keeps Switchboard's behaviour and makes a backup first.

## Decision

- A saved custom provider is a backend. Backends are kept for four tools: Claude Code, Codex CLI,
  OpenCode and Qwen Code. A backend has a name, a base URL, a model name, an auth token, a maximum
  context length, and the options each tool needs.
- A backend can be used in two ways:
  - In Uriel: a provider profile names a tool and a backend. "Claude Code on my account" and
    "Claude Code on a custom backend" can then run at the same time. Uriel passes the backend to that
    one session when it starts the tool, and does not change the tool's global file.
  - Everywhere: the tool's global settings file is written so the tool uses the backend from any
    folder. The page says which backend is in effect everywhere.
- Tokens are sealed with Windows DPAPI for the current Windows user. The plaintext goes to PowerShell
  over stdin, never on a command line. Tokens never appear in logs, events, error messages, the shell
  snapshot, or anything sent to a paired device. Every result carries a masked token. `backends.reveal`
  is refused for paired devices, and so is every change: save, remove, clone, Use everywhere,
  sign-in and Switchboard import (decided 2026-12-09). A paired device may list and test backends.
- "Use everywhere" changes only the keys the tool's settings file owns, and keeps every other key.
  JSON files (Claude Code, Qwen Code) are written back in two-space form with LF line endings. TOML
  and JSONC files (Codex, OpenCode) are edited in place, so their comments and layout stay. The write
  is an atomic rename, one backup is made before the first change, and a byte-order mark at the start
  of the file is removed.
- Import: one action reads `~/.switchboard/state.json` and brings in its providers and selections.
  Tokens go straight into the encrypted store and are not shown.
- Independence follows the backend. For a reviewer on a different provider (ADR 011), a backend is
  its own provider, so Claude Code on a custom backend may review Claude Code on the owner's account.

## Consequences

Built today:

- The backend domain code in `apps/server/src/domain/backends/` and the adapters in
  `apps/server/src/infrastructure/backends/`, which include the DPAPI vault, the settings patchers,
  the atomic file write and the Switchboard importer. Test files sit beside them. The test results
  are not restated in this record.

Still open:

- Giving one Uriel session its own backend without changing the global file. For each tool, the
  record must show whether the session can take the backend by environment variable or start-up
  option, and what wins when both are set (spec section 19.4). Where a session cannot take its own
  backend, that tool offers "Everywhere" only.
- Whether Qwen Code can run in threads at all, which needs ACP (spec section 19.4).
