# Tauri 2 shell spike (wave 4, task 17)

Run on 2026-12-09 on the owner's PC: Windows 11 Pro 10.0.26300, Rust 1.95.0, Tauri 2.13.0, WebView2
runtime 158.0.4370.61, Node 24.17.0. The package is `apps/shell` (`@chorus/shell`); Electron
(`apps/desktop`) is untouched and still works.

Everything below was observed in this run. What was not observed is marked "unverified". The PC was
busy with other builds the whole time (CPU load was 35 to 100 percent when each run began), so start
times are noisy and only memory is steady.

## What was built

- `apps/shell/src-tauri/` holds the Rust crate `uriel-shell` (lib `uriel_shell_lib`, binary
  `Uriel.exe`): `server.rs` (starts and watches `node`, the stdio link, health check, shutdown),
  `job.rs` (the Windows job object), `tray.rs`, `notify.rs`, `window.rs`, plus `config.rs` (the only
  reader of the environment), `protocol.rs` (the stdout and stdin messages), `navigation.rs` (where
  the window may go), `state.rs` and `app.rs` (wiring, quit, errors).
- 57 unit tests and 11 integration tests (`tests/server_link.rs`, run against a stand-in server that
  speaks the same stdio protocol) pass. `tests/smoke/shell.mjs` drives the built shell against the
  real built server: 21 checks, 21 passed (before the installer work below).
- The self-contained installer (added 2026-12-09): `scripts/package-shell.mjs` stages `node.exe`,
  the server bundle, the web UI and node-pty into `apps/shell/src-tauri/resources/`, `layout.rs`
  tells the shell where they are, and `tests/smoke/installer.mjs` installs, runs and removes the
  result (see "The self-contained installer" below).
- Spec 12.5 step 1 (pin the plugins): the table below, with `Cargo.lock` and `pnpm-lock.yaml`
  committed. Tauri 3 is still an alpha (`3.0.0-alpha.x`) and is not used.

| Crate or package                | Pinned  | Why                                                                                                             |
| ------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------- |
| `tauri`                         | =2.13.0 | features `tray-icon` (the tray is built in) and `image-png`                                                      |
| `tauri-build`                   | =2.8.0  |                                                                                                                  |
| `tauri-plugin-single-instance`  | =2.5.5  | parity 1                                                                                                         |
| `tauri-plugin-window-state`     | =2.5.1  | parity 2 (size, position, maximised; not "visible", which the shell decides after the health check)              |
| `tauri-plugin-notification`     | =2.8.1  | parity 7                                                                                                         |
| `tauri-plugin-opener`           | =2.7.3  | parity 6; only its `open_url` function is used; the plugin is not registered, because its default script (open clicked links) would run inside the page |
| `tauri-plugin-dialog`           | =2.9.0  | added: parity 4 and 5 need native message boxes                                                                  |
| `windows-sys`                   | 0.60    | the job object                                                                                                   |
| `@tauri-apps/cli` (pnpm)        | 2.13.0  | `tauri build` and `tauri dev`                                                                                    |

The updater is not added (out of scope).

## Numbers

Electron figures come from the v0.1.2 release folder (`release/Chorus`, `Chorus-win-x64.zip`, the
same 291.6 MiB folder that is installed under `%LOCALAPPDATA%\Programs\Chorus`). Both shells were
measured by `tests/smoke/measure.ps1`: a temporary `APP_DATA_DIR`, a fresh profile, 20 seconds of
idle after the window showed, three runs each, interleaved. Server and agent processes are listed
apart, because they are the same Chorus server in both.

