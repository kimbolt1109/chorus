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
  The token overhead of a full start (Task 9) was not measured here: that needs real turns.

Codex note: 24 MB is the app-server at rest before any thread starts; it says nothing about
a working Codex session's later size.
