# Chorus

Chorus is a local workspace for Claude Code, Codex, Antigravity, and ACP agents such as OpenCode.
Use one agent in a thread or run a team with a conductor, Git worktrees, reviews, and approval
gates. Chorus starts the installed CLIs and uses their existing sign-in sessions.

## Run on Windows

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
or an approval that waits for you. Triggers can be manual, an interval, a daily local time, or a
local webhook (`POST /api/hooks/<token>`, optionally signed with an HMAC header). Disabled
workflows keep their history but do not start on a schedule.

The **Needs you** tab holds approvals and questions from workflows; answer one to let the run
continue. **Scheduled tasks** send a prompt to a new thread, an existing thread, or a fresh
session, and keep a delivery log. A workflow or schedule that was in flight when Chorus stopped
recovers when it starts again; a missed interval fires one catch-up delivery, not one per slot.
Webhook tokens and their optional HMAC secrets are stored in the workflow or schedule, so rotating
one means saving it again.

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
anchor a comment to a line. **Files** browses, edits, and saves files in the workspace, with an
inert Markdown/CSV/HTML preview. **Pull request** lists and links GitHub pull requests, shows
checks, comments, commits, and changed files, and merges through `gh`; without `gh` it explains that
pull requests are unavailable. **Preview** proxies a local development server on `127.0.0.1` only,
with viewport presets and annotations. Comments and annotations become removable chips on the
thread composer and are sent with the next message. A paired device can edit files only while
**Can edit files** is enabled for it.

## Usage and maintenance

**Usage** shows token and cost history for the last day, week, month, or quarter, with a daily
chart and per-model costs that you can override. Its **Limits** tab shows every provider quota
window. **Settings → Keybindings** rebinds or unbinds every command; **Settings → Maintenance**
shows server diagnostics, a dry-run reclaim, and the active threads and terminals; **Settings →
About** lists the bundled open-source licenses. The **Preferences** page holds the transcript
display, announcements, diff, sidebar, auto-settle, and usage-retention controls.

## Pair a device

Open **Settings → Remote access** on the host. Enable a listener on a LAN or Tailscale address,
create a pairing code, and open a listed pairing URL on the device. The code is single-use and
expires after ten minutes. Revoke a device in the same settings section to end its access.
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
