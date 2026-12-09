# ADR 017: Apple color grade and glass chrome replace the Studio palette

Date: 2026-12-08
Status: accepted (supersedes the palette part of ADR 006; amends ADR 016)

## Context

The owner asked to drop the Studio color grade (graphite neutrals, azure accent, dark first) for
Apple's color grade, and to bring in the best-matching Apple design skill. The installed skill
built on Apple's own design language is `ecc:liquid-glass-design` (iOS 26 Liquid Glass), which
targets SwiftUI and UIKit only. Apple publishes no web implementation of Liquid Glass, so the web
version has to be an approximation, as `design-taste-frontend` (Appendix C) also says.

The owner chose: follow the system appearance by default, glass on the chrome layer only, and
ship it as v0.1.2.

## Decision

- Colors come from Apple's system palette: the systemGray ramp and label colors for neutrals,
  Apple blue for the accent, systemGreen/Yellow/Red for status, systemOrange/Teal/Purple for the
  Claude/Codex/Antigravity chips, and Xcode's default themes for syntax. Where a color carries
  text, Apple's own accessible (increased contrast) variant is used, and fills that carry white
  text use #0071e3 (4.7:1) instead of #007aff (4.0:1).
- Every color token is written once as `light-dark(light, dark)` and resolved by `color-scheme`
  (`light dark` with no `data-theme`, otherwise the chosen one). This also fixes the old
  following-the-OS light mode, which only overrode part of the palette. Code that needs a
  concrete color (the xterm theme) resolves tokens through a probe element.
- The default theme preference is now `system`. Saved preferences keep their choice.
- Glass (a labelled web approximation: translucent fill plus `backdrop-filter`) is used only on
  the chrome layer. Floating layers (menus, popovers, palette, dialogs, toasts, find bar, Jump to
  latest) get the full material: `--material-float` plus the blur. The in-flow chrome (sidebar,
  top bar, composer) gets the translucent fill without the blur: nothing scrolls beneath it, and
  `backdrop-filter` would make it a stacking context that traps the menus and tooltips it opens
  under the main column. Transcripts, diffs, code, cards and panels stay solid. With reduced
  transparency or increased contrast requested by the OS, both materials turn solid and the blur
  is removed.
- Font stacks lead with SF (`-apple-system`, `SF Pro`, `SF Mono`) where the platform has it, then
  the Windows system faces. No font is bundled. Radii grow slightly (8/12/16) toward Apple's
  rounder shapes; layout, spacing and the type scale are unchanged.

## Consequences

- `docs/design/studio/` no longer describes the colors; its layouts and components still do.
- The chrome does not overlap scrolling content yet, so its blur shows mostly on floating layers.
  Letting the transcript scroll under the top bar and composer would complete the Liquid Glass
  look but changes layout and test interaction, and is left for a later decision.
- `light-dark()` needs Chromium 123 or later; the desktop app ran Electron 35
  (Chromium 134) when this was written; the Tauri app runs in WebView2, which is Chromium and
  updates itself.
