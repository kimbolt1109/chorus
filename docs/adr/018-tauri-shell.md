# ADR 018: Tauri 2 shell beside the Node server replaces Electron

Date: 2026-12-09
Status: accepted (replaces ADR 010; amends ADR 003 and ADR 015)

## Context

Uriel's desktop app is an Electron shell that starts the Node server as a child process. ADR 010
describes that launcher: the child reports its port and receives shutdown over Node IPC. The v2
design moves the shell to Tauri 2, a Rust process that shows the page in the system WebView2. The
expected gains in installed size, idle memory and start time are estimates until the measured
spike in spec section 12.5 is done.

Node IPC does not exist between a Rust process and Node, so the lifecycle messages of ADR 010 move
to the server's standard streams. The v2 design specification is `docs/superpowers/specs/2026-12-08-chorus-v2-design.md`,
decisions D1, D2 and D11 in its section 16.

## Decision

- The desktop shell is Tauri 2, in a new package `apps/shell`. The v2 design (sections 12.1 and
  12.4) planned to convert `apps/desktop` in place; this record replaces that plan so Electron keeps
  working until the new shell passes the parity list.
- The Node server keeps running as its own process beside the shell. The shell starts it, watches
  it, and opens one window on the server's local address after `/api/health` answers.
- When `APP_SHELL_STDIO=1`, the shell and the server exchange one JSON object per line:
  - Server to shell, on stdout: `chorus.ready` with the port once the server listens;
    `chorus.notify` with `id`, `title`, `body` and `route` when the owner should be told something;
    `chorus.busy` with the number of working agents whenever that number changes.
  - Shell to server, on stdin: `chorus.shutdown` to request orderly teardown, and `chorus.window`
    with `focused` whenever the window gains or loses focus.
  - When stdin closes, the shell has exited, and the server shuts down the same way.
- The rules that decide when to notify live in the server as a domain service: no notification
  while the window is focused, and none when the owner has turned notifications off. The shell only
  displays what it is told.
- The server and everything it starts sit in a Windows job object that closes with the shell.
- Updates use Tauri's updater with a signing key made for this project and kept on the owner's PC,
  outside the repository.
- Electron code and dependencies are deleted only after the parity list in spec section 12.3
  passes and the owner agrees.

## Consequences

Built today:

- The server side of the protocol: `apps/server/src/infrastructure/process/shellStdio.ts`, enabled
  by `APP_SHELL_STDIO` (read in `apps/server/src/config.ts`), with its tests.
- The server's notification rules and working-agent count
  (`apps/server/src/domain/notifications/`), sent as `chorus.notify` and `chorus.busy` when the
  shell is attached. They keep the Electron watcher's three cases (a thread waiting for the owner,
  a team plan ready, a team run ready for review) and add the one spec section 12.3 lists that
  Electron never had: a solo thread whose turn finished or failed.
  Since 2026-12-26 they also read the automation stream: a workflow step that waits for the owner,
  a failed workflow run and a scheduled prompt that could not be sent each notify once. A run that
  an agent step paused does not, because that step's thread already did.
- The `apps/shell` package: single instance, window memory, close to tray, the server-stopped box,
  no console window, the stdio link, and the notification display. Its spike measurements are in
  `docs/research/tauri-spike.md`.
- The NSIS installer, which carries its own Node.
  `pnpm run package:shell` runs `scripts/package-shell.mjs`, which copies the `node.exe` that runs it (Node 24
  only), the server bundled by esbuild, the web UI and node-pty's JS and native files into
  `apps/shell/src-tauri/resources/`, and `tauri build` maps that folder whole onto the install
  folder. Before that the script starts the staged server once, with an empty home and nothing of the
  environment of the person who builds it. The shell runs `node/node.exe server/index.js` from there and falls back to `node` on PATH
  when it runs from a checkout. `apps/shell/tests/smoke/installer.mjs` installs it silently with no
  Node on PATH and checks it end to end (parity item 10; measured numbers are in
  `docs/research/tauri-spike.md`).

Checked by hand on 2026-12-09 with the installed 0.2.0 build (Windows 11, build 26300):

- Notification click (parity 7): the toast names "Uriel" as its sender; a mouse click on it while it
  is on screen restores a minimised window, brings it to the front and opens the route the server
  named. A click on the same notification after it has moved to the notification centre only
  dismisses it: the plugin hears clicks through the live toast object, and no toast activator is
  registered. The Electron build registered none either, so this is parity, not a regression.
- Tray (parity 3): the menu reads Open Uriel, New thread, Settings, Quit Uriel; the window's X hides
  it to the tray; each item does what it says; Quit Uriel ends `Uriel.exe` and its `node.exe`.
- Quit prompt (parity 4): with `APP_QUIT_MODE=confirm` the prompt asks "Quit Uriel and stop the
  local server?"; Cancel keeps both processes and the server answering; Quit Uriel ends both.
- External link (parity 6): a link on the About page opens in the default browser and the window
  stays on its page.

The one-line installer (`scripts/install.ps1`) installs this shell from 0.2.1 on, and removes the
Electron install it made for 0.1.x (the data folder stays).

The Electron app (`apps/desktop`), `package:win`, `smoke:packaged` and the zip were removed on
2026-12-09 at the owner's request (D2). Releases up to 0.2.1 keep their zips. The server still drops
`ELECTRON_RUN_AS_NODE` from children's environments, because other Electron hosts such as VS Code
set it.

Still open:

- The updater and its signing key, which stays outside the repository.
- Opening the app from a notification in the notification centre needs a registered toast
  activator (a COM server, or protocol activation through a `uriel:` link).
