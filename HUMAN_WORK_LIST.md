# Checks that need the owner's account or device

- **Hidden-window memory saving, measured on the installed build (your install).** Wave 3's
  Task 15 lowers the WebView2 memory target while the window is hidden in the tray. The saving
  is unmeasured until 0.2.6 is installed: after you agree to install it, with the window open
  run `node scripts/measure-process-tree.mjs <pid of Uriel.exe>`, close to the tray, wait 60 s,
  run it again, then open the window, confirm a thread still streams, and run it a third time.
  If hiding gives back less than 50 MB, Task 15's author should hear whether the call stays.
- **Whether team agents run lean (your decision).** Measured 2026-12-11
  (`docs/research/agent-memory-2026-12-11.md`): lean saves 513 MB and 16 processes per Claude
  Code agent at rest and about 32,000 cache-write tokens on its first turn, and the team bridge
  MCP still works lean by construction. It also removes your user hooks, plugins and MCP
  servers from worker sessions. Nothing was changed; say the word and team agents can start lean.
- **Pushing, merging to main, releasing and reinstalling stay ask-first.** Wave 2 and Wave 3
  are built and reviewed on `fix/usage-earlier-history` (through `45ec4ce` at the time of
  writing) and not pushed. Relay the word when they should go out as 0.2.5/0.2.6.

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
