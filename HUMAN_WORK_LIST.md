# Checks that need the owner's account or device

- **Claude Code live turn.** Chorus discovered Claude Code `2.1.337`, its catalog, and the
  signed-in account. At verification the shared seven-day window reported 100% used and a
  reset at 2026-12-08 01:00 KST. After the reset, run
  `pnpm --filter @chorus/server run smoke:provider claude` and confirm the account has headroom.
  Then run `pnpm --filter @chorus/server run smoke:provider claude haiku`. The live Claude Code
  turn is unverified.
- **OpenCode live turn.** Chorus discovered OpenCode `2.4.5`. Its passive ACP probe reports the
  version, with the account and model catalog available only through a session. Run
  `opencode auth login` with an integration covered by your account. Enable OpenCode under
  **Settings → Providers**, add a disposable project, and start an OpenCode thread with a model
  from that integration. Send `Reply with exactly CHORUS_SMOKE_OK. Perform no actions.` The
  OpenCode turn is unverified.
- **A separate phone on LAN or Tailscale.** The Chromium smoke checks pairing, token reuse after
  reload, and revocation in a mobile browser context. On the host, open **Settings → Remote
  access**, bind the LAN or Tailscale address, and generate a code. On the phone, open the pairing
  URL and enter the code. Open a Replay thread and send an echo, then revoke the device and
  confirm it returns to pairing. Test PWA installation on the phone's HTTPS origin. The physical
  device and its network path are unverified.
