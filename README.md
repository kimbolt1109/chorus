# Uriel

Uriel (formerly Chorus) is a local workspace for Claude Code, Codex, Antigravity, and ACP agents
such as OpenCode, Qwen Code, and Hermes. Use one agent in a thread, run a team with a conductor,
Git worktrees, reviews, and approval gates, or put one question to a council of models. Uriel
starts the installed CLIs and uses their existing sign-in sessions.

The package names in this repository still start with `@chorus/`, and the data folder keeps the
Chorus name, so threads and settings from Chorus 0.1 carry over.

## Install on Windows

Paste this into PowerShell:

```powershell
irm https://raw.githubusercontent.com/kimbolt1109/chorus/main/scripts/install.ps1 | iex
```

It downloads the latest Uriel installer (about 26 MB) and installs it for your user, so it needs no
administrator rights. The app goes in `%LOCALAPPDATA%\Uriel`, with a **Uriel** shortcut on the
Desktop and in the Start menu, and Uriel starts when the install finishes. Uriel brings its own
Node.js runtime. Run the same command to update. Your threads and settings stay in
`%APPDATA%\chorus`. If Chorus 0.1 was installed with this command, the old app in
`%LOCALAPPDATA%\Programs\Chorus` is removed after Uriel installs (add `-KeepChorus` to a saved copy
of the script to keep it); quit Chorus from its tray icon first.

