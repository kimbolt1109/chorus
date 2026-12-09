# Checks that need the owner's account or device

- **Team live check (two real providers).** `pnpm --filter @chorus/server run smoke:team` ran
  again on 2026-12-08 01:30 KST and refused to start a run. Claude Code now qualifies (signed in,
  native Plan mode, 12% used), but Codex reported 98% of its window used, and Antigravity is
  signed in but reports no Plan mode (Chorus does not claim a read-only guarantee agy does not
  provide). A real cross-provider team turn with a read-only review is therefore unverified.
  Re-run the command after the Codex window resets (or with any second provider that natively
  guarantees Plan mode and has headroom) and record its real output.
- **OpenCode live turn.** Chorus discovered OpenCode `2.4.5` and its model catalog. On
  2026-12-08 the free model `opencode/deepseek-v4.1-flash-free` returned
  `Free usage limit reached` (classified `usage_limit`), and the connected token plan
  `alibaba-token-plan/deepseek-v4.1-flash` returned "Your token-plan 1-month quota has been
  exhausted. The quota will reset at 12-21 16:00:00 UTC." After a model has quota, run
  `pnpm --filter @chorus/server run smoke:provider opencode MODEL --without-quota-report`,
  replacing `MODEL` with a model ID from `opencode models --standalone` that your account covers.
  A completed OpenCode reply remains unverified.
  [OpenCode model catalog and pricing](https://opencode.ai/docs/console/models/)
- **A separate phone on LAN or Tailscale.** The Chromium smoke checks pairing, token reuse after
  reload, and revocation in a mobile browser context. On the host, open **Settings → Remote
  access**, bind the LAN or Tailscale address, and generate a code. On the phone, open the pairing
  URL and enter the code. Open a Replay thread and send an echo, then revoke the device and
  confirm it returns to pairing. Test PWA installation on the phone's HTTPS origin. The physical
  device and its network path are unverified.
- **Code signing for the Windows release (optional, paid).** `Chorus.exe` in
  `Chorus-win-x64.zip` is unsigned. The one-line installer downloads with `Invoke-WebRequest`, so
  Windows sets no download mark and SmartScreen stays quiet. A zip downloaded in a browser does get
  the mark, so SmartScreen shows "Windows protected your PC" until the user chooses **More info**,
  then **Run anyway**. Removing that warning takes a code-signing certificate or a paid signing
  service such as Azure Trusted Signing. Sign `release/Chorus/Chorus.exe` with `signtool sign`
  after `pnpm run package:win`, then zip the folder again. This costs money, so it is your call.
- **Tauri shell: the parts that need a person at the screen (`apps/shell`).** Build once with
  `pnpm run build`, then `pnpm --filter @chorus/shell run bundle` (about four minutes the first time);
  that produces `apps/shell/src-tauri/target/release/Uriel.exe`. The smoke test
  (`pnpm --filter @chorus/shell run test:smoke`) already drives the window, the second launch, the
  remembered window state, the error box and the job object; these five need your eyes and hands.
  1. _Notification click (parity 7, the spike's open question)._ In PowerShell run
     `$env:APP_SERVER_ENTRY = "<repo>\apps\shell\src-tauri\tests\fixtures\fake-server.mjs"; $env:FAKE_NOTIFY_DELAY_MS = "4000"; $env:APP_DATA_DIR = "$env:TEMP\uriel-check"; & "<repo>\apps\shell\src-tauri\target\release\Uriel.exe"`.
     The stand-in server sends one notification four seconds after the window opens. When the toast
     "Uriel - Approval needed / Run npm test?" appears (sent by "Windows PowerShell" in this run), click
     its body. Expected: the Uriel window comes to the front and shows "fake server page: /t/abc" (it
     showed "fake server page: /" before the click). To make the proof plain, minimise the Uriel window
     before the toast appears: the click must also bring it back. If nothing happens, the click did not
     reach the app: report it before more shell work goes on (spec 12.3 item 7). Also click a toast after
     it has gone to the Action Center and note whether anything happens (the plugin only reports
     clicks while the toast is on screen).
  2. _Tray (parity 3)._ With the real server (no `APP_SERVER_ENTRY`), right-click the tray icon: the
     menu must read Open Uriel, New thread, Settings, Quit Uriel. Close the window with its X: Uriel
     stays in the tray; Open Uriel brings the window back. New thread must open the new-thread dialog
     (it presses Ctrl+N inside the page; since commit 086f547 the web app treats the shell's WebView2
     window as the desktop app and binds New thread to Ctrl+N there).
     Settings must open Settings. Quit Uriel must end `Uriel.exe` and its `node.exe`.
  3. _Quit prompt (parity 4)._ Start with `$env:APP_QUIT_MODE = "confirm"`; Quit Uriel from the tray must
     ask "Quit Uriel and stop the local server?"; Cancel keeps it running, Quit Uriel ends it.
  4. _External link (parity 6)._ In the window click a link to another site (a link inside a thread
     answer, or one on the About page). The default browser must open it and the Uriel window must stay
     on its own page.
  5. _Installed app._ Run `pnpm --filter @chorus/shell run bundle`, install
     `apps/shell/src-tauri/target/release/bundle/nsis/Uriel_0.1.2_x64-setup.exe` for the current user,
     start Uriel from the Start menu and repeat step 1. Expected: the toast says "Uriel" as its sender
     (installed builds register an app id; the run from `target\release` shows as PowerShell).
- **Backends with your own token (spec 19, ADR 024).** Tests cover the vault, the masked results and
  the settings-file edits with fake files; a real endpoint and a real token are yours. In
  **Settings → Providers and backends**, add a backend for a tool you use with a key you own, press
  **Test** (it must report the endpoint answering), then **Use everywhere**. Start that tool from a
  terminal and confirm it talks to the new endpoint. The first edit left a copy of the tool's settings
  file next to it, named `<file>.switchboard.bak`; restore it, or pick the tool's default in
  Settings, to undo. Also confirm the token never shows in full except after **Reveal** on this PC.
- **A timer typed into another Windows console (spec 20, ADR 025).** Open a PowerShell window, then
  in **Timers → New timer** pick that console as the target, set "After a delay" of 1 minute with the
  message `echo uriel-timer-ok`, and save. After a minute the line must appear in that console and
  run, and the timer must move to History as delivered. Repeat with the console closed before it
  fires: the timer must land in **Needs a look** with a reason, and **Retry** must not type into any
  other window.

Resolved: the Claude Code live turn. On 2026-12-08 after the weekly reset,
`smoke:provider claude` reported 2% of the seven-day window used, and
`smoke:provider claude haiku` completed a real turn through the built server.
