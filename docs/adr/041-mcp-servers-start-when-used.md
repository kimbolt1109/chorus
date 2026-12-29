# ADR 041: MCP servers start when they are used

Date: 2026-12-27
Status: accepted

## Context

Claude Code starts every stdio MCP server of the owner in every session, whether the session calls it
or not. With four small stand-in servers, five idle sessions cost 1,895 MB and 77 processes. Real
servers are often larger.

Uriel can stand in for these servers only if that changes nothing else the owner set up. Measured
with Claude Code 2.1.358 on an empty home and a loopback API:

- An HTTP entry in `--mcp-config` replaces a server of the same name in every scope, without
  `--strict-mcp-config`. A plugin's server is named `plugin:<plugin>:<server>`. Tool names, saved
  approvals, remote servers, hooks, plugins and skills stay as they are.
- A server the owner rejected would come back that way, so Uriel has to leave it out.
- When a plugin brings the same command a second time, Claude Code starts it once. Replacing one of
  the two starts the other.
- Claude Code gives up on a silent HTTP tool after 5 minutes and on a silent stdio tool after 30.

## Decision

**Uriel answers for the owner's stdio servers and starts one at its first call.** The address is
`/mcp/hub/<session token>/<server>` on Uriel's own listener, under the rules of
[ADR 009](009-team-bridge-over-http-mcp.md): loopback is checked before anything else, the token is random and
ends with the session, everything else is a 404, and a body has at most 8 MB. Greeting, ping and lists
come from a saved copy.

**Claude Code goes first.** A server Uriel does not know is started by Claude Code, as before. When
Claude Code reports that it runs exactly the command Uriel read from the settings, Uriel starts the
server once in the background, reads its lists and saves them. Later sessions use the copy. It is
refreshed at each start, and a session is told when a list is no longer the one it was given.

**A copy counts for one definition in one place.** The definition is the command, the arguments and
the names of the variables. The place is the session's folder. All worktrees of a repository are one
place, and so are all chats without a project, which each run in a new folder; a shared server has
none. So a server that offers other tools in another project shows the right ones, and two branches
that define it differently do not undo each other's copy. A copy that no session used for a month is
removed.

**A copy does not stay wrong.** A server can offer other tools while its definition stays the same.
When the value of a variable changed since the copy was read, the server counts as new again. Uriel
keeps a digest of the values for this, in memory only. A copy that was not compared with the server
since Uriel started, or for a day, is used at once and read again in the background, and all open
sessions are told what changed.

**Each server has a mode**, under Settings → Data and maintenance:

| Mode              | Process                                                             |
| ----------------- | ------------------------------------------------------------------- |
| private (default) | One per session, from its first call until it rests or closes       |
| shared            | One for all sessions, in the home folder; never for a project's own |
| direct            | Claude Code starts it with every session, as before                 |

**Some servers stay direct**, and Settings says why:

- It sends its client requests (project folder, a model, questions) or channel messages.
- Its program is in the project folder, or the tool that starts it looks for it there, as `node .`,
  `python -m`, `uv run`, `npm run` and `cargo run` do. An agent that may only edit files could change
  it between the start of the session and the first call.
- The project brings it, in `.mcp.json` or in the owner's settings for that project, and it does not
  plainly come from elsewhere. Plain are a full path outside the project and a package that npx, bunx
  or uvx fetches.
- Its entry has fields Uriel does not know, or a plugin brings the same server again.

The whole session stays as before when

- the settings hold lists of allowed or denied servers, or an organisation manages them: in files, in
  the Windows registry (`SOFTWARE\Policies\ClaudeCode`) or in a Mac's managed preferences. The last
  two are looked up once while Uriel runs;
- a proxy would catch loopback requests, and with them the session's token. Claude Code sends them to
  the proxy for https too;
- `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` or `CLAUDE_CODE_MCP_ALLOWLIST_ENV` keeps variables from MCP
  servers, or `CLAUDE_CODE_SHELL_PREFIX` puts a program before them. Uriel does not copy these.

If Claude Code reports that it cannot reach a server through Uriel, Uriel hands nothing over until it
is restarted.

**Secrets stay in the owner's settings.** Uriel reads the values when a server starts, and neither
saves, logs nor sends them on. The copy holds a hash of the definition and the names of nothing
secret. What a server writes to stderr is dropped. If the definition, or anything from the project's
own files that decides what would run, differs from what the session was opened with, the server is
not started and the call says so.

**Calls** run side by side under Uriel's own ids. Progress, cancelling, errors, prompts and resources
pass through. A server that crashed starts again at the next call. A result over 8 MB fails that call
only. A silent call gets a sign of life each minute for 25 minutes, so it has the 30 minutes a stdio
server has, unless the owner set a time limit.

Codex, lean team agents and council seats are unchanged; the last two start without the owner's
servers. A light thread gets only the project's servers this way ([ADR 043](043-light-threads.md)).

## What it gives

The built server and everything it started, with Claude Code 2.1.358 and four stand-in servers.
Private memory and number of processes, one run each on a busy PC:

| Sessions | Before, idle | Now, idle  | After a call in one | A call in each, private | A call in each, shared |
| -------- | ------------ | ---------- | ------------------- | ----------------------- | ---------------------- |
| 1        | 476 MB, 17   | 247 MB, 5  | 288 MB, 8           | 288 MB, 8               | 284 MB, 8              |
| 3        | 1,167 MB, 47 | 573 MB, 11 | 618 MB, 14          | 701 MB, 20              | 621 MB, 14             |
| 5        | 1,895 MB, 77 | 894 MB, 17 | 940 MB, 20          | 1,107 MB, 32            | 941 MB, 20             |

The first call to a server waits for its start. It took 0.9 to 1.2 s as a whole turn, against 0.4 to
0.5 s before.

## Limits

- The numbers come from stand-in servers. What the owner saves depends on theirs.
- In private mode a session saves nothing on a server it has called.
- The first session with a new or changed server starts it directly, also the first in each project,
  and Uriel starts it once more to read it.
- After a restart of Uriel, and once a day, each server a session was given is started for a moment to
  look at its lists again.
- A worktree gets the copy of its repository. If the server offers something else there, the session
  is told once the server started.
- A server that should work in the background from the start, such as a file watcher, only does so from
  its first call. Set it to direct.
- A server that lists resources is started when a session in another folder asks for the list, because
  the resources may be the first folder's files.
- A server does not get the few variables that only Claude Code has, such as its messaging socket.
- A lazy start also reads what the project folder holds at that moment. Whatever could lead to another
  program is looked at again right before the start: files and packages the command names, the names
  in `package.json`, `.npmrc`, `bunfig.toml` and the variables that make an interpreter load code. A
  file that only the server itself reads is not. With a direct start such a change would count from
  the next session on.
- claude.ai connectors could not be tried without a login. Uriel does not touch them.
