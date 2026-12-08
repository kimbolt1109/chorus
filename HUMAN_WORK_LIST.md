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

Resolved: the Claude Code live turn. On 2026-12-08 after the weekly reset,
`smoke:provider claude` reported 2% of the seven-day window used, and
`smoke:provider claude haiku` completed a real turn through the built server.
