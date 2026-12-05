# Chorus Studio: a precise instrument

A design system and a set of static mockups for the Chorus interface. Dark first, graphite surfaces, one azure accent, 1px hairlines, tabular numerals, monospace for code and ids, and a visible shortcut next to every primary action.

Open `index.html` for the gallery. Every page has a theme toggle. Add `?theme=light` or `?theme=dark` to a URL to force one.

## 1. Why this direction

The person using Chorus works for hours on Windows, drives three paid agents at once, and wants speed without noise. The previous tool's interface was clumsy, so the bar is "calm power": nothing moves, shouts or decorates unless it carries state.

Seven principles, in the order they win arguments:

1. **Quiet by default, loud by exception.** The only warm, framed blocks in a transcript are things that need a person: an approval, a gate, a failure. Everything else is plain text and hairlines.
2. **Hairlines, not boxes.** Structure comes from 1px lines and spacing. Shadows exist only for things that float (menu, dialog, palette, toast).
3. **One accent.** Azure marks the primary action, focus, the current item and live work. It is never decoration. Status colours (green, amber, red) mean a state and nothing else.
4. **Numbers are instruments.** Elapsed time, quotas, scores, counts and line numbers use tabular numerals. Ids, paths, commands and models use monospace. Quota is drawn as a meter with quarter ticks and a reset time.
5. **Keys are visible.** Shortcuts are drawn in `kbd` chips on the button that owns them, and in the palette rows. Touch layouts drop them.
6. **Providers are chips, not logos.** A two letter monogram (Cl, Cx, Ag) in a tinted square, plus a label wherever there is room. Colour never carries the meaning alone.
7. **Dense, but with air.** Rows are 32px, UI text is 13.5px, reading text is 14.5px, the smallest text is 12.5px. Nothing is cramped and nothing is below 12.5px.

Deliberately avoided: purple gradients, glass effects, heavy shadows, emoji, decorative status dots, three equal feature cards, centered hero layouts, web fonts and any network request.

## 2. Files

