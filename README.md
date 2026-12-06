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
   start a separate conversation in the same checkout. Open the right panel for diffs, files,
   and the terminal.
3. For a team run, use a Git project with at least one commit. Set the conductor, worker routing,
   and reviewers under Settings. Review the proposed plan, approve it, then choose whether to
   merge, open a pull request, or keep the integration branch at the final gate.

The routing table supports role-specific preferences for implementation, research, testing,
and documentation. A review that the run requires must come from a different provider with
read-only Plan mode. The task shows a blocker when Chorus cannot staff that review.

Projects can configure a check command for team integration. Pull requests require GitHub CLI
sign-in and a Git remote. Approvals that arise during a team task are available in the worker's
thread.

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
