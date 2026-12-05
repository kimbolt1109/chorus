# Chorus design system: Paper, a calm workbench

This is the design direction named "Paper". It is a complete system: tokens, components, five product screens, a mobile layout and a component sheet, all as static HTML and CSS that renders offline in Chrome. Nothing here is app code.

Open `index.html` first. It links every screen with a short rationale. `mockups/components.html` shows every component in every state.

## 1. Intent

Chorus is used in long sessions, often for hours, by someone who is reading diffs, answering approvals and watching several agents at once. The previous tool's UI was clumsy, so the brief for this direction is calm power: quiet surfaces, strong hierarchy, and keyboard-first speed.

Paper treats the screen like a well-set page.

- Light first. Warm off-white surfaces, ink-dark text, soft separators. Dark is a second paper (warm near-black with off-white ink), not an inverted copy.
- Editorial type. A system serif for headings and numerals, a system sans for everything you read or click, a system mono for evidence (code, commands, diffs, logs).
- Generous where you read, dense where you check. Assistant prose is 16px on a 1.68 line with a 720px measure. Diffs and logs are 13px mono on a 1.55 line.
- Ink is the accent. Primary buttons, selection bars, focus rings, switches and checkboxes are all ink. Colour is reserved for two things only: who is speaking (provider) and what needs you (amber). Status colours (green, red) mark outcomes.

### Principles

1. **One primary per view.** The ink button is the single thing the screen wants from you. Everything else is secondary or ghost.
2. **The safe choice comes first.** Approval cards read Allow once, Always allow, Deny. Gates read Approve, Edit, Reject. Merge is primary only on the final gate, and Keep the branch is always one click away.
3. **Colour is never the only signal.** Provider badges carry a glyph and a label. Status carries an icon or a word. A person who cannot tell terracotta from teal still knows who is speaking.
4. **Evidence is never hidden or clipped.** Approval commands wrap instead of scrolling. Coding ligatures are off in every monospaced surface, so `<=` is shown as typed.
5. **Borders are rings, shadows are paper.** Surfaces are separated by a 1px translucent ink ring and, at most, a short warm shadow. Shadows are tinted to the paper, never black.
6. **Motion confirms, it does not decorate.** Press scale, a sliding tab bar, a chevron turn, a toast rising 8px. Nothing loops except live-status indicators, and they stop under reduced motion.
7. **Quiet text, no shouting.** There is no uppercase tracking, no gradient text, no emoji. Section labels are sentence case, 13px, semibold.

### What it deliberately avoids

Glass and blur, gradients of any kind on surfaces, heavy drop shadows, neon glows, purple, text below 13px, cramped controls, decorative status dots, uppercase eyebrow labels, hand-drawn illustrations. The only dots are semantic (a live indicator, a status), and each is paired with text or an icon.

## 2. Files and how to use them