| Measure                                    | Electron v0.1.2                              | Tauri shell                                                                     |
| ------------------------------------------ | -------------------------------------------- | ------------------------------------------------------------------------------- |
| Installer, as released                     | 123,179,960 B (117.5 MiB) zip                | 26,223,243 B (25.01 MiB) NSIS setup, self-contained: node.exe, the bundled server, the web UI and node-pty are in it (measured 2026-12-09 from `pnpm run package:shell`; the first spike build without them was 1,429,727 B) |
| Installed size                             | 291.6 MiB (139 files)                        | 104,221,323 B (99.4 MiB) in 81 files (79 staged files + Uriel.exe + uninstall.exe), measured by the installer smoke test after a silent install |
| Idle memory, the shell process alone       | 112.4 to 113.2 MB working set, 81.6 to 83.5 MB private | 26.3 to 26.4 MB working set, 4.5 to 4.6 MB private                      |
| Idle memory, the whole window side         | 370 to 373 MB working set, 270 to 274 MB private (4 processes) | 388 to 392 MB working set, 274 to 279 MB private (7 processes: shell, WebView2 browser, gpu, renderer, 2 utility, crashpad) |
| Idle memory, the server (same code)        | 72 to 76 MB (Electron's Node 22)             | 77 to 80 MB (Node 24)                                                            |
| Cold start to window shown (same server bundle) | 1.8, 2.3, 4.2 s (load 35, 74, 100 percent) | 4.2, 4.3, 4.6 s (load 88 to 99 percent)                                        |
| Cold start, Tauri on the repo's unbundled server (Electron: its own bundle) | 2.5, 3.1, 3.8 s | 5.5, 6.5, 14.5 s; three fresh-profile runs under full load took 11.0, 14.7, 22.2 s |

What the numbers say:

- The saving is the Rust host, not the browser. The shell process is about a quarter the size, but
  WebView2's browser, gpu, renderer and utility processes cost what Electron's Chromium costs, so the
  whole window side is not smaller (about 5 percent larger by working set, 1 to 2 percent by private
  memory, in these runs).
- The installer now carries everything and is 25.01 MiB, about a fifth (21 percent) of the
  117.5 MiB zip; installed it is 99.4 MiB, about a third (34 percent) of Electron's 291.6 MiB. The
  spec's estimate of "about 30 MB compressed" for Node was in line: node.exe is 92.3 MB and the whole
  95.5 MB staged payload compresses to about 24.8 MB inside the setup. Both figures are measured, not
  projected.
- Start is not faster. With the same server bundle the Tauri shell showed its window about 2 to 3
  seconds after Electron at similar load, and on the repo's unbundled server it was slower still.
  Two causes are suspected and not isolated: WebView2 creates its environment and profile on first
  use, and the shell waits for the page's load event where Electron shows at `ready-to-show`.
  `tests/smoke/measure.ps1` repeats the measurement.

## Does a click on a Windows notification reach the app?

Unproven by a person. What was checked:

- `tauri-plugin-notification` 2.8.1 reports a click on Windows: `Notification::on_action` handlers
  receive an `ActionPerformed` with action id `tap`, carrying the notification's `extra` data (the
  shell puts the route there). On Windows the plugin shows the toast through `notify-rust` and waits
  on a thread of its own for the response. Its own documentation adds: "Windows: a click is only
  reported while the toast is on screen, not once it moved to the Action Center."
- The shell registers the handler before the first notification (the plugin reports nothing for
  toasts shown earlier) and, on a click, brings the window forward and navigates it to the route
  with the session token in the fragment. The route extraction is unit-tested against the exact
  JSON the plugin builds.
- The toast shows (screenshots of this PC): run from `target\release` its sender reads "Windows
  PowerShell" (the plugin sets no app id outside an install); run from the installed app the sender
  reads "Uriel" with the app icon, because the NSIS installer registers the app id on the Start menu
  shortcut.
- The click itself was not automated. A UI Automation search for the toast found nothing, and
  synthesising a mouse click on someone's desktop is not something to do unattended. The exact steps
  for a person are in `HUMAN_WORK_LIST.md` (first and fifth entries of the Tauri shell item). If the
  click does not reach the app, that must be reported before more shell work goes on (spec 12.3
  item 7).

## Parity list (spec 12.3)

