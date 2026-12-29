# ADR 043: Light threads

Date: 2026-12-27
Status: accepted

## Context

Team agents can start without the owner's hooks, plugins, skills and MCP servers
([ADR 032](032-memory-usage-prices-and-what-was-left.md)). A chat thread always started with all of
them, and an owner with many skills pays for their descriptions in every request.

A chat differs from a team agent in one point: the owner works on the project in it, so what the
project sets up has to stay.

## Decision

**A thread can be light.** It is a choice per thread, off by default, made for a new thread or later.
It is part of what a live session is pinned to, so a change opens a new session at the next message,
and that session resumes the conversation. Forks keep the choice, and a scheduled task has its own
for the threads it starts. A team's threads follow the team's rule. An approval given "for this
session" ends with the old session.

A paired device without write access can neither start a light thread nor send words into one,
because the owner's hooks may be what stops an agent, and a light thread can run without them. It can
stop one.

**Hooks that can stop a tool stay (2026-12-29).** The owner's allow rules count in a light thread, so
the hooks that may limit them have to run. As soon as the owner's settings, one of their plugins or
the project's settings bring a `PreToolUse` hook, a light thread keeps all hooks, and the plugin that
brings one with all its skills, so such an owner saves less. The same when a settings file cannot be
opened. On Codex the rule is the same
([ADR 032](032-memory-usage-prices-and-what-was-left.md)).

A command or an agent that still runs in the background would end with the old session too. The
switch waits for it: messages go to the old session until that work is done, and the notice after the
switch says so. A change to or from full access does not wait, as before.

**Claude Code: the owner's own setup goes, the project's stays.** The session reads the owner's
settings, so their permission rules and backend count, as for lean team agents. Turned off by name are
their plugins, skills and commands. New for light threads:

- A plugin that the project's own settings switch on stays on, also when the owner has it on too.
  Skills and commands follow the same rule, by name. The project's are looked for where Claude Code
  finds them: in the thread's folder and those above it, up to the root of the repository.
- `--strict-mcp-config` is not used. It would drop the project's servers, and copying them into
  Uriel's MCP file would write the values of their entries to disk and start servers the owner
  rejected. Claude Code decides itself which of the project's servers run, in `.mcp.json` and in the
  owner's settings for this project, so a light thread never runs one that a full thread would not.
- The servers in the owner's settings are named in `deniedMcpServers`, and `disableClaudeAiConnectors`
  is set. A name that the project uses too is left alone, because a denial would take both. If the
  files with their names are there and cannot be opened, the session does get `--strict-mcp-config`,
  and the log says so.
- The project's servers start at their first call through Uriel
  ([ADR 041](041-mcp-servers-start-when-used.md)). No other server is handed over: an entry under its
  name would bring it back.

**Codex: everything goes, the project's too.** Its lean arguments turn off hooks, plugins, apps and all
MCP servers, and Codex has no switch for only the owner's. The hooks stay when one can stop a tool.

**The provider says which of the two it does** (`lightThreads` in its capabilities). Without it, and in
a profile that is lean for every session, the switch is not shown and the stored choice has no effect.
The web and the terminal show the same text from `@chorus/core`.

## What it gives

Built server, Claude Code 2.1.358, an empty home and a loopback API. The owner has four MCP servers and
a plugin with a server, a skill and a hook; the project has one server, a skill, an agent and a hook.
Memory is what one idle thread adds, the mean of two or three rounds. "First request" is its size in
characters.

| Case                                            | Full                 | Light               | First request    |
| ----------------------------------------------- | -------------------- | ------------------- | ---------------- |
| Servers start when used (default), 5 own skills | 148 MB, 3 processes  | 146 MB, 3 processes | 66,109 to 64,267 |
| Servers start when used, 150 own skills         | 151 MB, 3 processes  | 149 MB, 3 processes | 84,183 to 64,271 |
| Servers start with every session (switch off)   | 430 MB, 19 processes | 189 MB, 5 processes | 66,117 to 64,275 |
| Codex, same servers, no prompt sent             | 293 MB, 19 processes | 27 MB, 2 processes  | not measured     |

**On Claude Code a light thread saves little for an owner with a small setup: 2 MB and 3% of the first
request.** ADR 041 already keeps the servers from running. It pays off with many skills (24% with 150)
or with servers that start with every session (241 MB). The switch says so.

In every light Claude thread a file denied in the owner's settings stayed denied, the project's server
answered a call, and none of the owner's or the plugin's servers, hooks and skills were there. One
conversation went from full to light and back with its history and its native session id.

## Limits

- Claude Code can only turn off all hooks at once. When the owner's settings name any, and none can
  stop a tool, the project's hooks do not run in a light thread either.
- The owner's own agents (`~/.claude/agents`) and their `CLAUDE.md` are still loaded.
- The servers of a plugin that the project switches on start with the session, not at their first call.
- If Codex cannot say which servers are configured, the session starts in full and the log says so.
- Project `CLAUDE.md` files could not be tried: Claude Code loads none from the folder the probes had to
  run in. Nothing Uriel passes touches them.
- claude.ai connectors could not be tried without a login. Claude Code's documentation says that
  `disableClaudeAiConnectors` counts from any settings source.
