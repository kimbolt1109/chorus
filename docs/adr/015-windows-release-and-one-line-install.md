# 015. The Windows release is a portable Electron folder with a one-line per-user installer

Date 2026-12-08

Status superseded by ADR 018 on 2026-12-09: releases carry the Tauri app's NSIS installer, and the
Electron folder, `package:win` and `Chorus-win-x64.zip` were removed. Releases up to 0.2.1 still
carry the zip.

## Context

Chorus ran only from a source checkout, which needs Node.js 24, pnpm and a build. People should be
able to download it and start it in one step, and the owner wants a Chorus shortcut on the
Desktop. The desktop launcher already supports a packaged mode: when `app.isPackaged` is true it
starts the server with its own executable and `ELECTRON_RUN_AS_NODE=1` instead of a system `node`
(ADR 010).

## Decision

- `pnpm run package:win` runs `scripts/package-windows.mjs`. That script assembles
  `release/Chorus` from the installed Electron runtime instead of using an installer framework.
  The folder holds:
  - `electron.exe` renamed to `Chorus.exe`, with the Chorus icon and version resources set by
    `rcedit`.
  - The desktop shell and server, bundled by esbuild with every dependency except `electron` and
    `node-pty`.
  - The web build.
  - node-pty's `win32-x64` prebuilds, which are N-API binaries, so Electron needs no rebuild.

  The folder is zipped as `Chorus-win-x64.zip`. There is no asar archive.

- The bundles target `node22.16`, the Node.js inside Electron 35, so users need no Node.js
  install. The packaging script spawns a real pseudo-terminal through the packaged runtime before
  zipping.
- The server drops `ELECTRON_RUN_AS_NODE` from the environment that terminals, Git and agents
  inherit. Otherwise an Electron app started from a Chorus terminal would run as plain Node.
- `scripts/install.ps1` is the one-line installer (`irm …/scripts/install.ps1 | iex`). Amended
  2026-12-09: from 0.2.1 it installs the Tauri app's NSIS installer instead of this zip, and removes
  the Electron install it made before; see ADR 018. The rest of this record describes 0.1.x.
  - It installs per user into `%LOCALAPPDATA%\Programs\Chorus` and needs no administrator rights.
  - It creates Desktop and Start menu shortcuts with AppUserModelID `dev.chorus.desktop`.
    Windows shows the app's notifications only through a Start menu shortcut with that ID.
  - It refuses to replace a running copy.
  - It never touches the data folder `%APPDATA%\chorus`.
  - Running it again updates Chorus; `-Uninstall` removes the app and its shortcuts.
- The executable is not code-signed yet. Signing costs money, so it waits on the owner (see
  HUMAN_WORK_LIST.md).

## Alternatives considered

- **electron-builder with an NSIS installer:** a large dependency that has to work around the pnpm
  workspace's symlinked `node_modules`. It would add an installer UI but would still be unsigned.
- **Squirrel.Windows auto-update:** out of scope for the first release. Running the install
  command again updates Chorus.

## Consequences

- Only Windows x64 builds exist. There are no macOS or Linux packages yet.
- The packaged server runs on Node 22.16, not the Node 24 used in development. The server suite
  was run under the packaged runtime. Every file passed except 17, which fail only because their
  fake CLIs launch `process.execPath`, which is `Chorus.exe` in that run. No production code
  launches `process.execPath`.
- There is no automatic update.

## Verification

`pnpm run package:win` builds the folder and zip, including the node-pty probe.
`pnpm run smoke:packaged` runs the Electron smoke against `release/Chorus/Chorus.exe`. It also
passes with Node.js removed from `PATH`, which shows the server uses the embedded runtime. The
installer was run from the zip and through a script block with `-Uninstall`. Both shortcuts
carried the right target, icon and AppUserModelID. Uninstalling kept `%APPDATA%\chorus`.