| File              | Purpose                                                                                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokens.css`      | Colour roles for dark and light, type scale, spacing, radii, elevation, layers, motion.                                                                                                                        |
| `components.css`  | Generic components: button, icon button, pill, menu, field, switch, segmented control, badge, provider badge, meter, card, tabs, sidebar item, toast, dialog, palette, tooltip, notice, empty state, skeleton. |
| `screens.css`     | Compositions: app shell, sidebar, thread, tool calls, approval, diff, composer, team run, settings, mobile, gallery.                                                                                           |
| `mockups/*.html`  | `workspace`, `team`, `settings`, `palette`, `mobile`, `components`.                                                                                                                                            |
| `mockups/mock.js` | Mockup behaviour only: theme, tabs, the icon sprite, scroll to latest, the roster toggle and the settings section highlight. Not part of the system.                                                           |
| `index.html`      | Gallery with a rationale for every screen.                                                                                                                                                                     |
| `screens/*.png`   | Screenshots of every page in both themes (see section 13).                                                                                                                                                     |

Rules the files follow: system fonts only, no CDN, no font download, no external request. The icon sprite is injected by `mock.js` so `<use href="#i-name">` resolves without a network or a file URL restriction. Everything renders offline from `file:///`.

`components.css` and `screens.css` are longer than the 400 line guideline for source files. They are reference material, ordered by component, and the production build will split them per feature.

Theme: `<html data-theme="dark">` or `<html data-theme="light">`. With no attribute the dark palette applies, and light applies when the OS asks for it. Colours are only ever read through variables, so a component never knows which theme it is in.

## 3. Colour

Graphite neutrals, slightly cool. No pure black and no pure white. Depth in dark mode comes from stepping surfaces lighter, not from shadows.

#### Surfaces

| Token         | Role                                                                           | Dark                 | Light                 |
| ------------- | ------------------------------------------------------------------------------ | -------------------- | --------------------- |
| `--bg`        | App canvas, the darkest or lightest plane. The thread and main areas sit here. | `#121315`            | `#f7f7f8`             |
| `--surface-1` | Chrome: sidebar, right panel, bars, popover footers.                           | `#17181b`            | `#f0f0f2`             |
| `--surface-2` | Cards, composer, inputs sitting on the canvas, dialogs.                        | `#1c1d21`            | `#ffffff`             |
| `--surface-3` | Hover fill, badges, code chips.                                                | `#232529`            | `#eaebee`             |
| `--surface-4` | Selected and pressed fill. Text on it must be --text.                          | `#2b2d32`            | `#e0e1e5`             |
| `--inset`     | Recessed wells: code, terminal, diff, inputs.                                  | `#0e0f11`            | `#f3f3f5`             |
| `--overlay`   | Scrim behind dialog and palette.                                               | `rgb(8 9 10 / 0.68)` | `rgb(18 19 22 / 0.4)` |

#### Lines

| Token              | Role                                                                      | Dark      | Light     |
| ------------------ | ------------------------------------------------------------------------- | --------- | --------- |
| `--line-subtle`    | Dividers inside a card or list.                                           | `#212328` | `#ececef` |
| `--line`           | Default hairline around cards and between panes.                          | `#2c2e34` | `#dedfe3` |
| `--line-strong`    | Hairline for emphasis and floating layers.                                | `#3c3f46` | `#c4c6ce` |
| `--control-border` | Border of inputs, switches and checkboxes. Meets 3:1 against its surface. | `#6b6f7a` | `#868a95` |

#### Text

| Token             | Role                                                                  | Dark      | Light     |
| ----------------- | --------------------------------------------------------------------- | --------- | --------- |
| `--text`          | Primary text.                                                         | `#eceef0` | `#16171a` |
| `--text-2`        | Secondary text, descriptions, idle icons.                             | `#a9adb6` | `#4b4f59` |
| `--text-3`        | Tertiary: timestamps, helper text, line numbers. Still above 4.5:1.   | `#9296a1` | `#5d616b` |
| `--text-disabled` | Disabled controls only. Exempt from contrast, never used for content. | `#60646e` | `#9a9ea8` |

#### Accent (one azure)

| Token             | Role                                                            | Dark                     | Light                   |
| ----------------- | --------------------------------------------------------------- | ------------------------ | ----------------------- |
| `--accent`        | Solid fill: primary button, switch on, send, active tab bar.    | `#3461d3`                | `#2f63d8`               |
| `--accent-hover`  | Hover on a solid accent.                                        | `#3c6be0`                | `#2757c4`               |
| `--accent-press`  | Pressed on a solid accent.                                      | `#2c57bd`                | `#214cae`               |
| `--on-accent`     | Text and icons on a solid accent.                               | `#ffffff`                | `#ffffff`               |
| `--accent-text`   | Links, active icons, running state text on surfaces.            | `#86adff`                | `#1f55cc`               |
| `--accent-subtle` | Selected row, mention, info notice, user post in the team feed. | `rgb(91 140 255 / 0.14)` | `rgb(47 99 216 / 0.09)` |
| `--accent-line`   | Border that goes with accent-subtle.                            | `rgb(91 140 255 / 0.42)` | `rgb(47 99 216 / 0.36)` |
| `--focus-ring`    | Focus outline. 3:1 against every surface.                       | `#86adff`                | `#2f63d8`               |
| `--selection`     | Text selection.                                                 | `rgb(91 140 255 / 0.3)`  | `rgb(47 99 216 / 0.2)`  |

#### Status (semantic only)

| Token              | Role                                           | Dark                      | Light                    |
| ------------------ | ---------------------------------------------- | ------------------------- | ------------------------ |
| `--success`        | Passed, merged, signed in.                     | `#62cf93`                 | `#166f45`                |
| `--success-subtle` | Fill behind success text.                      | `rgb(62 190 126 / 0.13)`  | `rgb(23 121 74 / 0.09)`  |
| `--success-line`   | Border for success badges.                     | `rgb(62 190 126 / 0.36)`  | `rgb(23 121 74 / 0.3)`   |
| `--warning`        | Needs you: approval, near a limit.             | `#e7b24e`                 | `#85530a`                |
| `--warning-subtle` | Fill for the approval card and warning badges. | `rgb(231 178 78 / 0.12)`  | `rgb(180 115 12 / 0.11)` |
| `--warning-line`   | Border for warning surfaces.                   | `rgb(231 178 78 / 0.38)`  | `rgb(180 115 12 / 0.38)` |
| `--danger`         | Failed, denied, destructive.                   | `#f58585`                 | `#a92834`                |
| `--danger-subtle`  | Fill for danger badges and buttons.            | `rgb(242 105 105 / 0.13)` | `rgb(184 44 56 / 0.08)`  |
| `--danger-line`    | Border for danger surfaces.                    | `rgb(242 105 105 / 0.4)`  | `rgb(184 44 56 / 0.32)`  |
| `--danger-solid`   | Solid destructive confirm button (white text). | `#c93b45`                 | `#b82c38`                |

#### Provider tints

| Token                  | Role                                      | Dark                      | Light                    |
| ---------------------- | ----------------------------------------- | ------------------------- | ------------------------ |
| `--prov-claude`        | Claude monogram colour (Cl). Clay.        | `#ea966f`                 | `#964016`                |
| `--prov-claude-subtle` | Claude chip fill.                         | `rgb(234 150 111 / 0.14)` | `rgb(200 98 50 / 0.1)`   |
| `--prov-claude-line`   | Claude chip border.                       | `rgb(234 150 111 / 0.34)` | `rgb(200 98 50 / 0.32)`  |
| `--prov-codex`         | Codex monogram colour (Cx). Teal.         | `#52c8d8`                 | `#085c6c`                |
| `--prov-codex-subtle`  | Codex chip fill.                          | `rgb(82 200 216 / 0.13)`  | `rgb(14 140 160 / 0.1)`  |
| `--prov-codex-line`    | Codex chip border.                        | `rgb(82 200 216 / 0.34)`  | `rgb(14 140 160 / 0.32)` |
| `--prov-agy`           | Antigravity monogram colour (Ag). Orchid. | `#bda2ee`                 | `#6a45b4`                |
| `--prov-agy-subtle`    | Antigravity chip fill.                    | `rgb(189 162 238 / 0.14)` | `rgb(120 84 196 / 0.09)` |
| `--prov-agy-line`      | Antigravity chip border.                  | `rgb(189 162 238 / 0.34)` | `rgb(120 84 196 / 0.3)`  |

#### Diff

| Token               | Role                                 | Dark                     | Light                   |
| ------------------- | ------------------------------------ | ------------------------ | ----------------------- |
| `--diff-add-bg`     | Added line.                          | `rgb(62 190 126 / 0.1)`  | `rgb(23 121 74 / 0.08)` |
| `--diff-add-gutter` | Added line number gutter.            | `rgb(62 190 126 / 0.2)`  | `rgb(23 121 74 / 0.12)` |
| `--diff-add-word`   | Changed words inside an added line.  | `rgb(62 190 126 / 0.3)`  | `rgb(23 121 74 / 0.22)` |
| `--diff-add-fg`     | Gutter text on an added line.        | `#62cf93`                | `#0f5e39`               |
| `--diff-del-bg`     | Removed line.                        | `rgb(242 105 105 / 0.1)` | `rgb(184 44 56 / 0.07)` |
| `--diff-del-gutter` | Removed line number gutter.          | `rgb(242 105 105 / 0.2)` | `rgb(184 44 56 / 0.11)` |
| `--diff-del-word`   | Changed words inside a removed line. | `rgb(242 105 105 / 0.3)` | `rgb(184 44 56 / 0.22)` |
| `--diff-del-fg`     | Gutter text on a removed line.       | `#f58585`                | `#961f2c`               |
| `--diff-hunk`       | Hunk header band.                    | `rgb(91 140 255 / 0.1)`  | `rgb(47 99 216 / 0.08)` |

#### Syntax

| Token           | Role               | Dark      | Light     |
| --------------- | ------------------ | --------- | --------- |
| `--syn-keyword` | Keywords.          | `#c9a9f2` | `#7a42b8` |
| `--syn-string`  | Strings.           | `#92d6a2` | `#17794a` |
| `--syn-number`  | Numbers.           | `#e7b24e` | `#8f5a08` |
| `--syn-comment` | Comments (italic). | `#858996` | `#666a75` |
| `--syn-fn`      | Function names.    | `#7fc6f2` | `#0b6a9a` |
| `--syn-type`    | Types.             | `#e9c37e` | `#8a5a00` |
| `--syn-punct`   | Punctuation.       | `#a9adb6` | `#4b4f59` |

#### Meter

| Token           | Role                                                           | Dark      | Light     |
| --------------- | -------------------------------------------------------------- | --------- | --------- |
| `--meter-track` | Empty part of a meter.                                         | `#2b2d32` | `#e0e1e5` |
| `--meter-fill`  | Normal meter fill. Turns warning from 75% and danger from 90%. | `#b8bcc6` | `#565a64` |

### Accent rules

- Azure is the only chromatic colour in the chrome. Primary button, switch on, send, active tab bar, current sidebar item edge, focus ring, running state, selected row, links.
- Solid accent carries white text. The accent in dark is a deeper azure than the link colour so that white text keeps 4.5:1 on hover too.
- Do not use the accent for headings, borders on idle cards, icons at rest or decoration.

### Status rules

- Green, amber and red appear only as a state: passed, needs you, failed. A dot, an icon or a tinted badge, always with a word or an icon shape, never colour alone.
- The approval card is the loudest object in a thread by design: amber hairline, amber tint over the card surface, and the only solid primary button on the screen.

### Provider identity

A chip is a 20 to 22px rounded square with a two letter monogram in the provider colour on its own tint. Sizes: mark only (rows, stacks), mark with label (headers), mark with label and model (composer, cards), large (provider cards). Claude is clay, Codex is teal, Antigravity is orchid. They are desaturated on purpose so three of them side by side stay calm.

### Contrast (WCAG AA)

214 token pairs checked, 0 failing. The script reads `tokens.css`, composites translucent fills over the surface they sit on, and checks text against 4.5:1 and non-text against 3:1. Highlights:

| Pair                                                              | Dark  | Light | Needs |
| ----------------------------------------------------------------- | ----- | ----- | ----- |
| Body text on the canvas (`text` on `bg`)                          | 15.98 | 16.74 | 4.5:1 |
| Body text on a card (`text` on `surface-2`)                       | 14.48 | 17.92 | 4.5:1 |
| Secondary text on a card (`text-2` on `surface-2`)                | 7.49  | 8.20  | 4.5:1 |
| Tertiary text on a card (`text-3` on `surface-2`)                 | 5.69  | 6.20  | 4.5:1 |
| Tertiary text on a selected row (`text-3` on `surface-4`)         | 4.66  | 4.74  | 4.5:1 |
| Links and active icons on a card (`accent-text` on `surface-2`)   | 7.57  | 6.50  | 4.5:1 |
| Text on the primary button (`on-accent` on `accent`)              | 5.53  | 5.39  | 4.5:1 |
| Text on the primary button, hover (`on-accent` on `accent-hover`) | 4.80  | 6.47  | 4.5:1 |
| Success text on a card (`success` on `surface-2`)                 | 8.71  | 6.19  | 4.5:1 |
| Warning text on a card (`warning` on `surface-2`)                 | 8.72  | 6.48  | 4.5:1 |
| Danger text on a card (`danger` on `surface-2`)                   | 6.88  | 6.91  | 4.5:1 |
| Claude monogram on a card (`prov-claude` on `surface-2`)          | 7.29  | 6.90  | 4.5:1 |
| Codex monogram on a card (`prov-codex` on `surface-2`)            | 8.51  | 7.61  | 4.5:1 |
| Antigravity monogram on a card (`prov-agy` on `surface-2`)        | 7.67  | 6.72  | 4.5:1 |
| Code comments on the code well (`syn-comment` on `inset`)         | 5.49  | 4.88  | 4.5:1 |
| Focus ring (non-text, 3:1) (`focus-ring` on `surface-2`)          | 7.57  | 5.39  | 3:1   |
| Input border (non-text, 3:1) (`control-border` on `surface-2`)    | 3.35  | 3.45  | 3:1   |

The same audit was run in the browser against the rendered text of every mockup, in both themes: 0 failing text nodes on workspace (414 checked), team running (244), plan gate (215), final gate (204), settings (324), palette (170), component sheet (276), gallery (32), mobile thread (55) and mobile gate (43).

## 4. Typography

System stacks only. Segoe UI Variable is the Windows 11 default, so the app looks native there and falls back gracefully elsewhere.

| Role                       | Stack                                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------- |
| Sans (`--font-sans`)       | `"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif` |
| Display (`--font-display`) | `"Segoe UI Variable Display", "Segoe UI Variable Text", "Segoe UI", system-ui, ...`                   |
| Mono (`--font-mono`)       | `"Cascadia Code", "Cascadia Mono", ui-monospace, "SF Mono", Consolas, "Liberation Mono", monospace`   |

| Token       | Size   | Line height | Used for                                            |
| ----------- | ------ | ----------- | --------------------------------------------------- |
| `--fs-1`    | 12.5px | 1.3         | Meta, kbd, timestamps, badges, helper text          |
| `--fs-2`    | 13.5px | 1.4         | UI default: buttons, nav, inputs, tool rows         |
| `--fs-3`    | 14.5px | 1.6         | Reading: transcript prose, card bodies, dialog text |
| `--fs-4`    | 16px   | 1.25        | Card and section titles, palette input              |
| `--fs-5`    | 18px   | 1.25        | Dialog and panel titles, large metrics              |
| `--fs-6`    | 22px   | 1.25        | Page titles                                         |
| `--fs-7`    | 28px   | 1.2         | Pairing code, score numerals                        |
| `--fs-code` | 13px   | 1.55        | Monospace: code, ids, paths, commands               |

- Weights are 400, 500 and 600. Headings use the display family, 600, tracking `-0.012em`.
- `font-variant-numeric: tabular-nums` on every number that changes or aligns: timers, quotas, scores, counts, line numbers, diff stats, shortcuts.
- Ligatures are off everywhere. `=>`, `===` and `&&` must read literally in a diff.
- `text-wrap: balance` on headings, `pretty` on paragraphs. Prose is capped at 70ch.
- Sentence case everywhere. No uppercase labels, no letter-spaced captions.
- Antialiased font smoothing on the root.

## 5. Spacing, sizing and hit targets

Four pixel base.

| Token    | Value | Token     | Value |
| -------- | ----- | --------- | ----- |
| `--sp-1` | 2px   | `--sp-7`  | 20px  |
| `--sp-2` | 4px   | `--sp-8`  | 24px  |
| `--sp-3` | 6px   | `--sp-9`  | 32px  |
| `--sp-4` | 8px   | `--sp-10` | 40px  |
| `--sp-5` | 12px  | `--sp-11` | 48px  |
| `--sp-6` | 16px  | `--sp-12` | 64px  |

| Size                     | Value                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------- |
| Control height (desktop) | 32px. Buttons, inputs, pills, icon buttons, sidebar items, tool rows, segmented items. |
| Large control            | 36px. Primary action in a bar.                                                         |
| Touch control            | 44px. Every control on the mobile screens.                                             |
| Row in a dense list      | 32px minimum, 38 to 52px for two line rows.                                            |

Nothing interactive is smaller than 32px on desktop or 44px on touch. Small visuals get a larger hit box (a 18px checkbox sits in a 32px label, a 14px chevron sits in a 32px row). Hit targets of neighbours never overlap.

## 6. Radii

| `--r-xs` | 4px |
| `--r-sm` | 6px |
| `--r-md` | 10px |
| `--r-lg` | 14px |
| `--r-pill` | 999px |

The rule is concentric: outer radius equals inner radius plus padding. A 10px card holds 6px controls with 4px of padding. The segmented control is 8px around 6px items with 2px of padding. The palette and dialog are 14px around 10px rows. One scale is used everywhere, no one-off radii.

## 7. Elevation and layers

Flat surfaces use a hairline, never a shadow. Floating layers use a ring plus a soft shadow tinted by the theme.

| Token               | Dark                                                                                     | Light                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `--shadow-ring`     | `0 0 0 1px var(--line-strong)`                                                           | `0 0 0 1px var(--line-strong)`                                                           |
| `--shadow-pop`      | `0 0 0 1px var(--line-strong), 0 8px 24px rgb(0 0 0 / 0.34), 0 1px 2px rgb(0 0 0 / 0.3)` | `0 0 0 1px var(--line), 0 8px 24px rgb(22 23 26 / 0.12), 0 1px 2px rgb(22 23 26 / 0.08)` |
| `--shadow-dialog`   | `0 0 0 1px var(--line-strong), 0 20px 56px rgb(0 0 0 / 0.5), 0 2px 6px rgb(0 0 0 / 0.3)` | `0 0 0 1px var(--line), 0 20px 56px rgb(22 23 26 / 0.2), 0 2px 6px rgb(22 23 26 / 0.1)`  |
| `--inner-highlight` | `inset 0 1px 0 rgb(255 255 255 / 0.04)`                                                  | `inset 0 1px 0 rgb(255 255 255 / 0.8)`                                                   |
| `--image-outline`   | `rgb(255 255 255 / 0.1)`                                                                 | `rgb(0 0 0 / 0.1)`                                                                       |

Layers: `--z-sticky` 10, `--z-panel` 20, `--z-popover` 40, `--z-dialog` 60, `--z-toast` 80. Nothing else sets a z-index.

## 8. Motion

Motion explains state. If it does not, it is not there.

| Token           | Value                        |
| --------------- | ---------------------------- |
| `--dur-instant` | 80ms                         |
| `--dur-fast`    | 140ms                        |
| `--dur-base`    | 200ms                        |
| `--dur-slow`    | 320ms                        |
| `--ease-out`    | cubic-bezier(0.2, 0, 0, 1)   |
| `--ease-in-out` | cubic-bezier(0.4, 0, 0.2, 1) |
| `--ease-in`     | cubic-bezier(0.4, 0, 1, 1)   |
| `--press-scale` | 0.96                         |

| Motion                                          | What it says                                                |
| ----------------------------------------------- | ----------------------------------------------------------- |
| Equalizer bars (`.eq`)                          | Something is working right now. Three bars, transform only. |
| Progress line on a running command              | The command is live.                                        |
| Blinking caret at the end of live output        | More output may come.                                       |
| Press scale 0.96                                | The button received the click.                              |
| Chevron rotate, switch thumb slide, meter width | A state changed.                                            |
| Skeleton sweep                                  | Content is loading and will be this shape.                  |

Rules: only `transform`, `opacity`, `color`, `background-color`, `border-color`, `width` for meters. Never `transition: all`. Transitions are interruptible CSS transitions, not keyframes. Under `prefers-reduced-motion` durations collapse, bars freeze, the caret and the progress line stop.

## 9. Icons

Inline SVG, 24px grid, 1.5px stroke, round caps and joins, `currentColor`. Sizes 14, 16 and 20px (`.icon--sm`, `.icon`, `.icon--lg`). One family, drawn for this system, no emoji. Icons are always paired with a label or an `aria-label`. The sprite lives in `mock.js` (73 symbols).

## 10. Layout

| Region      | Width                | Notes                                                                |
| ----------- | -------------------- | -------------------------------------------------------------------- |
| Sidebar     | 280px                | Projects with threads, team runs, usage meters pinned at the bottom. |
| Main        | fluid, minimum 640px | Transcript column up to 784px, prose up to 70ch.                     |
| Right panel | 440px                | Diff, files, terminal. Closed with `Ctrl+Shift+D`.                   |
| Top bar     | 44px                 | Thread title, branch, state.                                         |

Each pane scrolls on its own. The composer and the gate bars are pinned to the bottom of their pane. Lists that scroll fade out at the clipped edge so a cut row reads as scroll, not as a bug.

Responsive plan (drawn: 1440px and 390px; the middle step is specified):

- 1100px and up: three panes as drawn.
- 820 to 1099px: sidebar and main; the right panel opens over the main as a sheet.
- Under 820px: one pane at a time, bottom action bars, 44px controls, no shortcut chips. `mobile.html` shows the thread with an approval card and the team final gate.

## 11. Keyboard

Drawn means a shortcut chip is visible in a mockup. Specified means it is part of the system but not yet drawn.

| Keys                         | Action                                                          | Status                   |
| ---------------------------- | --------------------------------------------------------------- | ------------------------ |
| `Ctrl+K`                     | Open the palette                                                | Drawn (sidebar, palette) |
| `Ctrl+N`                     | New thread                                                      | Drawn                    |
| `Ctrl+Shift+N`               | New team run                                                    | Drawn (label)            |
| `Ctrl+,`                     | Settings                                                        | Drawn                    |
| `Ctrl+B`                     | Collapse the sidebar                                            | Drawn (label)            |
| `Ctrl+Shift+D`               | Toggle the diff panel                                           | Drawn (label)            |
| `Enter`                      | Send, or queue while a turn runs                                | Drawn                    |
| `Shift+Enter`                | New line                                                        | Drawn                    |
| `Shift+Tab`                  | Cycle permission mode                                           | Drawn                    |
| `Esc`                        | Stop the running turn, close a dialog or the palette            | Drawn                    |
| `@`, `/`, `Ctrl+V`           | Mention, command, paste image                                   | Drawn (hint row)         |
| `Y`, `A`, `N`                | Allow once, always allow, deny (card focused or composer empty) | Drawn                    |
| `Ctrl+Enter`                 | Approve plan, merge into main, commit                           | Drawn                    |
| `Up`, `Down`, `Enter`, `Tab` | Palette: move, run, next scope                                  | Drawn                    |
| `Ctrl+1` to `Ctrl+3`         | Palette: switch model on the highlighted group                  | Drawn                    |
| `J`, `K`                     | Next and previous file in the diff                              | Specified                |
| `[`, `]`                     | Previous and next hunk                                          | Specified                |
| `Ctrl+Shift+M`               | Message the team                                                | Specified                |

## 12. Component inventory

Every component is on `mockups/components.html` with its states. The class names below are the ones in the CSS.

### Button (`.btn`)

Variants: primary (`--primary`), secondary (default), ghost (`--ghost`), danger (`--danger`, `--danger-solid` for the confirm step). Sizes: default 32, `--lg` 36, `--touch` 44, `--block`.
States: default, hover, pressed (scale 0.96), focus-visible (2px azure ring, 2px offset), disabled (`disabled`, muted fill, no scale), busy (`aria-busy="true"`, spinner, label changes to the verb in progress).
Anatomy: optional leading icon, label, optional `.keys` with one `kbd` per key. One primary button per region.

### Icon button (`.icon-btn`)

32px square, 44px with `--touch`. Variants: plain, `--filled`, `--send` (azure), `--stop` (danger tint). States: default, hover, pressed (`aria-pressed` fills it), expanded (`aria-expanded`), focus, disabled. Always has an `aria-label`.

### Pill and select trigger (`.pill`)

32px, hairline border, transparent. Holds a provider chip, the model in sans, the effort in muted text, a chevron. Variants: `--plan` (azure tint) and `--full` (amber tint) for permission modes that change risk. States: default, hover, open (`aria-expanded`), focus. The permission pill carries a `Shift+Tab` hint. Opens a `.menu`.

### Input, textarea, select (`.input`, `.textarea`, `.field`)

Label above, help below, error below in danger text with an icon. 32px, `--inset` fill, `--control-border` 3:1 border. States: default, hover (border darkens), focus (azure border and ring), invalid (`aria-invalid`), disabled. `--mono` for paths and commands. `.input-wrap` adds a leading icon or trailing shortcut.

### Composer (`.composer`)

One bordered surface: text area, a toolbar, a hint row below. Toolbar: attach, mention, commands, model pill, permission pill, spacer, context size, then Stop and Send. States: idle (Send), focused (azure border and ring), running (Stop appears, Send becomes Queue), with a queued message (strip above, with send now and remove), disabled. Enter sends or queues, Shift+Enter breaks the line.

### Badge (`.badge`)

20px, 4px radius, 12.5px medium. Variants: neutral, accent, success, warning, danger, outline, mono (for branches and ids). Never used as a button.

### Provider badge (`.prov`)

Monogram chip plus optional label and model. Variants: full, `--quiet` (20px chip), `--mark-only`, `--lg` (32px chip, titles), `--stacked` (label over model). `data-p` is `claude`, `codex` or `agy`.

### Card (`.card`)

Hairline border, 10px radius, surface-2. Header (44px) and body optional. `--flat` drops the fill, `--inset` uses the well colour, `--dashed` is for empty or add slots. No shadow.

### Approval card (`.approval`)

Amber hairline, amber tint on surface-2. Header with shield icon, title and a waiting timer. Body: the command in a well, one line of why, the directory and the mode. Actions: Allow once (primary, `Y`), Always allow in this project (`A`), Deny (danger, `N`). Resolved state collapses to one line (`.resolved`): check or cross, verdict, the command, the time. Mobile stacks the actions at 44px.

### Tool call row (`.tool`)

A `details` row, 32px collapsed: icon, verb in medium, target in mono, meta right (lines, matches, +/- stats, elapsed), chevron that rotates 90 degrees. Rows group in `.tools` with a hairline between them. States: collapsed, expanded (snippet in a well), running (equalizer and timer), failed (`data-status="error"`, danger icon and exit code).

### Running command (`.cmdcard`)

Header with the command, a live timer and Stop. A 2px progress line at the top edge, output in a well, a caret at the end. Output colours: success, danger, muted.

### Diff (`.diff`, `.editcard`)

Unified. Columns: old line, new line, sign, code. Added and removed rows tint the whole row and a stronger gutter; changed words get a word highlight. Hunk headers are an azure-tinted band. In the narrow panel long lines wrap, in the transcript they scroll. The file edit card adds a header with path, `+/-` stats, an Applied badge, Open in panel and Revert.

### Meter (`.meter`)

6px track with quarter ticks, fill, a label and a tabular value on top, and the window and reset time below. Normal fill is neutral. From 75% the fill is amber, from 90% red. `role="meter"` with `aria-valuenow`.

### Tabs (`.tabs`, `.tab`)

40px. Selected tab gets text colour and a 2px azure bar on the bottom hairline. Optional count pill. Arrow keys move, Enter or Space selects (to be implemented).

### Sidebar item (`.nav-item`, `.run-item`)

32px thread rows: provider chip, title, trailing state (equalizer for running, amber icon for waiting, relative time otherwise). `aria-current` draws a surface-4 fill and a 2px azure edge. Team runs use a two line `.run-item` with progress and a stack of provider chips. Usage meters live in the sidebar footer.

### Toast (`.toast`)

360px, surface-3, ring and soft shadow. Icon by kind (info, success, warning, danger), title, one line of text, optional actions, dismiss. Warning and danger stay until acted on, info and success time out after 5 seconds. Stack bottom right on desktop, top on mobile.

### Dialog (`.dialog`)

480px, 14px radius, scrim behind. Title, one paragraph, footer with Cancel (ghost, `Esc`) on the left of the confirm button. Destructive confirms use `--danger-solid`. Focus moves in and returns on close.

### Palette (`.palette`)

660px, 14px radius. Search field, scope tabs with counts, grouped results (Threads, Actions, Models), footer with key hints. Rows are 40px: icon or chip, label with the match marked, meta, shortcut. Selected row has the azure tint and border. Matches use `mark`.

### Also in the sheet

Switch (`.switch`, 44 by 32 hit box), checkbox (`.check` in a 32px `.check-hit`), segmented control (`.seg`), stepper (`.stepper-input`), difficulty (`.level`), state label (`.state`), notice (`.notice`), tooltip (`.tip`), empty state (`.empty`), skeleton (`.skeleton`), menu (`.menu`).

### Team components (in `screens.css`)

Task card (`.task`, five statuses by `data-status`), board column (`.col`), agent roster (`.roster`: a one-row strip of 36px `.agent-chip` buttons with a state glyph, expanding to `.agent` rows capped at 32vh), team feed (`.feed-head` heading, then `.feed` with `.fm` messages, with user and system variants), team feed message (`.fm`, with user and system variants), verdict card (`.verdict` with `.score` and `.scorebar`, a marker at the pass score), plan row (`.plan__row`) with assignee select (`.assignee`), dependency graph (`.dag`), gate bar (`.gate`), phase stepper (`.phases`), routing chip (`.rchip`), pairing code (`.pair__code`).

## 13. Screens

| Page                      | What it shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Screenshots                                                         |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `mockups/workspace.html`  | Sidebar with projects, team runs and usage meters. A transcript with a user message, markdown with a code block, collapsed tool calls, an edit with an inline diff, a todo list, a subagent card, a running command with live output and an approval card. Composer with pill, mode pill, queue and stop. Right panel with file list and unified diff. `Ctrl+K` goes to the palette.                                                                                                                                                                                 | `workspace-*.png`, `workspace-top-*.png`, `workspace-mid-dark.png`  |
| `mockups/team.html`       | Run header with goal, status, elapsed and quota use, then three states (tabs in the mock bar, or `#plan`, `#running`, `#final`). Running: board by status, agents with live state (a chip strip, opened with Details), the team conversation under its own Conversation heading, verdict cards. The run header and phase stepper sit at the same position in all three states. Plan gate: tasks with assignee, difficulty, staffing and dependencies, Approve, Edit, Reject with feedback. Final gate: summary, checks, verdict scores, Merge, Open PR, Keep branch. | `team-*.png`, `team-plan-*.png`, `team-final-*.png`                 |
| `mockups/settings.html`   | Provider cards (version, signed in, models, quota windows with resets, lean profile, max sessions), the routing table editor, team defaults, preferences, remote access with a pairing code and paired devices. The section nav follows the scroll.                                                                                                                                                                                                                                                                                                                  | `settings-*.png` and sections                                       |
| `mockups/palette.html`    | `Ctrl+K` over the complete workspace (the same markup as `workspace.html`, inert) with the query `sol`: threads, actions and models, match marks, a selected row.                                                                                                                                                                                                                                                                                                                                                                                                    | `palette-*.png`                                                     |
| `mockups/mobile.html`     | 390px thread with an approval card and composer, and the team final gate. On a wide window both phones show side by side; on a narrow one use the toggle or `#gate`.                                                                                                                                                                                                                                                                                                                                                                                                 | `mobile-*.png` (2x), `mobile-gate-*.png`, `mobile-sidebyside-*.png` |
| `mockups/components.html` | Every component and state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `components-*.png`                                                  |
| `index.html`              | Gallery.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `index-*.png`                                                       |

Screenshots are 1440 by 900 at 1x, except the two phone screens which are 390 by 844 CSS pixels at 2x.

## 14. Accessibility and verification

Checked in Chrome from `file:///`, both themes, for every page:

- Text contrast: 0 failing text nodes (counts in section 3). Non-text contrast for focus rings and input borders is 3:1 or better.
- Hit targets: 0 interactive elements under 32px on desktop pages and 0 under 44px on the mobile pages (the mock bar is excluded; the pressed-state demos on the component sheet apply `scale: 0.96` on purpose, and the 18px native checkbox sits inside a 32px label that is the real target).
- Focus: `:focus-visible` shows a 2px ring with 2px offset on every control; text inputs use a zero offset ring that hugs the border so a scrolling parent never clips it.
- Roles: tabs use `role="tab"` and `aria-selected`; meters use `role="meter"`; switches use `role="switch"` and `aria-checked`; the log uses `role="log"`; approvals and verdicts are labelled groups.
- Motion: respects `prefers-reduced-motion`.
- No network: the network panel for every page lists only the local files.
- Colour is never the only signal: states pair colour with an icon shape or a word.

Not yet covered, to build with the real components: arrow key navigation in tabs, menus and the palette; focus trapping in dialogs; live region announcements for approvals and gates; forced-colors styles.

## 15. Notes for the builder

- The tokens are plain CSS variables and map one to one onto a Tailwind v4 `@theme` block if the app uses it. Keep `data-theme` on `<html>` and persist the choice.
- Use Radix primitives for popover, menu, dialog, tabs and tooltip, and style them with these classes or tokens. Use a real highlighter (Shiki) for code and keep the `--syn-*` colours.
- The sidebar and the icon sprite are copied into each mockup by hand or by `mock.js`. In the app they are components.
- Model names in the mockups (`opus-5.5`, `gpt-6.2-sol`, `gemini-4-neon-high`) are sample data. The product reads them from the CLIs.
- Two decisions to confirm before building: the 280px sidebar and 440px panel widths (resizable in the app), and whether `Ctrl+B` should collapse to an icon rail or to nothing.
