# ADR 020: Trim's design rules, adapted, are the look of Uriel v2

Date: 2026-12-09
Status: accepted (replaces the look parts of ADR 006, ADR 016 and ADR 017)

## Context

ADR 017 gave the web UI Apple's color grade and a glass chrome. The v2 design
(`docs/superpowers/specs/2026-12-08-chorus-v2-design.md`, section 7.6, decision D4) takes the design rules of
Trim, the owner's other app, and adapts them for Uriel. Trim's rules have no glass and no blur.
Workers who build screens need one set of values to copy, not a choice of their own, so the values
are written into a ledger and a token file, and the prototype pages are the reference.

## Decision

- Light colours: page `#E6EEFC`, card `#F8FAFF`, ink `#141B2D`, blue `#2358A6`, pressed blue
  `#1B4687`. Blue means interaction, green success, red danger, and warning means unfinished or
  needs the owner. No new hue is added to the frame.
- Dark colours: page `#141622`, card `#1E2538`, blue `#9FBFF2`. Resting cards have no shadow in dark.
- Type: Manrope at weights 400 to 800 only, with Geist Mono for code, diffs, terminals and commands.
- Radii: 999 for pills, 14 for inputs, media and rows, 20 for cards and popovers, 32 for sheets, 10
  for small inner surfaces, and 6 for `kbd`.
- No glass and no blur. Cards have no border. Shadows are raised, float and sheet.
- The design law lives in `docs/design/v2/`: `tokens.css`, `LEDGER.md`, the prototype pages in
  `prototype/`, and the screenshots in `shots/`. Workers port the prototype value for value. A value
  that is not in the ledger is a spec change, made in the ledger first.
- Uriel departs from Trim only where the closed list in the ledger's "Exceptions to Trim" section
  says so. Anything else follows Trim.

## Consequences

Built today:

- The design law files in `docs/design/v2/`, including the two font files under `prototype/fonts/`.
- `apps/web/src/ui/tokens.css` carries the v2 values. The Apple blue values of ADR 017 (`#007aff`,
  `#0071e3`) no longer appear in it.
- No `backdrop-filter` remains in `apps/web/src`.
- The web app bundles Manrope and Geist Mono through `@fontsource-variable` packages, imported in
  `apps/web/src/main.tsx`, so no font is fetched from the network.

Still open:

- This record does not state that each screen matches its prototype page. The screenshots in
  `docs/design/v2/shots/` are the evidence for that, and no screen-by-screen result is recorded here.
