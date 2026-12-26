# ADR 024: Backends are saved custom providers per tool, taken over from Switchboard

Date: 2026-12-09
Status: accepted
Amended: 2026-12-26 (see "Going back to the previous setup")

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

## Going back to the previous setup (2026-12-26)

Going back used to remove every key a backend can set, so an owner with a gateway, key or Codex
provider of their own lost it. Where this section and the Decision differ, this section is current.

- Before the first switch away from the owner's setup, Uriel saves the values it is about to
  replace: for Claude Code the model and the five managed `env` keys, for Codex the root lines
  `model`, `model_provider` and `model_context_window`. The part that can hold a key is sealed with
  the same Windows vault as the tokens, and it is stored before the settings file changes. If the
  vault cannot seal it, nothing is changed.
- A switch also takes every `switchboard_*` provider table out of Codex's file. When the owner's
  `model_provider` names one of them, its tables are saved and put back too, because Codex refuses
  to load a file that names a provider it does not describe.
- "Restore previous setup" puts exactly those values back. It replaces the button "Use official
  account", because the previous setup may be the owner's own gateway. A model or context size that
  changed while the backend was in use is replaced too: it was picked for the backend.
- The address decides whose setup the file holds: `ANTHROPIC_BASE_URL` for Claude Code,
  `model_provider` for Codex. When it names something else than the backend, the owner or another
  program changed it after the switch. That address stays, with the keys beside it as they are,
  because a saved key must never reach an address it was not saved with. Of the other values, only
  those the backend wrote are replaced.
- The saved setup is kept in that case, and the answer says so (`previousSetupSaved`). The page
  offers "Restore previous setup" again, and the second time it replaces the newer address too.
- A value that was never saved is removed only if the backend wrote it. This is the case for a
  switch made by an earlier version, which saved only the model. The other values are then in the
  one-time backup beside the settings file (`settings.json.switchboard.bak`,
  `config.toml.switchboard.bak`), if that backup was made by that switch.
- A tool that is on no backend and has no setup saved is left alone when its previous setup is
  asked for.
- One change of a tool's settings file runs at a time. A second switch waits, so it cannot save the
  first backend's values as the owner's.
- Codex's file is changed only where its root section really is, and it is read again before it is
  written. A file that cannot be read, or that sets all of `model_providers` in one value, is
  refused with the line number.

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