| File                  | Purpose                                                                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokens.css`          | Every colour role (light and dark), type, spacing, radii, elevation, motion, layout, touch density                                                   |
| `components.css`      | Manifest that imports the partials in `components/` in order                                                                                         |
| `components/*.css`    | `base`, `controls`, `badges`, `surfaces`, `shell`, `thread`, `diff`, `team`, `settings`                                                              |
| `paper.js`            | A small script for the mockups: theme (and the theme radio in Settings), tabs, switches, radio groups, steppers, settings scroll-spy                 |
| `icons.svg`           | The icon sprite, 1.5px strokes on a 24px grid                                                                                                        |
| `mockups/`            | `workspace`, `team`, `settings`, `palette`, `mobile`, `components`                                                                                   |
| `mockups/screens.css` | Page compositions that are not reusable components                                                                                                   |
| `mockups/partials/`   | Sidebar and settings navigation, shared by several pages                                                                                             |
| `tools/sync.mjs`      | Authoring aid. Re-inlines `icons.svg` and the partials into each page (run Prettier afterwards). Not a build step: every page is complete without it |
| `screens/`            | Screenshots at 1440x900 (390x844 for mobile), both themes                                                                                            |

Theme: set `data-theme="light"` or `"dark"` on `<html>`. In the mockups `paper.js` reads `?theme=dark`, then `localStorage`, then defaults to light. The product maps its "System" preference onto the same attribute. Touch density: set `data-density="touch"` on `<body>` and every control reaches 44px.

There are no network requests. Fonts are system stacks, icons are an inline sprite, and the only script is `paper.js`.

## 3. Tokens

Everything below is generated from `tokens.css`. Use the token, never the hex.

### 3.1 Colour roles

The same role names exist in both themes. Lines and fills are translucent ink, so they sit correctly on any paper layer.

#### Surfaces

| Token               | Role                                                             | Light                  | Dark                |
| ------------------- | ---------------------------------------------------------------- | ---------------------- | ------------------- |
| `--surface-canvas`  | Main working area, thread, team page                             | `#f6f3ed`              | `#1c1b19`           |
| `--surface-sidebar` | Sidebar and settings navigation; one step darker than the canvas | `#eeeae1`              | `#151412`           |
| `--surface-raised`  | Cards, composer, menus' parents, inputs                          | `#fcfaf6`              | `#252321`           |
| `--surface-sunken`  | Wells: chips, inline code, segmented track, palette footer       | `#efebe2`              | `#171614`           |
| `--surface-code`    | Code blocks, command output, diff body                           | `#f1ede4`              | `#181715`           |
| `--surface-overlay` | Popovers, dialogs, palette, toasts                               | `#fdfbf8`              | `#2a2826`           |
| `--surface-scrim`   | Backdrop behind dialogs and the palette                          | `rgb(38 32 22 / 0.42)` | `rgb(8 7 5 / 0.62)` |

#### Text

| Token              | Role                                                      | Light     | Dark      |
| ------------------ | --------------------------------------------------------- | --------- | --------- |
| `--text-primary`   | Body and headings (AAA on every surface)                  | `#26231f` | `#ece8df` |
| `--text-secondary` | Supporting copy, inactive tabs                            | `#4d473f` | `#cac4b8` |
| `--text-tertiary`  | Meta text, placeholders, timestamps (AA on every surface) | `#675f54` | `#a39c8f` |
| `--text-disabled`  | Disabled controls only (exempt from contrast)             | `#8d8576` | `#766f63` |
| `--text-inverse`   | Text on an ink fill                                       | `#f6f3ed` | `#1c1b19` |

#### Ink and focus

| Token          | Role                                                   | Light     | Dark      |
| -------------- | ------------------------------------------------------ | --------- | --------- |
| `--ink`        | Primary button, selection bar, switch on, checked box  | `#26231f` | `#ece8df` |
| `--ink-hover`  | Primary hover                                          | `#3a352e` | `#ffffff` |
| `--ink-active` | Primary pressed                                        | `#14110e` | `#d4cfc3` |
| `--focus-ring` | 2px outline with 2px offset on every focusable element | `#26231f` | `#ece8df` |

#### Lines and fills

| Token             | Role                                                                 | Light                   | Dark                      |
| ----------------- | -------------------------------------------------------------------- | ----------------------- | ------------------------- |
| `--line-subtle`   | Row separators inside a group                                        | `rgb(70 52 28 / 0.08)`  | `rgb(236 232 223 / 0.07)` |
| `--line`          | Section separators and card rings                                    | `rgb(70 52 28 / 0.14)`  | `rgb(236 232 223 / 0.12)` |
| `--line-strong`   | Stronger rules, dividers inside controls                             | `rgb(70 52 28 / 0.26)`  | `rgb(236 232 223 / 0.22)` |
| `--line-control`  | Borders of inputs, switches and checkboxes (3:1 against the surface) | `#8a8272`               | `#7d7667`                 |
| `--fill-hover`    | Hover background for ghost controls and rows                         | `rgb(70 52 28 / 0.055)` | `rgb(236 232 223 / 0.06)` |
| `--fill-active`   | Pressed background, count pills                                      | `rgb(70 52 28 / 0.095)` | `rgb(236 232 223 / 0.1)`  |
| `--fill-selected` | Current row or option                                                | `rgb(70 52 28 / 0.085)` | `rgb(236 232 223 / 0.09)` |

#### Providers

| Token                     | Role                                  | Light     | Dark      |
| ------------------------- | ------------------------------------- | --------- | --------- |
| `--provider-claude-text`  | Claude text on its soft tint          | `#98481b` | `#eba67e` |
| `--provider-claude-soft`  | Claude badge background               | `#f6e3d6` | `#3a2a20` |
| `--provider-claude-solid` | Claude meter fill and glyph ring      | `#b8602d` | `#d9824f` |
| `--provider-codex-text`   | Codex text on its soft tint           | `#1c6575` | `#7ac3d1` |
| `--provider-codex-soft`   | Codex badge background                | `#d9ecef` | `#1d3338` |
| `--provider-codex-solid`  | Codex meter fill and glyph ring       | `#2a7c8e` | `#4aa3b5` |
| `--provider-agy-text`     | Antigravity text on its soft tint     | `#4a4c9b` | `#a9abe8` |
| `--provider-agy-soft`     | Antigravity badge background          | `#e3e3f5` | `#2a2b45` |
| `--provider-agy-solid`    | Antigravity meter fill and glyph ring | `#5b5eb0` | `#8183d4` |

#### Status

| Token             | Role                                          | Light     | Dark      |
| ----------------- | --------------------------------------------- | --------- | --------- |
| `--success-text`  | Passed, merged, done                          | `#3a6a28` | `#9fd183` |
| `--success-soft`  | Success tint                                  | `#e1edd8` | `#25311f` |
| `--success-solid` | Success icons and dots                        | `#4c8535` | `#6fae55` |
| `--warning-text`  | Needs you, near the cutoff                    | `#835000` | `#ebbf6a` |
| `--warning-soft`  | Warning tint, approval header                 | `#f6e6c5` | `#392d16` |
| `--warning-solid` | Warning icons, approval ring, meter above 80% | `#b57516` | `#d49a2e` |
| `--danger-text`   | Failed, deny, destructive                     | `#a02838` | `#f09aa3` |
| `--danger-soft`   | Danger tint                                   | `#f6dcdd` | `#3b2024` |
| `--danger-solid`  | Danger icons, meter at the cutoff             | `#b83245` | `#de6071` |
| `--info-text`     | Neutral information                           | `#3d4f78` | `#a8b8de` |
| `--info-soft`     | Information tint                              | `#e0e6f2` | `#232a3b` |

#### Meter, diff, syntax

| Token             | Role                        | Light                  | Dark                      |
| ----------------- | --------------------------- | ---------------------- | ------------------------- |
| `--meter-track`   | Empty part of every meter   | `rgb(70 52 28 / 0.12)` | `rgb(236 232 223 / 0.14)` |
| `--meter-fill`    | Neutral meter fill          | `#5d564b`              | `#b5ad9f`                 |
| `--diff-add-bg`   | Added line                  | `#e5efdc`              | `#212d1c`                 |
| `--diff-add-word` | Added words inside a line   | `#c9e0b8`              | `#2f4727`                 |
| `--diff-add-mark` | Plus sign on added lines    | `#3a6a28`              | `#9fd183`                 |
| `--diff-del-bg`   | Removed line                | `#f7e1e0`              | `#35201f`                 |
| `--diff-del-word` | Removed words inside a line | `#efc2c2`              | `#542c2d`                 |
| `--diff-del-mark` | Minus sign on removed lines | `#a02838`              | `#f09aa3`                 |
| `--diff-hunk-bg`  | Hunk header row             | `#e8e4da`              | `#211f1c`                 |
| `--diff-gutter`   | Line numbers                | `#655d51`              | `#a29b8d`                 |
| `--syn-keyword`   | Keywords                    | `#8a3a5e`              | `#e59bb8`                 |
| `--syn-string`    | Strings                     | `#3a6a28`              | `#9fd183`                 |
| `--syn-number`    | Numbers                     | `#8a5400`              | `#e8b565`                 |
| `--syn-function`  | Function names              | `#1f5a88`              | `#8cc0ee`                 |
| `--syn-type`      | Types                       | `#1f6565`              | `#7ccfcf`                 |
| `--syn-property`  | Properties                  | `#5a4a8a`              | `#bfb0ec`                 |
| `--syn-comment`   | Comments (italic)           | `#6b6458`              | `#a09989`                 |

#### Elevation

| Token           | Role                              | Light                                                                                             | Dark                                                                                           |
| --------------- | --------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `--shadow-ring` | 1px ring used instead of a border | `0 0 0 1px rgb(70 52 28 / 0.09)`                                                                  | `0 0 0 1px rgb(236 232 223 / 0.1)`                                                             |
| `--shadow-1`    | Cards and controls                | `0 0 0 1px rgb(70 52 28 / 0.09), 0 1px 2px rgb(70 52 28 / 0.05)`                                  | `0 0 0 1px rgb(236 232 223 / 0.09), 0 1px 2px rgb(0 0 0 / 0.3)`                                |
| `--shadow-2`    | Composer, menus, popovers, toasts | `0 0 0 1px rgb(70 52 28 / 0.1), 0 2px 4px rgb(70 52 28 / 0.05), 0 8px 20px rgb(70 52 28 / 0.08)`  | `0 0 0 1px rgb(236 232 223 / 0.1), 0 2px 4px rgb(0 0 0 / 0.3), 0 8px 20px rgb(0 0 0 / 0.35)`   |
| `--shadow-3`    | Dialogs and the palette           | `0 0 0 1px rgb(70 52 28 / 0.1), 0 4px 8px rgb(70 52 28 / 0.06), 0 24px 48px rgb(70 52 28 / 0.14)` | `0 0 0 1px rgb(236 232 223 / 0.12), 0 4px 8px rgb(0 0 0 / 0.35), 0 24px 48px rgb(0 0 0 / 0.5)` |

### 3.2 Contrast, measured

Ratios computed from the token values above (WCAG relative luminance, translucent colours composited on the canvas). Text must reach 4.5:1 (7:1 for body), non-text 3:1.

| Pair                                             | Used for                          | Light | Dark | Target |
| ------------------------------------------------ | --------------------------------- | ----- | ---- | ------ |
| `text-primary` on `surface-canvas`               | Body on the canvas                | 14.1  | 14.1 | 7      |
| `text-primary` on `surface-sidebar`              | Body in the sidebar               | 13.0  | 15.1 | 7      |
| `text-secondary` on `surface-canvas`             | Supporting text                   | 8.3   | 9.9  | 4.5    |
| `text-tertiary` on `surface-canvas`              | Meta text and placeholders        | 5.7   | 6.3  | 4.5    |
| `text-tertiary` on `surface-sidebar`             | Meta text in the sidebar          | 5.2   | 6.8  | 4.5    |
| `text-tertiary` on `surface-code`                | Meta text on code surfaces        | 5.4   | 6.6  | 4.5    |
| `text-inverse` on `ink`                          | Primary button label              | 14.1  | 14.1 | 4.5    |
| `provider-claude-text` on `provider-claude-soft` | Claude badge                      | 5.1   | 6.7  | 4.5    |
| `provider-codex-text` on `provider-codex-soft`   | Codex badge                       | 5.4   | 6.7  | 4.5    |
| `provider-agy-text` on `provider-agy-soft`       | Antigravity badge                 | 5.9   | 6.3  | 4.5    |
| `success-text` on `success-soft`                 | Success badge                     | 5.3   | 7.8  | 4.5    |
| `warning-text` on `warning-soft`                 | Approval header, warning badge    | 5.5   | 7.8  | 4.5    |
| `danger-text` on `danger-soft`                   | Danger badge                      | 5.7   | 7.0  | 4.5    |
| `text-primary` on `diff-add-bg`                  | Added line                        | 13.2  | 11.8 | 7      |
| `text-primary` on `diff-del-word`                | Removed words                     | 9.8   | 9.7  | 7      |
| `diff-gutter` on `diff-del-bg`                   | Line numbers on a removed line    | 5.2   | 5.5  | 4.5    |
| `syn-comment` on `surface-code`                  | Comments                          | 5.0   | 6.3  | 4.5    |
| `syn-keyword` on `surface-code`                  | Keywords                          | 6.3   | 8.3  | 4.5    |
| `focus-ring` on `surface-canvas`                 | Focus ring (non-text)             | 14.1  | 14.1 | 3      |
| `line-control` on `surface-raised`               | Input border (non-text)           | 3.7   | 3.5  | 3      |
| `meter-fill` on `surface-canvas`                 | Neutral meter fill (non-text)     | 6.5   | 7.7  | 3      |
| `warning-solid` on `surface-canvas`              | Warning meter and icon (non-text) | 3.4   | 6.9  | 3      |

Provider colours are tuned so each text-on-tint pair clears 4.5:1 in both themes. Text is therefore never coloured with a `-solid` token; solids are for bars, rings and icons.

### 3.3 Scales

#### Font families

| Token          | Value                                                                                                 | Use                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `--font-sans`  | `"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif` | Interface and reading text. Segoe UI Variable on Windows 11.                 |
| `--font-serif` | `"Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, Georgia, "Times New Roman", serif` | Headings, thread title, numerals, card titles. Palatino Linotype on Windows. |
| `--font-mono`  | `"Cascadia Code", "Cascadia Mono", Consolas, "SF Mono", Menlo, "Liberation Mono", monospace`          | Code, commands, paths, ids, pairing code. Ligatures are switched off.        |

#### Type scale

| Token          | Value  | Use                                                        |
| -------------- | ------ | ---------------------------------------------------------- |
| `--fs-meta`    | `13px` | Floor. Timestamps, diff and log text, helper text, kbd.    |
| `--fs-ui`      | `14px` | Buttons, menus, rows, inputs on dense screens.             |
| `--fs-body`    | `15px` | Default text, inputs, todo items.                          |
| `--fs-prose`   | `16px` | Assistant and user messages, composer.                     |
| `--fs-lead`    | `18px` | Intro sentences, thread title, card titles.                |
| `--fs-h3`      | `20px` | Section titles inside a page.                              |
| `--fs-h2`      | `24px` | Page sections, score numerals.                             |
| `--fs-h1`      | `32px` | Page titles (team and settings override to 34px and 38px). |
| `--fs-display` | `44px` | Gallery only.                                              |

#### Line height, weight, tracking

| Token                | Value      | Use                        |
| -------------------- | ---------- | -------------------------- |
| `--lh-tight`         | `1.2`      | Headings                   |
| `--lh-ui`            | `1.4`      | Dense rows and helper text |
| `--lh-body`          | `1.6`      | Default                    |
| `--lh-prose`         | `1.68`     | Long reading               |
| `--lh-code`          | `1.55`     | Code, diffs, logs          |
| `--fw-regular`       | `400`      |                            |
| `--fw-medium`        | `500`      |                            |
| `--fw-semibold`      | `600`      |                            |
| `--tracking-heading` | `-0.012em` |                            |
| `--tracking-display` | `-0.02em`  |                            |

#### Spacing, 4px base

| Token        | Value  | Use |
| ------------ | ------ | --- |
| `--space-0`  | `2px`  |     |
| `--space-1`  | `4px`  |     |
| `--space-2`  | `8px`  |     |
| `--space-3`  | `12px` |     |
| `--space-4`  | `16px` |     |
| `--space-5`  | `20px` |     |
| `--space-6`  | `24px` |     |
| `--space-8`  | `32px` |     |
| `--space-10` | `40px` |     |
| `--space-12` | `48px` |     |
| `--space-16` | `64px` |     |
| `--space-20` | `80px` |     |

#### Radii

| Token           | Value   | Use                                              |
| --------------- | ------- | ------------------------------------------------ |
| `--radius-xs`   | `4px`   | Diff status letters, inline code in feeds        |
| `--radius-sm`   | `6px`   | Chips, kbd, glyph squares                        |
| `--radius-md`   | `8px`   | Buttons, inputs, rows, menu items                |
| `--radius-lg`   | `12px`  | Cards, code blocks, approvals                    |
| `--radius-xl`   | `16px`  | Dialogs, composer, palette, settings cards       |
| `--radius-pill` | `999px` | Pills, badges, provider badges, meters, switches |

#### Control sizes and layout

| Token            | Value   | Use                                                         |
| ---------------- | ------- | ----------------------------------------------------------- |
| `--control-h`    | `36px`  | Default button and input height                             |
| `--control-h-sm` | `32px`  | Rows, pills, icon buttons, compact buttons (the 32px floor) |
| `--control-h-lg` | `44px`  | Gate buttons and mobile primary actions                     |
| `--hit-min`      | `32px`  | Minimum interactive size                                    |
| `--sidebar-w`    | `288px` |                                                             |
| `--panel-w`      | `500px` |                                                             |
| `--reading-w`    | `720px` |                                                             |
| `--topbar-h`     | `56px`  |                                                             |

#### Motion

| Token           | Value                            | Use                                                             |
| --------------- | -------------------------------- | --------------------------------------------------------------- |
| `--dur-instant` | `80ms`                           | Menu item hover                                                 |
| `--dur-fast`    | `140ms`                          | Hover, press, colour changes                                    |
| `--dur-base`    | `200ms`                          | Tab bar, switch, chevrons, theme icon                           |
| `--dur-slow`    | `320ms`                          | Dialogs, toasts, meters filling                                 |
| `--ease-out`    | `cubic-bezier(0.2, 0, 0, 1)`     | Default for state changes                                       |
| `--ease-soft`   | `cubic-bezier(0.16, 1, 0.3, 1)`  | Entrances and anything with a little overshoot-free spring feel |
| `--ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` |                                                                 |
| `--press-scale` | `0.97`                           | Applied to buttons, icon buttons and pills on :active           |

#### Stacking

| Token         | Value | Use |
| ------------- | ----- | --- |
| `--z-sticky`  | `10`  |     |
| `--z-popover` | `40`  |     |
| `--z-dialog`  | `60`  |     |
| `--z-toast`   | `80`  |     |

#### Density

`[data-density="touch"]` on `<body>` raises `--control-h` and `--control-h-sm` to 44px, `--control-h-lg` to 52px and `--hit-min` to 44px, and steps the UI, body and prose sizes up by one point.

#### Radius rule

Controls are 8px, cards 12px, dialogs and the composer 16px, chips, badges, meters and switches fully round. A control sitting 4px inside a 12px card stays concentric (12 = 8 + 4).

#### Shadow rule

Separation comes first from a ring (`--shadow-ring`, a 1px translucent ink outline). `--shadow-1` adds a 1px lift, `--shadow-2` is for things that float over content (composer, menus, toasts), `--shadow-3` for modal surfaces. All are tinted warm in light and black-based only in dark.

## 4. Typography

| Role       | Family | Size and line                           | Weight           | Used for                           |
| ---------- | ------ | --------------------------------------- | ---------------- | ---------------------------------- |
| Display    | serif  | 44 to 56 / 1.0 to 1.2, tracking -0.02em | 500              | Gallery and component sheet titles |
| Page title | serif  | 34 to 38 / 1.2                          | 500              | Team run and Settings titles       |
| Section    | serif  | 24 / 1.2                                | 500              | Section headings                   |
| Card title | serif  | 18 to 20 / 1.2                          | 500              | Provider names, panel titles       |
| Prose      | sans   | 16 / 1.68                               | 400              | Assistant and user messages        |
| Body       | sans   | 15 / 1.6                                | 400              | Default text                       |
| UI         | sans   | 14 / 1.4                                | 500 for controls | Buttons, rows, menus               |
| Meta       | sans   | 13 / 1.4                                | 400 to 600       | Timestamps, helper text, kbd       |
| Code       | mono   | 13 / 1.55                               | 400              | Code blocks, diffs, logs, commands |
| Numerals   | serif  | 20 to 32, tabular                       | 400              | Elapsed time, scores, stats        |

Rules: `text-wrap: balance` on headings, `pretty` on paragraphs. Dynamic numbers use `tabular-nums`. Font smoothing is `antialiased`. Italic is used only for comments in code and for the collapsed "Thought for 14 seconds" row.

## 5. Layout

- Desktop shell: 288px sidebar, fluid main, optional 500px right panel (diff, files, terminal). At 1440px the thread column is about 640px, which keeps the reading measure near 70 characters.
- Transcript: centred column, 720px maximum, 24px side padding. Composer docks to the bottom with the same width.
- Top bar: 56px (60px on touch), serif title, branch chip, icon actions on the right.
- Pages that scroll (team, settings) use a 1120px and 880px maximum content width with a 32px gutter.
- Mobile: a single 390px column. The sidebar becomes a drawer behind the menu button. The composer and gate actions are docked at the bottom.

## 6. Component inventory

Class names are the real ones in `components/`. "States" lists everything that is designed; anything marked live is driven by CSS and can be tried in `mockups/components.html`.

### Button `.btn`

- Variants: `btn-primary` (ink), `btn-secondary` (raised with ring), `btn-ghost`, `btn-danger` (ghost with danger text), `btn-danger-solid`, `btn-split` (primary action plus a caret).
- Sizes: `btn-sm` 32px, default 36px, `btn-lg` 44px, `btn-block` for full width.
- States: default, hover (colour shift, secondary gains a ring), pressed (scale 0.97), focus-visible (2px ink ring, 2px offset), disabled (muted text, no shadow, no press), loading (`is-loading` shows a ring spinner and blocks pointer events).
- Rules: one primary per view. Labels are verbs. Keyboard hints sit inside the button as `kbd` (approval card).

### Icon button `.icon-btn`

- Sizes: 32px default, `icon-btn-md` 36px, `icon-btn-lg` 44px. `icon-btn-compact` is a 20px glyph with a 32px hit area for remove buttons inside chips.
- Variants: ghost (default), `icon-btn-solid` (ink: send, stop).
- States: default, hover, pressed (`aria-pressed="true"` keeps a selected fill), focus, disabled. Every icon button has an `aria-label`.

### Pill and select `.pill`

- A fully round control that opens a list: model, effort, permission mode, scope. Contains an optional glyph, a label, a muted meta word and a chevron.
- Variants: default (raised), `pill-flat`, `pill-warn` (for Full access).
- States: default, hover, pressed, expanded (`aria-expanded="true"` fills it), focus.
- In the composer the pills sit on a sunken well so they read as settings, not actions. The mode pill shows the Shift+Tab hint as keys.

### Input `.input`, `.textarea`, `.select`

- Label above, help text or error below. A placeholder is never the label.
- 36px high, 1px border at `--line-control` (3:1 against the surface), radius 8px. Monospace variant `input-mono` for paths and commands. Leading icon variant `input-wrap`.
- States: default, hover (border darkens), focus (border to ink plus the ring), invalid (`is-invalid`, danger border and an icon plus text error), disabled.
- Related: `.switch` (44x26 with a 52x36 hit area, `role="switch"`), `.check`, `.segmented` (`role="radiogroup"`), `.stepper`, `.range`.

### Composer `.composer`

- Anatomy: attachment chips (optional), a growing textarea, then a bar with attach, model pill, mode pill, a flexible gap, context meter and the send or stop button. A status line above it explains why it is blocked, and a hint line below teaches `@` for files and models, `/` for commands, Enter to send or queue and Esc to interrupt.
- States: idle (send is ink), working (send becomes Stop, new text queues), blocked on approval (amber status line, queue count), focused (1.5px ink ring), with attachments.
- Keyboard: Enter sends (or Ctrl+Enter, per preference), Shift+Enter newline, Shift+Tab cycles the permission mode.

### Badge `.badge`

- Neutral, `success`, `warning`, `danger`, `info`, `ink`, `outline`. 24px high, fully round, 13px medium. A badge that carries meaning has an icon or a word that stands alone.

### Provider badge `.pbadge`, glyph `.pglyph`, bar `.pbar`

- Identity is a lettered square glyph (C for Claude, X for Codex, A for Antigravity), a label and a soft tint. These are placeholders for real marks; the system works with any single glyph.
- `data-provider="claude|codex|agy"` on any ancestor sets `--p-text`, `--p-soft` and `--p-solid`, so meters, bars and glyphs inherit the colour.
- Sizes: 20px glyph (rows), 32px (`pglyph-lg`, settings), full badge 26px with model name.
- Rule: provider colour never carries meaning alone, and never sets text colour on a surface other than its own tint.

### Card `.card`

- Raised (ring plus `--shadow-1`), `card-flat` (ring only), `card-sunken`, `card-interactive` (hover lifts 1px), with header, title and footer parts. Cards are used when elevation tells you something (a decision, a task, a provider). Grouped lists use rules and space instead.

### Approval card `.approval`

- Anatomy: amber header with the question and the mode, a body with the exact command in mono (it wraps, never scrolls) and context chips (folder, branch), then actions: Allow once (ink), Always allow (secondary, with a split caret for the rule), Deny (ghost danger). Keys Y, A and N are shown inside the buttons.
- States: pending (amber ring, floats slightly), resolved (`is-resolved`, green header with the outcome and the time), expired or dismissed use the neutral header. On touch the actions stack, Allow once full width.
- The same card pattern is reused for plan approval and final approval, with different verbs.

### Tool-call row `.tool`

- A `<details>` element. Collapsed it is one 32px line: icon, verb, path or query chip, a meta word (lines, matches, exit code), and a chevron.
- States: collapsed, expanded (output in a sunken mono well), running (spinner and elapsed time), failed (danger icon and verb with the exit code), hover.
- Related thread blocks: `.cmd` (running command with live output and Stop), `.edit` (file edit with an inline diff), `.todo` (plan with done, active and pending items), `.subagent` (provider-barred card with live steps).

### Diff `.diff`

- Unified hunks with old and new line numbers, a sign column, word-level `ins` and `del` marks, hunk header rows, and an anchored note (`diff-note`) for reviewer or agent comments.
- Variants: panel (`diff-wrap`, wraps long lines), inline in the thread (`diff-compact`, one gutter), and the file list above it (`file-row` with status letter and +/- counts).
- States: expanded or collapsed file, current file row, wrapped or scrolling lines. Text on changed lines is `--text-primary` on a tint, 7:1 or better.

### Meter `.meter`

- A 6px (4px thin, 8px large) rounded track. The fill takes the provider colour; at 80% and above (`data-level="high"`) it turns amber, at the cutoff (`data-level="full"`) red. `meter-cutoff` draws a tick at `--cutoff` (default 85%).
- Always paired with a number and, for quota windows, a reset time ("Resets Monday 09:00, in 2d 14h"). Has `role="meter"` with a label and values.

### Tabs `.tabs`

- 40px high, sentence-case labels, an ink bar that slides in under the selected tab, and an optional count pill. Arrow keys move between tabs (`paper.js` implements the pattern).
- States: default, hover, selected, focus.

### Sidebar item `.nav-item`

- 32px row with a leading glyph or icon, a truncating label and a trailing status (time, spinner, amber badge, count). Thread rows lead with the provider glyph.
- States: default, hover, current (`aria-current="page"`: selected fill plus a 3px ink bar), expanded (chevron turns), running (spinner), needs approval (amber shield badge).
- Sections: Projects (collapsible, threads indented under a hairline), Team runs, and at the foot the subscription usage meters and settings.

### Toast `.toast`

- Overlay surface with a status icon, title, one line of body, optional actions and a dismiss button. Rises 8px on entry. Bottom right, `role="status"` (or `alert` for errors).
- Variants: success, warning, danger. They are for transient news only. Anything blocking is a dialog or an inline card.

### Dialog `.dialog`

- Centred on a scrim, 16px radius, serif title, secondary body, footer with Cancel (ghost) then the primary. Esc closes it. Enters with a 0.97 scale and a 6px rise.

### Palette `.palette`

- Ctrl+K. A 60px input, scope segmented control (All, Threads, Actions, Models), grouped results with 44px rows, an underline (not a highlight) on matched letters, trailing meta or key hints, and a footer that teaches the keys.
- States: empty query (recents), typing, selected row (selected fill plus ink bar), no results (empty-state pattern), scope filtered.

### Also in the system

`kbd`, `callout` (info, warning, danger, success), `menu` and `tooltip`, `skeleton` (shimmer), `empty` state, `status` (spinner or icon plus word), `difficulty` gauge, `chip` (mono path, branch, id), `score`, team parts (`task-card`, `lane`, `agent-row`, `feed`, `verdict`, `issue`, `gate-bar`, `gate-card`, `plan-task`), settings parts (`provider-card`, `route-row`, `route-chip`, `pair-code`, `device-row`).

## 7. Screens

| Screen          | File                      | What it proves                                                                                                                            |
| --------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Gallery         | `index.html`              | Rationale for each screen, theme-aware thumbnails                                                                                         |
| Workspace       | `mockups/workspace.html`  | The whole thread loop: transcript, tools, edit, live command, todo, approval, subagent, composer, diff panel                              |
| Team run        | `mockups/team.html`       | Plan gate, running board with roster, conversation and verdicts, final gate. Phases switch with the tabs or `#plan`, `#running`, `#final` |
| Settings        | `mockups/settings.html`   | Preferences, provider cards with quota windows, routing table editor, remote pairing                                                      |
| Palette         | `mockups/palette.html`    | Ctrl+K over the workspace with grouped results                                                                                            |
| Mobile          | `mockups/mobile.html`     | A 390px thread with an approval, and the team final gate. Open `#screen-team` for the second screen on a phone                            |
| Component sheet | `mockups/components.html` | Every component in every state                                                                                                            |

## 8. Interaction

| Key                | Action                                                                     |
| ------------------ | -------------------------------------------------------------------------- |
| Ctrl+K             | Command palette                                                            |
| Shift+Tab          | Cycle permission mode in the composer                                      |
| Enter, Shift+Enter | Send or queue, newline (inverted if the Send key preference is Ctrl+Enter) |
| Esc                | Interrupt the running turn, or close the open layer                        |
| Y, A, N            | Allow once, Always allow, Deny while an approval card has focus            |
| Ctrl+Shift+R       | Review the current changes with another provider                           |
| Arrow keys         | Move through tabs, palette results and menus                               |

- Focus: every interactive element shows a 2px ink ring with a 2px offset (inputs use an inside ring). Order follows reading order. In the product, dialogs and the palette trap focus (the static mockups do not implement this).
- Hit targets: 32px minimum on desktop, 44px on touch. Smaller visual controls (switch, compact remove button) extend their hit area with a pseudo-element.
- Motion: only transform, opacity, colour and shadow animate; `transition: all` is never used. Press scale is 0.97 (never below 0.95). Under `prefers-reduced-motion` all durations collapse and loops stop.
- Live regions: the transcript and the team feed are `role="log"`; toasts are `role="status"` or `alert`.

## 9. Accessibility checks that were run

Verified in Chrome against the real pages, in both themes, with a script that walks every text node and interactive element:

- Contrast of every visible text node (computed colour over the composited background): no text below 4.5:1 (3:1 for large text) on the workspace, team (all three phases), settings, palette, mobile (both screens) and the component sheet. Disabled controls are exempt by WCAG and were excluded.
- No text below 13px in computed style.
- No horizontal page overflow and no clipped text outside designed scroll areas.
- Hit targets: nothing below 32px on desktop and nothing below 44px in the touch layout. The switch (26px track, 36px hit area), the checkbox and compact remove buttons (20px, 32px hit area) extend through pseudo-elements, which the script cannot measure, so those were checked by reading the CSS.
- No network requests (checked on every page).

Not verified: Firefox and Safari rendering (Chrome only), a real screen reader, forced-colors mode, and print.

## 10. Decisions and open questions for whoever chooses

1. **Light is the default.** The mockups do not follow the OS. The product should treat the "System" preference as the default and map it to the attribute. Light remains the design reference.
2. **Serif relies on the platform.** On Windows 11 the heading stack resolves to Palatino Linotype (Georgia next). It looks right but is not a custom face. If a licensed face is wanted later, only `--font-serif` changes.
3. **Provider marks are letters.** C, X and A are placeholders chosen to stay clear of logos. Real glyphs would replace the text inside `.pglyph` and nothing else.
4. **Approval keys.** Y, A and N should act only while an approval card has focus or the composer is empty, so they cannot collide with typing. This needs confirming against the real focus model.
5. **Panel width is fixed in the mockup.** The 500px right panel is meant to be resizable; wrapping is the default in the panel and a toggle switches to scrolling.
6. **Ink buttons.** Primary buttons are ink instead of a brand colour. That makes the product calm and consistent in both themes, at the cost of a less recognisable "brand" colour. Provider colours are the only chroma on most screens.
7. **Team page density.** The running phase puts board, reviews, roster and conversation on one scrolling page. On screens under 1280px wide the two-column lower half should stack; this was not designed in the mockups.
