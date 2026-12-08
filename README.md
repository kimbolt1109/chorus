# Chorus

Chorus is a local workspace for Claude Code, Codex, Antigravity, and ACP agents such as OpenCode.
Use one agent in a thread or run a team with a conductor, Git worktrees, reviews, and approval
gates. Chorus starts the installed CLIs and uses their existing sign-in sessions.

## Install on Windows

Paste this into PowerShell:

```powershell
irm https://raw.githubusercontent.com/kimbolt1109/chorus/main/scripts/install.ps1 | iex
```

It downloads the latest release (about 120 MB) and installs Chorus for your user, so it needs no
administrator rights. The app goes in `%LOCALAPPDATA%\Programs\Chorus`, with a **Chorus** shortcut
on the Desktop and in the Start menu, and Chorus starts when the install finishes. Chorus
brings its own runtime, so you don't need Node.js. Run the same command to update. Your threads
and settings stay in `%APPDATA%\chorus`.

You can also download `Chorus-win-x64.zip` from
[Releases](https://github.com/kimbolt1109/chorus/releases/latest), unzip it anywhere, and run
`Chorus.exe`. The app is not code-signed yet. If Windows SmartScreen warns about a browser
download, choose **More info**, then **Run anyway**.

Chorus drives the agent CLIs you already use. Install Claude Code, Codex, Antigravity (`agy`),
or OpenCode and sign in through that CLI first. Replay (dev) is built in and needs no account.

To uninstall, quit Chorus from its tray icon, then run:

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/kimbolt1109/chorus/main/scripts/install.ps1))) -Uninstall
```

## Run from source

Use Node.js 24 or newer, pnpm, and Git. Install a provider's CLI and sign in through that CLI
before using it in Chorus. If the provider is missing in Settings, check its installation or set
its native executable path. Replay (dev) is built in and needs no account.

```powershell
pnpm run setup
pnpm run build
pnpm --filter @chorus/desktop dev
```

The desktop launcher starts a server on a loopback port and opens the workspace. Closing the
window leaves Chorus running in the notification area. Use **Quit Chorus** from the tray to stop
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
3. For a team run, use a Git project with at least one commit. Set the conductor, worker routing,
   and reviewers under Settings. Review the proposed plan, approve it, then choose whether to
   merge, open a pull request, or keep the integration branch at the final gate.
4. A task that needs several steps can use the `pipeline` topology: two to six ordered stages run
   in one shared worktree, commit after each stage, and pass their outputs forward before the
   usual cross-provider review.

The routing table supports role-specific preferences for implementation, research, testing,
and documentation. A review that the run requires must come from a different provider with
read-only Plan mode. The task shows a blocker when Chorus cannot staff that review.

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
session, and keep a delivery log. A workflow or schedule that was in flight when Chorus stopped
recovers when it starts again; a missed interval fires one catch-up delivery, not one per slot.
Webhook tokens and their optional HMAC secrets are stored in the workflow or schedule. Leave a
token empty and Chorus generates one; to rotate a token, save with a new value or an empty one.
Removing a project is refused while one of its workflows has an active run; otherwise its
workflows and scheduled tasks are deleted with it.

## Scratch threads and lifecycle

Create a thread without a project from **New scratch thread**. It works in its own folder under
Chorus's data directory and can **Turn into project** in place, keeping its thread id, transcript,
and files. **Thread actions** also settles, snoozes, reopens, moves a thread to another project,
and manages auto-settle. Settling closes the thread's terminals and idle provider session; a new
message reopens it. A thread whose worktree directory disappeared shows a banner with **Recreate
worktree** or **Switch to project checkout**. The sidebar groups threads into Working, Pinned,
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
`[::1]` with an explicit port, never one of Chorus's own ports, with viewport presets and
annotations. A redirect to another loopback spelling of the same server and port, such as
`127.0.0.1` to `localhost`, is followed; any other redirect is refused. Chorus lists the loopback
servers it finds on Windows over IPv4 and IPv6. In a browser opened on `127.0.0.1`, the preview
loads from a separate loopback port that serves only previews, through a single-use link that
expires after 60 seconds. Any other browser, such as a paired device or a page opened on
`localhost`, loads it through the main server in a stricter sandbox whose pages never get Chorus's
origin, and revoking a device ends its preview on the next request. Comments and annotations become
removable chips on the thread composer and are sent with the next message. A paired device can edit
files only while **Can edit files** is enabled for it. That setting covers file writes only: a
paired device otherwise controls Chorus as the host does, so pair only devices you trust.

## Usage and maintenance

**Usage** shows token and cost history for the last day, week, month, or quarter, with a daily
chart and per-model costs that you can override. Input tokens include cached reads for every
provider, so the cache hit rate stays between 0 and 100 percent and only the uncached part of the
input is billed at the full input price. Its **Limits** tab shows every provider quota window.

**Settings → Keybindings** rebinds or unbinds every command, including **Stop the running turn**,
which has no default key. A shortcut applies only where its condition holds, so it does not capture
the key elsewhere, and most shortcuts do not fire behind an open dialog. Hints and the command palette
show the key you set. **Settings → Maintenance** shows server diagnostics, a dry-run reclaim, and
the active threads and terminals; **Settings → About** lists the bundled open-source licenses. The
**Preferences** page holds the transcript display, announcements, diff, sidebar, auto-settle, and
usage-retention controls. A preference change applies at once and is rolled back, with an error
message, if the server rejects it. A save sends only the keys you changed, and the server applies
only those.

## Pair a device

Open **Settings → Remote access** on the host. Enable a listener on a LAN or Tailscale address,
create a pairing code, and open a listed pairing URL on the device. The code is single-use and
expires after ten minutes. Only the host session can create pairing codes or change a device's
permissions. A paired device can revoke only itself; the host can revoke any device. Revoke a device
in the same settings section to end its access. A paired device controls Chorus as the host does,
apart from those limits and the file-write permission, so pair only devices you trust.
For PWA installation from another device, use an HTTPS origin supported by that browser and set
`APP_PUBLIC_URL` to the address if Chorus cannot infer it.

## Verify a change

```powershell
pnpm run build
pnpm run lint
pnpm run test
pnpm --filter @chorus/web exec playwright install chromium
pnpm --filter @chorus/web run test:e2e
pnpm --filter @chorus/desktop run test:smoke
```

Build first so the server and browser use the compiled shared schemas. The Playwright suite boots
the HTTP and WebSocket server with temporary data and Git repositories. It uses scripted Replay
responses. The Electron smoke opens the native app and checks that quitting stops its server.
The test command runs workspace suites one at a time and limits each suite to four workers so
their Git and provider fixtures can run together on Windows.
The implementation plan holds the verification results and remaining acceptance checks.
[Implementation plan](docs/superpowers/plans/2026-12-06-chorus.md)

Use `pnpm --filter @chorus/server run smoke:provider codex` to check an installed CLI and its
quota through the built server. Add a discovered model ID to send one short turn. The smoke uses
temporary Chorus data and the CLI's existing sign-in. For OpenCode, add `--without-quota-report`
after an explicitly chosen model ID. The test workspace denies tool permissions for that turn.

## Build a Windows release

```powershell
pnpm run package:win
pnpm run smoke:packaged
```

`package:win` builds the workspace, then assembles `release/Chorus`: the Electron runtime
renamed to `Chorus.exe` with the Chorus icon, the bundled desktop shell and server, the web UI,
and node-pty's Windows binaries. It checks that a real pseudo-terminal opens under that runtime,
then zips the folder as `release/Chorus-win-x64.zip`. `smoke:packaged` runs the Electron smoke
against the packaged `Chorus.exe`. Publish a release with the zip and `scripts/install.ps1` as
assets, for example `gh release create v0.1.0 release/Chorus-win-x64.zip scripts/install.ps1`.

## License

[MIT](LICENSE)
