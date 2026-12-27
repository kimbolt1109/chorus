# ADR 035: A thread-first terminal workbench that owns its server

Date: 2026-12-21
Status: accepted

## Context

`apps/tui` began as a supervision view: six tabs over the shell snapshot that could list threads,
run a council, approve or deny, and attach another agent's TUI. It cannot start a conversation.

The owner wants the terminal to work like Claude Code or OpenCode — one command, a conversation, a
composer, streaming tool cards and approvals — and wants it to cover what the web workspace covers.

Three questions had to be settled: where the agent work runs, how the terminal gets a server, and
how the screen is drawn.

## Decision

- **The terminal is a client.** Provider adapters, SQLite, pty sessions, Git and the preview proxy
  stay in `apps/server`. `apps/tui` keeps importing `@chorus/core` only; it does not import
  `@chorus/server`, which the workspace layering forbids and which would double every adapter.
- **`uriel` starts its own server when it needs one.** With no `--server` and no `APP_URIEL_URL`, the
  client spawns `apps/server/dist/index.js` as a child process on a free loopback port, with a token
  it made itself, and connects. `--server`/`--token` attach to a running instance; `--no-start`
  refuses to spawn.
- **The terminal stops its server the way the desktop shell does** (changed 2026-12-27). It drives
  the server over stdin and stdout (`APP_SHELL_STDIO=1`), sends `chorus.shutdown` when it quits,
  waits up to 8 seconds, and only then ends the process tree by force. Killing the server outright,
  as the first version did, left the agents' commands and MCP servers running. When the terminal
  itself is killed, its end of stdin closes and the server shuts down in order. On Windows that
  needs a hidden `cmd.exe` between the two: libuv puts a direct child in a job that dies with its
  parent, and a detached server has no console, so closing one of its shells opened a visible
  terminal window. The `cmd.exe` costs about 6 MB while the terminal runs.
- **One server per data folder** (added 2026-12-27). The terminal's server and the desktop app's use
  the same data folder. A second server took the first one's live work for what a crash had left
  behind: it cancelled open approvals, stopped chats, gave a team task to a second worker, and sent
  every timed message twice. The server's entry point now holds a SQLite `BEGIN EXCLUSIVE` on
  `server.lock` in the data folder for as long as the process lives. Windows frees it when the process
  dies, so a crash cannot leave it stuck, and no process id has to be checked. It then makes sure that
  nobody else has `chorus.sqlite` open, which also finds a 0.2.11 server that knows nothing of the
  lock. When the lock file itself cannot be used, that second check alone decides, after one second.
  The server waits 9 seconds for the folder, because one that is quitting may take 8, and then ends
  with one sentence that says what to do. A second server that runs but leaves the recovery steps out
  was rejected: when the first is started again, it would recover the second one's live work. An app
  of 0.2.11 that is started second still starts, because only the new server looks.
- **A terminal joins the open Uriel only when the owner allows it** (added 2026-12-27). `uriel` beside
  the open app would need the app's session token. That token is never on the disk, because agents run
  as the same Windows user and could answer their own approvals with it. The setting **Let a terminal
  on this computer join** (`terminalJoin`) is therefore off and says so. While it is on, the server
  keeps `terminal-join.json` in its data folder: its port, its process id and a key made for this run.
  The owner's account alone can open the file (`icacls`, or mode 600), and the server refuses to write
  a key that it cannot protect. When that happens at a start, it switches the setting off, so that the
  owner sees that nobody can join and can try again. The key works from this computer only, not through
  a proxy, and a paired device cannot change the setting. An orderly end removes the file; switching
  the setting off also ends the key and closes the connections made with it, at once, even when another
  change of the settings is still waiting. Nobody may go on acting as the owner after that, so a
  terminal that joined cannot pair a device, change what a paired one may do, or switch the setting on.
  What it changed or made in Uriel stays, as it does when the owner does it. After a crash the file
  stays, but its key opens nothing and the next start removes it. `uriel` asks the server on its usual
  address first, then the one in the file, and starts its own only when neither takes it. When the
  Uriel in the file runs but does not answer within 5 seconds, `uriel` says so instead of asking for a
  setting that is on. A terminal that joined never stops the server. When that server is closed, the
  terminal says so and what to do, and starts none by itself, because the lock may still be held.
- **Nothing in the current folder is run** (changed 2026-12-27). `uriel` is typed in repositories of
  any origin. The server is the one beside the client, or the one `APP_SERVER_ENTRY` names; it was
  once searched for from the current folder upwards. The server runs in its data folder, because
  Windows looks for programs in the current folder first, and the terminal names every program it
  starts by its full path for the same reason. That is not enough for a `.cmd` file, because npm's
  start `node` by its bare name. An attached tool that is one therefore runs with
  `NoDefaultCurrentDirectoryInExePath=1`, which it hands on: inside it, cmd.exe needs `.\build.cmd`
  for a script in the project folder. The editor starts in the home folder instead, because a window
  opened that way would keep the variable. The folder still reaches the server as the project to
  open.
- **The renderer stays dependency free.** A frame is an array of rows already fitted to the terminal
  width; the painter writes only the rows that changed since the last frame, using the existing
  `ui/ansi.ts` cursor and erase sequences. The alternative — adding a React or component TUI
  framework — would replace the repo's pure-function rendering style and its render tests.
- **The workbench is the default; the dashboard stays.** `uriel` and `uriel tui` open the workbench.
  `uriel dashboard` opens the six-tab view. Fleet supervision is a different job from a
  conversation, and the dashboard's behaviour and tests remain as they are.
- **Terminal chords are fixed for now.** `Ctrl+K`, `Ctrl+B`, `Ctrl+P`, `Ctrl+N` and the rest are
  documented in the `?` overlay. Reading Settings → Keybindings into the terminal is Phase 5, so a
  chord changed in the web app does not move here yet.
- **The folder `uriel` runs in is the workspace.** Like Claude Code, `uriel` takes the current
  directory as the project: the workbench finds the deepest registered project whose path contains
  it and, when none does, registers it with `projects.add`. The first message opens a thread in
  that project, so its agent runs with the folder as its working directory. `--continue` opens the
  project's most recently updated thread, `--resume` opens a picker of that project's threads, and
  `--resume <id>` opens one by id or unique prefix. A subfolder reuses its parent project rather
  than creating a second registration.
- **A `uriel` command on PATH comes from the npm global bin.** `scripts/install-cli.mjs` writes
  cmd, PowerShell and POSIX sh shims there that call `node apps/tui/dist/index.js` by absolute path;
  no new dependency or PATH edit is needed on this machine, and a rebuild updates the command.

## Consequences

Built by this decision:

- `apps/tui/src/bootstrap` — server discovery, spawn, orderly shutdown.
- `apps/tui/src/ui` — frame diffing, theme fallback, text input, markdown.
- `apps/tui/src/app` — state, keymap, actions, loop, folder launch.
- `apps/tui/src/views` — workbench layout and overlays.
- `scripts/install-cli.mjs` — the `uriel` shims, run with `pnpm run install:cli`.

Given up:

- A terminal app that works with no Node on the machine (it starts the bundled server).
- Rendering features that need a browser: the preview iframe, the QR image, the orb. The terminal
  prints a URL or a code instead.
- Instant startup of about a second, which the server takes to bind.

Still open:

- Shipping `uriel` in the Windows installer next to the desktop app.
- A `uriel timer` and `uriel workflow run` command family (ADR 025 already names the first).
