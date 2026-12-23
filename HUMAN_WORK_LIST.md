# Checks that need the owner's account or device

- **Playbook with a real model (your account).** The learning turn, the trials and both screens are
  tested with scripted agents and a live server, but no real model has written a lesson yet. In a
  project with a check command, start a team run that is likely to need a fix. When it reaches the
  final approval, open **Playbook**: **Learned from** must show the run with a note and its tokens. If
  the suggestions are poor, the instructions are in `packages/core/src/playbook/reflectPrompt.ts`.
- **Quit Uriel from the tray and run the 0.2.10 installer smoke (your install).** Uriel 0.2.10 was
  built and published on 2026-12-14 without `pnpm run smoke:installer`: it refuses to run while a
  real Uriel install is open, and Uriel was running (`%LOCALAPPDATA%\Uriel\Uriel.exe`, pid 11816),
  which an agent must never stop. Quit Uriel from its tray icon, then run
  `pnpm run smoke:installer`. Expect `the installer smoke run completed` and every check ok. The
  installer was staged from `Uriel_0.2.10_x64-setup.exe` with SHA-256
  `369e3aff3a4f90c9cd2f3617fff6fb5cc8129dcf48eb6a63a0a48d0b4acdd93d`.
- **OpenCode Go, Muse Ember 1.1 (2026-12-14).** OpenCode 2.5.1 accepted Max during setup, then
  refused the prompt with a training-policy error. The [Go guide](https://opencode.ai/docs/console/go/)
  lists Muse Ember Free as excluded from training. Check the workspace policy with OpenCode before
  changing it. The service points owners to **Settings → Privacy → Allow paid endpoints that train on
  request data**. This affects the whole workspace. To check access, run
  `opencode run --model "opencode-go/muse-ember-1.1-free#max" "Reply with OK"`.
- **A file in your home folder is read by every team agent.** `%USERPROFILE%\CLAUDE.md` is a
  Ruflo (claude-flow) configuration dated 2026-06-23. Claude Code reads instruction files in the
  folders above its working folder, and Uriel's team worktrees are under `%APPDATA%\chorus`, so
  every team agent reads it, lean or not. It tells agents to start swarms of up to 8 background
  agents. If you do not use Ruflo: `Rename-Item "$env:USERPROFILE\CLAUDE.md" CLAUDE.ruflo.md`.
  Uriel never touches that file.
- **Old git worktrees in this repo.** `git worktree list` shows the ones under `.worktrees/`
  and `.claude/worktrees/` from earlier builds. To remove one whose work is merged: check
  `git -C <path> status --porcelain` prints nothing, then `git worktree remove <path>` (its
  branch is kept). The ones under your Orca workspaces are yours and in use.
- **Quit Uriel from the tray and run the shell smoke (your install).** The check "a thread
  streams after the window comes back from the tray" is written in
  `apps/shell/tests/smoke/shell.mjs` (Task 5 of the 0.2.7 plan) but was not run on 2026-12-11
  because Uriel was running and must never be stopped by an agent. Quit Uriel from the tray,
  run `pnpm --filter @chorus/shell run test:smoke`, expect every check ok.
- **Team live check (two real providers).** Still blocked on 2026-12-09: Uriel's usage panel
  showed Codex at 100% of its weekly window, and Antigravity reports no Plan mode (Uriel does not
  claim a read-only guarantee agy does not provide). OpenCode now offers a read-only `plan` mode
  (OpenCode 2.4.6 up to, not including, 3.0.0), proven in live turns on 2026-12-09: a plan-mode
  turn told to create a file left none, the same prompt in `auto` created it, and a plan-mode
  session could still call the team bridge's `submit_result` over MCP. So OpenCode can take the
  read-only review seat; it has not yet done so in a real team run. After the Codex week resets, run
  `pnpm --filter @chorus/server run smoke:team` and record its output. A real cross-provider team
  turn with a read-only review is unverified.
- **OpenCode's own default model points at a dead route (your account).** In
  `~/.config/opencode/opencode.jsonc` the top-level `"model"` is
  `switchboard_…/deepseek/deepseek-v4.1-flash`, the openscale route whose plan has ended ("Your plan
  has ended, so this plan key no longer works"). Uriel now always sends the model it chose, so its
  turns no longer fall back to that default; a plain `opencode` session you start yourself still
  does. Change `"model"` to a route that works (or remove the openscale provider), or pick a model
  in each OpenCode session. Uriel does not edit that file.
- **A separate phone on your Wi-Fi or Tailscale (0.2.8 Phone section).** The Chromium e2e checks
  Connect a phone, the link with the code filled in, pairing, token reuse after reload and
  revocation, on a loopback address. On the host, open **Settings → Phone** and choose **Connect a
  phone**. The first time, Windows asks whether Uriel (Node.js) may use the network: tick
  **Public networks** as well as Private, then **Allow**. If you missed it: Windows Security →
  Firewall & network protection → Allow an app through firewall → Change settings → tick Public
  for Node.js. Scan the QR code with the phone's camera (same Wi-Fi), pair, open a thread and send
  a message, then revoke the device and confirm it returns to pairing. Test PWA installation on
  the phone's HTTPS origin. The physical device, the firewall prompt and the network path are
  unverified.
- **Qwen Code and Hermes are not installed, and Replay (dev) is on, in your install.** Seen in
  your Uriel's providers on 2026-12-13. Qwen and Hermes show as not installed, so their models
  cannot run until you install those tools. Replay (dev) is the free test tool; it is on, so it
  appears in every model picker. Turn it off in **Settings → Providers and backends** if you do
  not want it offered.
- **Tauri shell: notification-centre clicks (optional engineering, not a check).** The five
  hands-on checks passed on 2026-12-09 with the installed build (results in ADR 018). One gap stays:
  clicking a Uriel notification after it has moved to the notification centre only dismisses it (the
  removed Electron app behaved the same). Fixing it needs a registered toast activator (a COM server, or a
  `uriel:` link with protocol activation); decide whether it is worth the work.
- **Backends with your own token (spec 19, ADR 024).** Tests cover the vault, the masked results and
  the settings-file edits with fake files; a real endpoint and a real token are yours. In
  **Settings → Providers and backends**, add a backend for a tool you use with a key you own, press
  **Test** (it must report the endpoint answering), then **Use everywhere**. Start that tool from a
  terminal and confirm it talks to the new endpoint. The first edit left a copy of the tool's settings
  file next to it, named `<file>.switchboard.bak`; restore it, or pick the tool's default in
  Settings, to undo. Also confirm the token never shows in full except after **Reveal** on this PC.

Resolved on 2026-12-09: the OpenCode live turn. `smoke:provider opencode
opencode-go/muse-ember-1.1-free --without-quota-report` completed a real turn through the built
server (OpenCode 2.4.6). The OpenCode free route and OpenRouter were at their limit or unsigned that
day; the OpenCode Go route answered.

Resolved on 2026-12-09: a timer typed `echo uriel-timer-ok` into a separate PowerShell console and
it ran; with that console closed first, the timer landed in Needs a look with the reason, and Retry
typed into no other window.

Resolved: the Claude Code live turn. On 2026-12-08 after the weekly reset,
`smoke:provider claude` reported 2% of the seven-day window used, and
`smoke:provider claude haiku` completed a real turn through the built server.
