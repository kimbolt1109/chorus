# Checks that need the owner's account or device

- **Team live check (two real providers).** Still blocked on 2026-12-09: Uriel's usage panel
  showed Codex at 100% of its weekly window, and Antigravity reports no Plan mode (Uriel does not
  claim a read-only guarantee agy does not provide), so no second provider can take the read-only
  review seat. After the Codex week resets, run `pnpm --filter @chorus/server run smoke:team` and
  record its output. A real cross-provider team turn with a read-only review is unverified.
- **OpenCode live turn.** Chorus discovered OpenCode `2.4.5` and its model catalog. On
  2026-12-08 the free model `opencode/deepseek-v4.1-flash-free` returned
  `Free usage limit reached` (classified `usage_limit`), and the connected token plan
  `alibaba-token-plan/deepseek-v4.1-flash` returned "Your token-plan 1-month quota has been
  exhausted. The quota will reset at 12-21 16:00:00 UTC." After a model has quota, run
  `pnpm --filter @chorus/server run smoke:provider opencode MODEL --without-quota-report`,
  replacing `MODEL` with a model ID from `opencode models --standalone` that your account covers.
  Retried 2026-12-09: the free model still answers `Free usage limit reached` (Uriel classifies it
  `usage_limit`). Also on 2026-12-09, with Muse Ember as asked: `opencode/muse-ember-1.1-free` answers
  `Free usage limit reached`, and `openrouter/meta/muse-ember-1.1:free` answers "provider
  authentication required". `opencode run` outside Uriel fails the same two ways, so both are
  account limits, not Uriel faults. To finish: run `opencode auth login`, choose OpenRouter and paste
  a current key (or wait for the free limit to reset), then run the smoke with
  `openrouter/meta/muse-ember-1.1:free`. A completed OpenCode reply remains unverified.
  [OpenCode model catalog and pricing](https://opencode.ai/docs/console/models/)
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

Resolved on 2026-12-09: a timer typed `echo uriel-timer-ok` into a separate PowerShell console and
it ran; with that console closed first, the timer landed in Needs a look with the reason, and Retry
typed into no other window.

Resolved: the Claude Code live turn. On 2026-12-08 after the weekly reset,
`smoke:provider claude` reported 2% of the seven-day window used, and
`smoke:provider claude haiku` completed a real turn through the built server.