You can also download `Uriel-win-x64-setup.exe` from
[Releases](https://github.com/kimbolt1109/chorus/releases/latest) and run it. It is not
code-signed, so if Windows SmartScreen warns about a browser download, choose **More info**, then
**Run anyway**.

Uriel drives the agent CLIs you already use. Install Claude Code, Codex, Antigravity (`agy`),
OpenCode, Qwen Code or Hermes and sign in through that CLI first. Hermes runs every command without
asking, so it is off until you switch it on in Settings, and its threads need **Full access**.
Replay (dev) is built in and needs no account.

To uninstall, quit Uriel from its tray icon, then run:

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/kimbolt1109/chorus/main/scripts/install.ps1))) -Uninstall
```

## Run from source

Use Node.js 24 or newer, pnpm, and Git. Install a provider's CLI and sign in through that CLI
before using it in Uriel. If the provider is missing in Settings, check its installation or set
its native executable path. Replay (dev) is built in and needs no account.

```powershell
pnpm run setup
pnpm run build
pnpm --filter @chorus/shell dev
```

The desktop app is the Tauri shell in `apps/shell` ([ADR 018](docs/adr/018-tauri-shell.md)).
Running it from source needs a Rust toolchain; from a checkout it uses the built server and web UI.

The desktop launcher starts a server on a loopback port and opens the workspace. Closing the
window leaves Uriel running in the notification area. Use **Quit Uriel** from the tray to stop
the server and its provider sessions.

For browser-only use, run `node apps/server/dist/index.js` and open the launch URL printed in
your terminal. The URL includes a private session token. `pnpm run dev` runs the same server in
watch mode. See [.env.example](.env.example) for configuration and the location of local data.

## Threads and teams

1. Add a local project directory. Select **Replay (dev)** for a free test thread. Send a message
   for an echo, or send `show me everything` to try tool cards, approvals, a question, and a diff.
2. Choose **Use a separate worktree** when creating a thread to work on a fresh branch from the
   project's current commit. From **Thread actions**, choose **New thread in this worktree** to
   start a separate conversation in the same checkout. Open the right panel for diffs, files, the
   pull request, a local preview, and the terminal.
3. For a team run, use a Git project with at least one commit. In the **New team run** window,
   choose the lead, the builders and the reviewers, each with the model picker; the window starts
   with the team of your last run. Review the proposed plan, approve it, then choose whether to
   merge, open a pull request, or keep the integration branch at the final gate. After a merge the
   run's branches that your branch now contains are deleted; an attempt that was not merged keeps
   its branch.
4. A task that needs several steps can use the `pipeline` topology: two to six ordered stages run
   in one shared worktree, commit after each stage, and pass their outputs forward before the
   usual cross-provider review.

The lead needs a tool with Plan mode. Each builder is light, standard or heavy, which decides how
hard the tasks it gets may be. A builder whose tool does not have the project's permission mode gets
no tasks, and the run says so. A review that the run requires must come from a different provider
with read-only Plan mode; the window warns when no reviewer can check a builder's work, and such a
task waits for you. The rarely used numbers (tasks at once, reviewers per task, review rounds, pass
score, usage cutoff, approvals, check command) sit under **More options**. See
[ADR 033](docs/adr/033-team-and-council-chosen-per-run-and-phone.md).

**Settings → Data and maintenance** has a **Lean team agents** switch, on by default. Workers,
reviewers, judges, council seats and the playbook's own turns on Claude Code and Codex then start
without your hooks, plugins and MCP servers (on Claude Code also without your personal skills), up
to 500 MB less each; the Conductor and your own full threads keep them. On Claude Code they still
follow the permission rules and the backend in your settings, so a rule that asks can stop a worker
until you answer. Claude Code can only turn off all hooks at once: if your settings have hooks, the
project's hooks do not run in these sessions either. A hook that can stop a tool (`PreToolUse`) is
different: with one in your settings, a plugin of yours or the project's settings, council seats,
the playbook's turns and workers on Codex keep all hooks. Team agents on Claude Code leave yours
out, and then no allow rule counts for them, yours or the project's, so they ask or go without.
Reviewers and judges run no hooks and count no allow rules then, also with the switch off; on Codex,
which cannot leave allow rules out, they keep your own hooks of that kind. Turn the switch off and
all of them start with everything, as the seats of a council that a paired device without write
access starts always do. Whatever the switch says, team agents and council members do not use the
notes that Claude Code and Codex keep for themselves about a repository. See
[ADR 032](docs/adr/032-memory-usage-prices-and-what-was-left.md).

**Start MCP servers only when they are used**, in the same place and on by default, keeps your MCP
servers from running in every Claude Code session. Claude Code sees all their tools, and Uriel starts
a server at its first call. Below the switch you choose for each server: one per session, one for all
sessions, or started with every session as before. A server appears there after a Claude Code session
has started it once. See [ADR 041](docs/adr/041-mcp-servers-start-when-used.md).

**Light threads** start without your own hooks, plugins, skills and MCP servers. Choose it in the
**New thread** window, with the **Light** button or `/light` in a thread, or for a scheduled task;
it counts from the next message, or once background work is done, and the conversation goes on. Your
permission rules and backend still count. On Claude Code the project's own servers, skills and
agents stay, and so do its hooks unless you have hooks of your own. On Codex the project's hooks and
servers are left out too. If a hook can stop a tool (`PreToolUse`), all hooks stay, and so does all
of the plugin that brings it. On Claude Code it saves little unless you have many skills or plugins,
or let MCP servers start with every session. See [ADR 043](docs/adr/043-light-threads.md).

Projects can configure a check command for team integration. Pull requests require GitHub CLI
sign-in and a Git remote. Approvals that arise during a team task are available in the worker's
thread.

## Workflows and schedules

Open **Workflows** in the sidebar. A workflow runs its steps in order: a command, an agent turn,
or an approval that waits for you. A command step has a timeout (five minutes by default) and
retries after 5, 20, and 80 minutes. Triggers can be manual, an interval, a daily local time
(`HH:MM`, 00:00 to 23:59), or a local webhook (`POST /api/hooks/<token>`, optionally signed with an
HMAC header). Disabled workflows keep their history but do not start on a schedule. A run keeps
the steps it started with, so editing a workflow changes only later runs.

Run data never enters a command's shell text. A command reads it from the environment:
`CHORUS_INPUT`, `CHORUS_PREV_OUTPUT`, `CHORUS_STEP_<ID>_OUTPUT`, and `CHORUS_WORKFLOW_RUN_ID`. A
command that contains a placeholder such as `{{input}}` fails its step. On Windows, `cmd.exe`
expands `%VAR%` before it parses the command, so a command that contains `%CHORUS_` is refused when
you save it; read the value inside the program instead, such as `$env:CHORUS_INPUT` in PowerShell
or `process.env.CHORUS_INPUT` in Node. Agent and approval prompts still accept `{{input}}`,
`{{body}}`, `{{prev.output}}`, `{{step.<id>.output}}`, and `{{header.<name>}}`. A webhook body
reaches a prompt only between untrusted-payload markers, and the request headers a run keeps leave
out authorization and cookie headers and any header whose name contains token, secret, signature,
api-key, auth, cookie, password, or session.

The **Needs you** tab holds approvals and questions from workflows; answer one to let the run
continue. **Scheduled tasks** send a prompt to a new thread, an existing thread, or a fresh
session, and keep a delivery log. A workflow or schedule that was in flight when Uriel stopped
recovers when it starts again; a missed interval fires one catch-up delivery, not one per slot.
Webhook tokens and their optional HMAC secrets are stored in the workflow or schedule. Leave a
token empty and Uriel generates one; to rotate a token, save with a new value or an empty one.
Removing a project is refused while one of its workflows has an active run; otherwise its
workflows and scheduled tasks are deleted with it.

## Scratch threads and lifecycle

Create a thread without a project from **New scratch thread**. It works in its own folder under
Uriel's data directory and can **Turn into project** in place, keeping its thread id, transcript,
and files. **Thread actions** also settles, snoozes, reopens, moves a thread to another project,
and manages auto-settle. Settling closes the thread's terminals and idle provider session; a new
message reopens it. A thread whose worktree directory disappeared shows a banner with **Recreate
worktree** or **Switch to project checkout**. Deleting a thread also deletes its worktree, ignored
files such as `.env` included, but keeps the branch. A worktree with uncommitted changes, or one that
is a project of its own, stays, and the message names its folder. The
sidebar groups threads into Working, Pinned,
Scratch, projects, Snoozed, and Settled; drag a row to reorder it, and use Undo within five
seconds for unpin, settle, snooze, or archive.

## Right panel

The right panel has five tabs. **Diff** switches between the whole thread, the last turn,
uncommitted changes, changes against the base, and a chosen commit; it can hide whitespace and
anchor a comment to a line. Its layout and hide-whitespace toggles start from your Preferences and
follow them when you change them while the panel is open. **Files** browses, edits, and saves files
in the workspace, keeping the file's permissions and refusing a save over a file that changed on
disk, with an inert Markdown/CSV/HTML preview. **Pull request** lists and links GitHub pull
requests, shows checks, comments, commits, and changed files, and merges through `gh`; without `gh`
it explains that pull requests are unavailable.

**Preview** proxies a local development server whose address is `127.0.0.1`, `localhost`, or
`[::1]` with an explicit port, never one of Uriel's own ports, with viewport presets and
annotations. A redirect to another loopback spelling of the same server and port, such as
`127.0.0.1` to `localhost`, is followed; any other redirect is refused. Uriel lists the loopback
servers it finds on Windows over IPv4 and IPv6. In a browser opened on `127.0.0.1`, the preview
loads from a separate loopback port that serves only previews, through a single-use link that
expires after 60 seconds. Any other browser, such as a paired device or a page opened on
`localhost`, loads it through the main server in a stricter sandbox whose pages never get Uriel's
origin, and revoking a device ends its preview on the next request. Comments and annotations become
removable chips on the thread composer and are sent with the next message. While **Can edit
files** is off for a paired device, it can read, talk to agents in Plan or Ask mode, use councils
and turn approvals down. It cannot write files, start anything that runs unattended, open or watch a
terminal or a preview, change settings, or see webhook secrets, and the files it attaches may take
200 MB in all. It can still read your projects, and an agent in Ask mode follows the allow rules
saved in that CLI's own settings. With the setting on, a paired device controls Uriel as the host
does, so pair only devices you trust.

## Councils

A council asks several models the same question and has a chair decide. Open **Councils** in the
rail and pick a format: **Quick poll** (answers, then the chair's decision), **Council** (answers, an
anonymous cross-check, then the decision), **Debate** (a second round in which each voice answers
the others, then the decision), or **Fugu** (a thinker splits the question into lenses, the voices
answer and cross-check, and a verifier sends the work back until it passes or the rounds run out). Choose
two to eight voices, the chair, and for Fugu the verifier, each with the model picker; the sheet
starts with the seats of your last council. The decision
keeps the dissent visible, lists open questions and next steps, and can start a thread. Voices run
read-only, in Plan mode only. The cross-check and the verifier see at most about 4,000 characters
of each answer: a longer one loses its middle and keeps its closing block of position and key
points. The same engines answer as the models `uriel/quick-poll`,
`uriel/council`, `uriel/debate`, and `uriel/fugu` on an OpenAI-compatible endpoint
(`GET /v1/models`, `POST /v1/chat/completions`) on the server's own port, with the session token as a bearer token or a `token` query parameter.
`uriel/group/<id>` runs a saved group as fugu. Any model id the endpoint does not know, such as
`gpt-4o`, runs `uriel/council`; a request that names no model runs `uriel/fugu`.
See [ADR 023](docs/adr/023-council.md).

## Remember this: facts for every agent

When a message of yours says something that will stay true, such as "The dev port is 4173", choose
the pin next to it, or type `/remember The dev port is 4173` in the terminal app. Uriel shows the
exact line and its place in the project's own `CLAUDE.md` or `AGENTS.md`. You can change the words,
and nothing is written before you confirm. The line goes under the heading "Project facts" with the
date, and agents read it when a new session starts, also in a CLI you start without Uriel. When a CLI
reads only the other of the two files, Uriel says so.

**Project facts** in a project's menu lists them. A fact older than 60 days is marked, so you can check
whether it still holds, and **Remove** takes it out of the file the same way. Keys and passwords are
refused, and so is a line that would tell agents to weaken a check. A paired device without write
access sees the list only. See [ADR 044](docs/adr/044-facts-in-the-projects-instruction-file.md).

## Playbook: Uriel learns from its own runs

When a team run finishes and a reviewer had to send a task back, a check failed or you sent the result
back, Uriel takes one read-only turn to look for the cause. It may suggest up to two lessons: one that
would hold in any project and one about this project. A lesson is a single instruction, such as "Read
every caller before you change what a function returns", and it goes into the builders' or the
planner's prompt. The model itself never changes.

Open **Playbook** in the rail, or type `/playbook` in the terminal app:

- **Try it** puts a lesson on trial. Half of the matching tasks get it, the other half do not, and
  Uriel compares how often each half passes review the first time. After 6 to 30 tasks on each side it
  keeps the lesson or retires it, and says why in the run's feed.
- **Use it now** skips the trial. A lesson you write yourself is used at once.
- **Discard** and **Retire** keep it away from every agent. Uriel remembers it so it is not suggested
  again.

**How Uriel learns** has three settings. **Suggest** (the default) waits for you before any agent sees a
lesson. **Automatic** starts trials alone for lessons about one project, but one that names a command,
a package, an env or config file or which tests to run still waits for you. **Off** learns nothing and
changes no prompt. A lesson can never change a reviewer, a judge, a check command, a pass score or an
approval, and one that would weaken a test or a check is refused.

When a project has a check command, Uriel also runs it on each task before the review, so reviewers see
the real result and not the builder's word for it. Turn that off for one run under **More options →
Check each task before its review**. See [ADR 036](docs/adr/036-playbook-learned-from-team-runs.md).

## Does a team beat one agent?

`scripts/compare-team.mjs` finds out on tasks of your own: a team and its lead model alone get the same
work, and a check that neither sees decides. A real run uses your quota and asks first.
See [the guide](docs/guides/compare-team-with-one-agent.md).

## Timers and the orb

**Timers** sends a message later: to a Uriel thread or team run, a Uriel terminal, an Orca terminal,
or another Windows console you pick. A timer fires at a time, after a delay, or when a
subscription limit resets. **Needs a look** lists timers where a target failed, with **Retry**, and
**History** keeps the rest. In a thread, **Send later** next to the composer schedules the draft
with its review comments; attached files stay in the message box.
The `/widget` page is the orb: a small view of the next timer and of what needs you. See
[ADR 025](docs/adr/025-timers-and-orb.md).

## Providers and backends

**Settings → Providers and backends** lists each tool's sign-in state and its saved custom
backends (an endpoint and a token). A token is stored encrypted for your Windows user, is never
logged or sent to a paired device, and is shown again only on this computer. **Use everywhere**
writes a backend into that tool's own settings file, after one backup. Backends saved in
Switchboard can be imported. A paired device can list and test backends but not change them. See
[ADR 024](docs/adr/024-backends.md).

OpenCode shows **Ready** when it has a connected vendor, lists its models by vendor, and has a
**Connect another** button that opens `opencode auth login`. On OpenCode 2.4.6 up to, not including,
3.0.0 its Plan mode is read-only: Uriel starts it with rules that allow only reading and the team
bridge, so OpenCode can take a team's read-only review seat. See
[ADR 026](docs/adr/026-opencode-connected-and-read-only.md).

Teams and councils are set up when each one starts, so Settings has no Groups, Routing or Team
defaults section. Groups and team defaults saved by earlier versions stay stored. Every model
picker lists turned-off tools with **Turn on**, so an OpenCode model can be chosen anywhere. See
[ADR 033](docs/adr/033-team-and-council-chosen-per-run-and-phone.md), which replaces the settings
part of [ADR 022](docs/adr/022-groups.md).

## Models, folders, and the Layers page

The model picker (the model button in the composer, on Today and in New thread) has a search box,
stars and recents. Press `Ctrl+D` on a row to star it. Starred models come first, then the ones you
used lately, ranked by how often and how recently. A tool with a long catalogue is listed by
vendor, and models from vendors you have not connected sit behind one row. See
[ADR 029](docs/adr/029-model-picker-and-warm-start.md).

**Add project** takes a folder name or a path. Type a word to search this PC, type a path to
complete it, or use the folder button to browse. Only the host session can browse folders. See
[ADR 027](docs/adr/027-folder-search-for-add-project.md).

Add only projects you trust. A Claude Code thread runs the MCP servers in the project's `.mcp.json`
without asking you first, all but those you have rejected in Claude Code. Read that file before the
first thread in a project that someone else wrote.

**Layers** (the rail icon) shows GrokBot: the Chief of Staff, the specialists, the runtime and the
connectors, who each team task was handed to, and whether a specialist stayed inside its write
boundary. The Chief can suggest a team from the tools you have connected. Turn GrokBot off at the
top of the page or in **Settings → Data and maintenance**. See
[ADR 028](docs/adr/028-grokbot-layers-do-real-work.md).

## Terminal app

`apps/tui` is a terminal client for a running server, or one it starts itself. Run `uriel` from any
folder and it opens the workbench there: the folder becomes a project (registered once, or reused
when it sits inside one), the transcript streams tool cards, a side panel shows context use and what
else is running, and the composer takes `/` commands, approvals and questions in place (`y`/`a`/`n`
or the arrow keys and Enter, or a choice number). It starts the built server on an ephemeral port
when none answers and stops it on exit, so no browser is needed. That server is always the one beside
the terminal client, never one found in the folder you are in; `APP_SERVER_ENTRY` names another.

Only one Uriel can use a data folder at a time, so that two of them never treat each other's running
work as left over from a crash. While the desktop app is open (also when only its tray icon is), or
`uriel` runs in another terminal, a second one says so and ends. To use `uriel` beside the open app,
switch on **Settings → Data and maintenance → Let a terminal on this computer join**. The terminal
then works in the app's own server, shows the same threads, and leaves the app running when it quits.
The setting is off by default, because the key for it lies in a file in your data folder while Uriel
runs: any program that runs as you, agents included, could then read the key and act as you in Uriel.
Switching it off ends the key at once and disconnects the terminals that joined. A terminal that joined
cannot pair a phone or change what a paired one may do, because that access would outlast the key.

The steps between two messages fold into one line, such as `+ 1 command, 5 edits, 3 reads`. Click it to
see them and click again to fold them away; a step that is still running stays in view. Inside, long
output, tool results and diffs start short and open in full on a click. From the keyboard, press Tab,
then `z` for the last steps in view, or `Z` for all steps, then all of them in full, then closed. The app
receives the mouse for this, so hold Shift while dragging to select text; `APP_TUI_MOUSE=0` gives the
mouse back to the terminal.

It looks its best in a truecolor terminal such as Windows Terminal. `APP_TUI_MOTION=0` stops every
animation, `APP_TUI_ASCII=1` draws with plain ASCII, and `NO_COLOR=1` turns colour off.

```powershell
uriel                 # start a new thread in the current folder
uriel --continue      # reopen the most recent thread in the current folder (also -c)
uriel --resume        # pick a thread in this folder (also -r)
uriel --resume <id>   # open a thread by id or unique prefix
```

Install the command into the npm global bin (on PATH) with `pnpm run build` then
`pnpm run install:cli`; from a checkout you can also run `node apps/tui/dist/index.js`. `uriel
dashboard` opens the six-tab supervision view instead.

Set `APP_URIEL_URL` (or `APP_SERVER_URL`) and `APP_SESSION_TOKEN` to attach to a server you started,
or pass `--url`/`--token`; `--no-start` forbids spawning one. `uriel status`,
`uriel council "<question>"`, `uriel fugu "<question>"`, and
`uriel attach <opencode|claude|codex|qwen|hermes>` behave as before. `uriel --help` lists the
options, and `?` inside the workbench lists every key. See
[ADR 035](docs/adr/035-terminal-workbench.md).

## Usage and maintenance

**Usage** adds up what your coding tools spent, not only what ran inside Uriel. It reads Claude
Code's and Codex's own session records, OpenCode's database (opened read-only), and Uriel's own
records for tools that keep none, such as Antigravity. Pick **Today**, **7 days**, **30 days**,
**90 days**, or **All** (Ctrl+Shift+1 to 4). The page shows the token total, its value at API
prices, and the part of it that ran through Uriel, which is a share of the total and is never
added on top. Each tool has its own row, each day its own bar, and each model its own price,
which you can override. Claude prices are Anthropic's list prices as of 2026-12-11, per model
version, and a version the table does not know is shown as unpriced until you set a price for
it. **Rescan** reads the records again. Set `APP_HOME_DIR` to read the records
under another home folder. The rail shows each subscription's limits; **Settings → Providers**
refreshes them. How the totals are counted is in [ADR 019](docs/adr/019-usage-across-tools.md).

**Settings → Keybindings** rebinds or unbinds every command, including **Stop the running turn**,
which has no default key. A shortcut applies only where its condition holds, so it does not capture
the key elsewhere, and most shortcuts do not fire behind an open dialog. Hints and the command palette
show the key you set. **Settings → Maintenance** shows server diagnostics, a dry-run reclaim, and
the active threads and terminals. Deleting a chat deletes the files that only it used; a reclaim
also deletes uploads older than a day that nothing uses, and the checkpoints of chat turns older
than thirty days, after which those turns can no longer be reverted or show their changes. It shows
the counts and asks first; no timer deletes checkpoints. **Settings →
About** lists the bundled open-source licenses. The
**Preferences** page holds the transcript display, announcements, diff, sidebar, auto-settle, and
usage-retention controls. A preference change applies at once and is rolled back, with an error
message, if the server rejects it. A save sends only the keys you changed, and the server applies
only those.

## Pair a device

Open **Settings → Phone** on the host and choose **Connect a phone**. Uriel turns on phone access
and shows a QR code; scan it with the phone's camera, or open the link shown and enter the code.
Keep the phone on the same Wi-Fi. The first time, Windows asks whether Uriel may use the network:
tick public networks as well as private ones, then Allow. **Advanced** holds the host, the port and
a switch to turn phone access off.

The link over Wi-Fi is not encrypted. On a shared or public Wi-Fi, others can read it and take over
the phone's access, which with **Can edit** is enough to run commands on this computer. There, and
away from home, use Tailscale on both devices: it encrypts the link. When this computer has a
Tailscale address, Uriel shows it first and keeps the others one tap away.

Choose **Can edit** (the default) or **View only** before the phone pairs. With **View only** it can
read everything and message agents in Ask or Plan mode, but it cannot approve, edit files or open a
terminal. The code is single-use, expires after ten minutes, and stops working when a new one is
made. A phone that has already paired keeps its access; the **Can edit files** switch of each paired
device changes it later. Only the host session can create pairing codes, change a device's
permissions or choose whether a terminal may join. A paired device can revoke only itself; the host can revoke any device.
Revoke a device in the same settings section to end its access. A device that can edit controls
Uriel as the host does apart from those limits, so pair only devices you trust.
For PWA installation from another device, use an HTTPS origin supported by that browser and set
`APP_PUBLIC_URL` to the address if Uriel cannot infer it.

## Verify a change

```powershell
pnpm run build
pnpm run lint
pnpm run test
pnpm --filter @chorus/web exec playwright install chromium
pnpm --filter @chorus/web run test:e2e
pnpm --filter @chorus/shell run test:smoke
```

Build first so the server and browser use the compiled shared schemas. The Playwright suite boots
the HTTP and WebSocket server with temporary data and Git repositories. It uses scripted Replay
responses. The shell smoke starts the built Tauri app, drives its window and checks that quitting
stops its server; it needs `cargo build --release` in `apps/shell/src-tauri` first.
The test command runs workspace suites one at a time and limits each suite to four workers so
their Git and provider fixtures can run together on Windows.
The implementation plan holds the verification results and remaining acceptance checks.
[Implementation plan](docs/superpowers/plans/2026-12-06-chorus.md)

Use `pnpm --filter @chorus/server run smoke:provider codex` to check an installed CLI and its
quota through the built server. Add a discovered model ID to send one short turn. The smoke uses
temporary Uriel data and the CLI's existing sign-in. For OpenCode, add `--without-quota-report`
after an explicitly chosen model ID. The test workspace denies tool permissions for that turn.

## Build a Windows release

```powershell
pnpm run package:shell
pnpm run smoke:installer
```

`package:shell` builds the workspace, stages the Node 24 that runs it, the bundled server, the web UI
and node-pty into `apps/shell/src-tauri/resources/`, builds a per-user NSIS installer in
`apps/shell/src-tauri/target/release/bundle/nsis/`, and copies it to
`release/Uriel-win-x64-setup.exe`, the name the one-line installer downloads. It needs a Rust
toolchain. `smoke:installer` installs it silently into a temp folder with no Node on PATH, checks the
server and window, then uninstalls it. Publish a release with the installer and the one-line
script, for example `gh release create v0.2.2 release/Uriel-win-x64-setup.exe scripts/install.ps1`.

## License

[MIT](LICENSE)
