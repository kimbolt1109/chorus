# Checks that need the owner's account or device

- **Claude Code live turn.** Chorus discovered Claude Code `2.1.337`, its catalog, and the
  signed-in account. At verification the shared seven-day window reported 100% used and a
  reset at 2026-12-08 01:00 KST. After the reset, run
  `pnpm --filter @chorus/server run smoke:provider claude` and confirm the account has headroom.
  Then run `pnpm --filter @chorus/server run smoke:provider claude haiku`. The live Claude Code
  turn is unverified.
- **OpenCode live turn.** Chorus discovered OpenCode `2.4.5` and its model catalog. The CLI listed
  an existing sign-in. Both free-model requests returned `Free usage limit reached`.
  When a model has available quota, run `opencode models --standalone` to confirm its ID, then
  run `pnpm --filter @chorus/server run smoke:provider opencode MODEL --without-quota-report`,
  replacing `MODEL` with the ID of a model covered by your account. A completed reply remains
  unverified. [OpenCode model catalog and pricing](https://opencode.ai/docs/console/models/)
- **A separate phone on LAN or Tailscale.** The Chromium smoke checks pairing, token reuse after
  reload, and revocation in a mobile browser context. On the host, open **Settings → Remote
  access**, bind the LAN or Tailscale address, and generate a code. On the phone, open the pairing
  URL and enter the code. Open a Replay thread and send an echo, then revoke the device and
  confirm it returns to pairing. Test PWA installation on the phone's HTTPS origin. The physical
  device and its network path are unverified.