| #   | Item                                              | Status                                                                                                                                                                              |
| --- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A second launch focuses the running window        | Verified by the smoke test: a hidden window comes back, a minimised one is restored, the second process exits with code 0 and one shell remains. The shell held the foreground afterwards. |
| 2   | Size, position, maximised remembered              | Verified: set to 140,90 1180x760, closed, shell killed, relaunched: same rectangle; maximised came back maximised. State lives in `%APPDATA%\dev.chorus.uriel\.window-state.json`, not in v0.1.x's `window-state.json` (not migrated). |
| 3   | Tray with Open, New thread, Settings, Quit; closing keeps running | Closing the window hides it and the shell and server keep running: verified. The tray icon, its menu and its entries: menu ids and labels unit-tested; the icon and clicks are unverified (a person). |
| 4   | `APP_QUIT_MODE=confirm` asks first                | Unverified end to end (the only way to quit is the tray). The prompt text, with the busy-agent count from `chorus.busy`, is unit-tested; it asks every time in confirm mode, as Electron did. |
| 5   | Server stops: error box, then quit                | Verified: the server was killed, the box "Uriel server stopped" appeared, closing it ended the shell with exit code 1.                                                              |
| 6   | Other sites open in the default browser; window never leaves | The policy is unit-tested. Verified in the window: navigating to `about:blank` and `file:` does not move it, and `window.open` creates no second window. Opening an https link in the default browser is unverified (it would open a browser on this PC). |
| 7   | Notifications, click opens the item               | Display verified (see above). The click is unverified (a person). Route handling unit-tested.                                                                                         |
| 8   | The data folder v0.1.x used, passed explicitly    | Verified: the server created its database in the `APP_DATA_DIR` it was given. The default (`%APPDATA%\chorus`, or `<home>\chorus`) is unit-tested; the real folder was not opened.   |
| 9   | No console window at start                        | Verified for the release build (sampled the shell's tree during start: no console window). The shell uses the Windows GUI subsystem in release; a debug build shows a console.        |
| 10  | Runs with Node removed from PATH                  | **Verified by the installer smoke test** (`tests/smoke/installer.mjs`, 29 checks, 29 passed): the NSIS setup was installed silently for the current user into a temporary folder, the app was started with a PATH of Windows system folders only (`where node` finds nothing), its server answered `/api/health` 1.1 s after launch, ran on `<install>\node\node.exe server\index.js`, and the window rendered the bundled web UI. The installed node-pty spawned a terminal. Quitting left no process behind; the silent uninstall removed the install folder, the Start menu and Desktop shortcuts and the uninstall registry entry. |

Also verified:

- The shell does not show the window before `/api/health` answers (integration tests: `start()`
  returns only after `chorus.ready` and a healthy answer; the window is built after it).
- The server and everything it started die with the shell: the integration tests end the shell side
  with and without a polite stop and find no grandchild; the smoke test killed the shell and 9
  processes of its tree (server, agents, WebView2) ended.
- The token is never printed or logged: `ShellConfig` redacts it in `Debug` (tested), and it travels
  only in the server's environment and the page's URL fragment.

## Things found

- **A relaunch after a force-kill can fail to open the window.** Killing the shell abruptly and
  starting it again at once on the same WebView2 profile failed about one time in three in this
  harness with WebView2 error 0x800700AA ("resource in use"); the shell then shows its error box
  "Uriel could not open its window". Eight relaunches in a row after graceful exits (the
  server-stopped path, which ends in `app.exit`) never failed. A retry of five tries one second apart was tried and
  did not help, so it was removed. The cause is not found. It matters after a crash or Task
  Manager kill; reopening works.
- **Tauri's `resource_dir()` is a `\\?\C:\...` path, and Node cannot run a script from one.** Found
  by accident: the throwaway installer build left a bundled server next to the exe, the shell picked
  it, and the server died with `EISDIR: lstat 'C:'`. An installed app with a bundled server would
  have hit this. Fixed (`config::without_verbatim_prefix`, unit-tested), and checked by running the
  shell against a bundled server in the resource folder: node was started with a plain `C:\...` path
  and the window opened.
- **A `resources` map entry like `"dir/**/*": "dest/"` flattened nested folders** in the throwaway
  installer build: node-pty's `lib/*.js` files landed directly in `node-pty/` and
  `./shared/conout` could not be found. Resolved: `tauri.conf.json` maps the whole staged folder
  (`"resources": { "resources/": "./" }`), which keeps the layout, and both the staging script and
  the installer smoke test check for `node-pty/lib/shared/conout.js` and `lib/worker/` after copying
  and after installing.
- **esbuild's default for a node bundle picked jsonc-parser's UMD build**, which `require()`s its own
  parts by relative path at run time (`Cannot find module './impl/format'`). The staging script
  bundles with `mainFields: ["module", "main"]`. `scripts/package-windows.mjs` (Electron) bundles the
  same server without that option and was not run or changed here: it would very likely hit the same
  error, which is unverified.
- **The server takes 7 to 12 s to stop**, bundled or not (10.2 s and 7.4 s for the staged bundle,
  11.8 s for `apps/server/dist` on the same PC at idle, after `chorus.shutdown` or a closed stdin;
  one staged run took more than 30 s under load). The shell waits `STOP_GRACE` (8 s) and then ends
  the job, so every quit costs about 8 s and the server's own teardown (`store.close()`) may be cut
  short. The cause is in the server's `close()` and is not investigated.
- **The web app does not recognise the Tauri shell.** `isDesktopApp()` and `newThreadBinding()` in
  `apps/web/src/lib` look for `Electron/` in the user agent or `display-mode: standalone`, so in this
  window the New thread chord is Ctrl+Alt+N (the page showed "New thread Ctrl Alt N") and F6 region
  chords are the browser ones. The tray's New thread therefore sends both Ctrl+N and Ctrl+Alt+N to the
  page. The page could detect the shell with `window.chrome?.webview`.
- **The server does not send `chorus.notify` or `chorus.busy` yet** (it sends `chorus.ready` only), so
  no real notification reaches the shell until the server side is wired. The shell handles both and
  is tested against the stand-in server.
- **Repo-wide commands and Rust.** The installer build is root `pnpm run package:shell` (stage, then
  the package's `bundle` script; `bundle:shell` is an alias), so `pnpm run build` stays JavaScript
  only. `pnpm run lint` runs
  `cargo clippy` and `cargo fmt`; `pnpm run test` runs `cargo test` after the JavaScript packages.
  Both need a Rust toolchain.
- The window's caption is not coloured to match the page (spec 12.1); it uses the normal frame.

## The self-contained installer

`pnpm run package:shell` builds the workspace, runs `scripts/package-shell.mjs` and then
`tauri build --bundles nsis`. The script is separate from `package-windows.mjs` because that one
recreates `release/`, assembles an Electron folder, sets exe resources and zips; the two share only
the esbuild options and the node-pty file list. The script refuses to run unless the Node running it
is Windows x64 Node 24, copies that `node.exe`, bundles the server for Node 24, builds and copies
`win-console-helper.exe`, copies the web UI and node-pty (JS with `shared/` and `worker/`, and
`prebuilds/win32-x64` without `.pdb` files), and then checks the staged folder before the slow
installer build: a node-pty terminal spawns under the staged `node.exe` with no Node on PATH, and the
staged server starts, answers `/api/health` and serves the web UI. Nothing is downloaded.

The installed layout (the resource folder is the install folder):

```
Uriel.exe  uninstall.exe  LICENSE
node/node.exe  node/LICENSE
server/index.js  server/native/win-console-helper.exe
web/index.html ...
node_modules/node-pty/{package.json, lib/..., prebuilds/win32-x64/...}
```

At run time `layout.rs` starts `<install>/node/node.exe <install>/server/index.js` with
`APP_WEB_DIR=<install>/web` when they exist, and otherwise (a checkout, `cargo run`) `node` from PATH
with `apps/server/dist/index.js` and `apps/web/dist`. `APP_SERVER_ENTRY` and `APP_WEB_DIR` still win
for their own piece; the bundled `node.exe` still runs an explicit entry.

Measured on 2026-12-09: setup 26,223,243 B (25.01 MiB); installed 104,221,323 B (99.4 MiB) in 81
files; a silent install took 6.9 to 8.6 s on a busy PC.

Things the installer smoke test does so it is safe on a PC with real data: it waits while another
`Uriel.exe` runs (the single-instance guard would hand its launch over), refuses to run when a real
Uriel install, Start menu or Desktop shortcut exists, saves and restores the install-location value
(`HKCU\Software\Uriel\Uriel`) that the installer overwrites, moves the remembered window state aside
as `shell.mjs` does, gives the app a temporary `APP_DATA_DIR` and WebView2 profile, and ends only
processes it started.

Still open for a release: the Node license file is a pointer, not the full text (the official build
ships none beside `node.exe`); nothing is code-signed; the `win-console-helper.exe` is built with
the .NET Framework compiler of the build PC and the staged folder simply lacks it without one (the
Electron zip does not carry it either, which is unverified for this commit).

## How to run

```
pnpm run package:shell                           # build, stage and the self-contained NSIS installer
pnpm --filter @chorus/shell run test:smoke:installer  # install it silently, run it with no Node on PATH, uninstall
pnpm run build                                   # server and web UI only
pnpm --filter @chorus/shell run bundle            # tauri build alone (needs the staged folder)
pnpm --filter @chorus/shell run test:smoke       # drives the built window
pnpm --filter @chorus/shell run test
pnpm --filter @chorus/shell run lint
powershell -File apps/shell/tests/smoke/measure.ps1 -Exe apps\shell\src-tauri\target\release\Uriel.exe -Title Uriel
```

`pnpm --filter @chorus/shell run dev` is `tauri dev` against `apps/server/dist` and
`apps/web/dist` of the checkout; it was not run in this task (unverified). The installer is at
`apps/shell/src-tauri/target/release/bundle/nsis/Uriel_0.1.2_x64-setup.exe`.
