# Checks that need the owner's account or device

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
- **Run the lean team smoke when Claude Code is under its limit.** On 2026-12-11 the probe
  reported Claude Code signed in with its busiest quota window at 97% used (99% on a second
  attempt that evening), so `pnpm --filter @chorus/server run smoke:lean` exited with
  `claude_unavailable` before sending any prompt. Run `pnpm --filter @chorus/server run smoke:lean` when Claude Code is signed in
  and under its limit; expected `ok: true` (both team runs completed, the lean-on run used lean
  worker processes and a full Conductor, and the lean-off run used no lean processes).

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
- **A separate phone on LAN or Tailscale.** The Chromium smoke checks pairing, token reuse after
  reload, and revocation in a mobile browser context. On the host, open **Settings → Remote
  access**, bind the LAN or Tailscale address, and generate a code. On the phone, open the pairing
  URL and enter the code. Open a Replay thread and send an echo, then revoke the device and
  confirm it returns to pairing. Test PWA installation on the phone's HTTPS origin. The physical
  device and its network path are unverified.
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
