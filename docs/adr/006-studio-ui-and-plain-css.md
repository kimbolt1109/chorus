# ADR 006: The web UI follows the "Studio" design, styled with plain CSS

Date: 2026-12-06
Status: accepted, amended by ADR 016; palette superseded by ADR 017

## Context

Wave 1 produced two complete UI directions under `docs/design/`: "Studio" (dark-first,
dense, keyboard-first) and "Paper" (light-first, calm, editorial). Each ships tokens, a
component sheet, five mockups in both themes and a design-system document. The owner
compared screenshots of both and chose Studio on 2026-12-06.

The plan named Tailwind 4 for `apps/web`, but Studio is already expressed as CSS custom
properties (`tokens.css`) and component classes (`components.css`, `screens.css`) with
light and dark themes keyed on `[data-theme]`.

## Decision

- `apps/web` implements the Studio direction. `docs/design/studio/` (tokens, component
  sheet, mockups, `design-system.md`) is the visual specification; where the app and the
  mockups differ, the mockups win unless a later ADR says otherwise.
- Styling is plain CSS: Studio's tokens are copied into the app unchanged, component styles
  live beside their components (`features/<name>/*.css` and `src/ui/*.css`), and no CSS
  framework is added. Dark is the default theme; light is fully supported.
- `docs/design/paper/` stays in the repo as an alternative, not as a target.

## Consequences

- No Tailwind build step or class soup; the design tokens stay the single source of colour,
  type, spacing and motion values.
- Restyling later means editing tokens and component CSS, not markup.
- Visual checks compare the running app against the Studio mockup screenshots in
  `docs/design/studio/screens/`.
