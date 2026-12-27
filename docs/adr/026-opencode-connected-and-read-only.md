# ADR 026: OpenCode connected, with vendors, a read-only mode, and a model that is always sent

Date: 2026-12-10
Status: accepted. Amends ADR 021 for OpenCode.

## Context

On this PC OpenCode 2.4.6 was installed and signed in, yet Uriel showed an amber "Signed in?"
because its probe never read `opencode auth list`. It listed about 460 models in one flat list and
offered only `auto` mode, so under ADR 021 it could only review inside a throwaway copy. And a turn
sometimes failed with `auth: Authentication required` for no visible reason.

## Decision

- **Probe.** `--version`, `models --standalone` and `auth list --standalone` run in parallel. The
  credentials become vendor groups: `ModelInfo.group` is the provider id, and `ProviderStatus.groups`
  says which vendors are connected. A credential name connects a vendor when, with letters and digits
  only, it equals the vendor id or is its prefix (so "OpenCode" connects `opencode` and
  `opencode-go`). One connected vendor makes `signedIn: "yes"`; none, or none that matches, is
  `"unknown"` with a warning, because free routes may still answer. A failing `auth list` is a
  warning and the models stay a flat list. Connected vendors come first and a model's label is its
  name without the vendor.
- **Settings** shows Ready, "N of M vendors connected" and **Connect another**, which opens
  `opencode auth login` in a terminal through `backends.signIn`.
- **Read-only `plan` mode.** OpenCode's own `plan` agent denies only edits; in a live turn it still
  ran a shell command. So Uriel launches `opencode acp` with an inline config
  (`OPENCODE_CONFIG_CONTENT`, the OpenCode 2.x `permissions` list where the last matching rule wins)
  that denies everything, allows `read`, `grep` and `glob` (never `.env` files), allows exactly the
  six team bridge tools by name (`chorus-team_team_status`, `_team_post`, `_team_inbox`, `_ask_agent`,
  `_report_status`, `_submit_result`), and then denies edit, shell, web fetch, web search and
  subagents. Uriel also declines any permission request for a tool that is not a read. A test ties the
  six names and the server name to the real `TeamBridge` and `TeamSessionPool`. `plan` is offered
  only on OpenCode 2.4.6 up to but not including 3.0.0; any other or unknown version refuses it at the
  handshake.
- **The model and mode are always sent** (`AcpFlavor.confirmSelection`, OpenCode only). Before its
  catalogue has loaded OpenCode reports the last used model as current, and that value is provisional.
  Uriel used to skip the `session/set_config_option` call when the reported value already matched, so
  OpenCode never stored a model for the session and fell back to the owner's configured default,
  which was a route whose plan had ended.

## Consequences

Evidence. Read-only, live on this PC with `opencode-go/muse-ember-1.1-free`: a plan-mode turn told to
create a file left none, and the same prompt in `auto` created it; a shell request left no file; a
read and grep turn answered from a seeded file; through the real adapter a plan-mode session called
the bridge's `submit_result` and an unrelated MCP server's tool was unavailable. The `auth` failures:
88 controlled sessions with the model always sent had no failure; mimicking the old skip failed in 3
of 10 plan and 2 of 10 auto sessions; on the real adapter 11 of 16 sessions completed before the fix
(auto 4 of 8) and 16 of 16 after. OpenCode's own log and database showed the failing sessions had no
stored model and used the configured default, so this was not a plan-mode or config problem.

Open. A real team run with OpenCode in the review seat has not been done (`HUMAN_WORK_LIST.md`).
Read-only is unproven on other OpenCode versions and, in a live turn, for a project that has its own
`opencode.json`. The owner's `~/.config/opencode/opencode.jsonc` still names a dead default model:
Uriel never edits it, and a plain `opencode` session started by hand still falls back to it. The
`chorus-team` name is written in three places; the drift test pins them. The same skip-when-current
logic still applies to agy and the generic flavor, which show no sign of the problem.
