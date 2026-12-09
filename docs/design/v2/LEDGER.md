# Uriel v2 ledger

Every size, radius, gap, layer and duration the UI may use. Source: the owner's Trim design rules,
adapted (design spec 7.6), measured from `prototype/`. A value that is not here is a spec change:
change this file first, then `tokens.css`, then the build. "Close" is a defect.

## Legal sets

| Kind          | Values                                                                            |
| ------------- | --------------------------------------------------------------------------------- |
| Spacing (px)  | 0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 56, 96                 |
| Radius (px)   | 999 (pill), 14 (control), 20 (card), 32 (sheet), 10 (small); `kbd` 6; circles 50% |
| Type size     | 12, 13, 14, 15, 16, 17, 19, 22, 34                                                |
| Line height   | 16, 18, 20, 22, 24, 28, 40                                                        |
| Weight        | 400 body, 500 hints and code, 600 metadata, 700 buttons and labels, 800 titles    |
| Tracking      | -0.03em display, -0.02em brand, -0.01em titles, 0 elsewhere                       |
| Icon (px)     | 14 (inside a 24 voice), 16, 20; stroke 1.9, round caps and joins, no fill         |
| Voice mark    | 18 (inside a chip), 24 (rows), 32 (lists)                                         |
| Uriel mark    | 16 (inline), 28 (brand)                                                           |
| Layer (z)     | 5 sticky, 20 dock, 50 menu and popover, 90 scrim, 100 sheet, 120 toast            |
| Duration (ms) | 150 press, 200 hover and fade, 250 sheet, 900 the mark speaking                   |
| Breakpoints   | 1280, 1023, 767; review at 390                                                    |

## Type roles

| Token            | Value     | Used for                                     |
| ---------------- | --------- | -------------------------------------------- |
| `--text-display` | 800 34/40 | Today's question                             |
| `--text-title-2` | 800 22/28 | Thread, team and council titles; sheets      |
| `--text-title-3` | 800 17/24 | Section heads, card heads, timer times       |
| `--text-prose`   | 400 16/24 | What an agent wrote, at most 65 characters   |
| `--text-body`    | 400 15/22 | Default text, the owner's messages           |
| `--text-small`   | 600 14/20 | Rows, work log, pickers                      |
| `--text-caption` | 600 13/18 | Chips, ages, limits                          |
| `--text-eyebrow` | 700 12/16 | Project names in the rail                    |
| `--text-code`    | 500 13/20 | Code, commands, paths, branches (Geist Mono) |

Item titles and button labels are 700 15/22. Hints and placeholders are 500. Sentence case
everywhere. Numbers are tabular and use commas.

## Control heights

| Height | Owns it                                                                                  |
| ------ | ---------------------------------------------------------------------------------------- |
| 20     | Count badge                                                                              |
| 28     | Chip; small icon button in a rail label                                                  |
| 32     | Picker pill in a composer                                                                |
| 36     | Icon button (44 target through a 4 px outset); work-log line; step row; next-step button |
| 40     | Rail row; search; small button (`mini`)                                                  |
| 44     | Button                                                                                   |
| 48     | Composer input, minimum                                                                  |
| 52     | Brand row; top bar                                                                       |
| 64     | List item in a card, minimum                                                             |

## Frame

| Part              | Value                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| Window padding    | 12 all round; 16 between the rail and the main column                                                               |
| Rail              | 288 wide, a card (surface, radius 20, raised), inner padding 8                                                      |
| Reading column    | 720 wide, centred in the main column (thread head, transcript, dock, composer)                                      |
| Today             | 680 column + 40 gap + 320 rail, centred; 96 bottom padding                                                          |
| Top bar           | 52 high; search 320 x 40 pill                                                                                       |
| Data pages        | Usage, Timers, Settings: 1000 wide centred, padding 12 8 96; Timers 1fr + 440 form; Settings 224 nav + 24 + section |
| At 1023 and below | The rail becomes a sheet from the left; one column; the 320 rail goes under                                         |

## Recipes

| Part                 | Recipe                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Card                 | `--surface`, radius 20, `--shadow-raised`, no border                                                                                                                                                                                                                                                                                              |
| Floating card        | as Card with `--shadow-float` (the needs-you dock, hover cards)                                                                                                                                                                                                                                                                                   |
| Sheet, menu          | radius 32 / 14, `--shadow-sheet`; scrim `--scrim`; no blur anywhere                                                                                                                                                                                                                                                                               |
| Rail row             | 40 high, radius 14, 10 gap, padding 0 10; hover `--blue-tint`; current `--blue-tint-2` + `--blue-ink` 700                                                                                                                                                                                                                                         |
| Primary button       | `--blue` on `--on-blue`, pill, 700 15/22, padding 0 18; hover `--blue-press`; press scale 0.97                                                                                                                                                                                                                                                    |
| Secondary button     | `--surface`, inset hairline `--line`, pill; hover `--blue-tint`                                                                                                                                                                                                                                                                                   |
| Quiet button         | `--blue-ink`, padding 0 12; hover `--blue-tint`                                                                                                                                                                                                                                                                                                   |
| Chip                 | 28 high, pill, `--paper-2` + `--ink-2`, 600 13/18; blue, warning and green variants use their tint + ink                                                                                                                                                                                                                                          |
| Picker pill          | 32 high, pill, `--surface`, inset hairline, 600 14/20, chevron 16                                                                                                                                                                                                                                                                                 |
| Owner's message      | right aligned, at most 80% wide, `--paper-2`, radius 20, padding 12 16                                                                                                                                                                                                                                                                            |
| Agent's turn         | no box: voice mark 24 + name 700 13/18 `--ink-3`, then prose                                                                                                                                                                                                                                                                                      |
| Work-log line        | 36 high, radius 14, 600 14/20 `--ink-2`, outdented 10; hover `--blue-tint`                                                                                                                                                                                                                                                                        |
| Steps well           | `--paper-2`, radius 14, padding 6; step row 36 high, radius 10                                                                                                                                                                                                                                                                                    |
| Needs-you dock       | floating card, padding 16 18, 12 gap; warning dot 8; buttons `mini`                                                                                                                                                                                                                                                                               |
| Composer             | card, padding 14 12 12 18; input 400 16/24; one row of pickers, then Send                                                                                                                                                                                                                                                                         |
| List item            | grid `auto 1fr auto`, 12 gap, padding 10 18, hairline between items                                                                                                                                                                                                                                                                               |
| Limit line           | label 600 13/18, percent 700; track 4 high `--surface-3`; fill `--blue`, or `--warning` near the cutoff                                                                                                                                                                                                                                           |
| Timer ring           | 44 box, stroke 5, track `--surface-3`, arc `--blue`, round cap, starts at 12 o'clock                                                                                                                                                                                                                                                              |
| Chip, failed         | `chip--bad`: `--red-tint` + `--red`, 700; for failed deliveries and rejected tokens                                                                                                                                                                                                                                                               |
| Chip row             | `chips`: wrapping flex, 8 gap, centred; holds chips and small controls                                                                                                                                                                                                                                                                            |
| Seat toggle          | `chip chip--toggle`, `aria-pressed`: off `--paper-2`, on `--blue` + `--on-blue` 700; hover `--blue-tint`, on hover `--blue-press`; press scale 0.97                                                                                                                                                                                               |
| Status glyph         | `voice--ok`, `voice--bad`, `voice--warn`: 24 circle in `--green-tint`, `--red-tint` or `--warning-tint` with a 14 icon                                                                                                                                                                                                                            |
| Status dot           | `dot` 8; `dot--ok` `--green` (connected), `dot--off` `--ink-4` (not connected), default `--warning`                                                                                                                                                                                                                                               |
| Icon button, current | `aria-current="page"`: `--blue-tint-2` + `--blue-ink` (the rail foot marks Timers, Usage, Settings)                                                                                                                                                                                                                                               |
| Segmented, fill      | `seg--fill`: the row is flex and each item takes an equal share (sheet and form choices)                                                                                                                                                                                                                                                          |
| Input                | 48 high, `--paper-2`, radius 14, no border, padding 12 16, 400 16/24; placeholder 500; hover `--surface-3`; `input--area` min 96; `input--short` 120 wide, centred                                                                                                                                                                                |
| Field                | `field`: label 700 13/18 `--ink-2`, 8 gap, then control, then hint 500 13/18 `--ink-3`                                                                                                                                                                                                                                                            |
| Pick                 | selectable row: 44 high, radius 14, padding 0 10, 10 gap; hover `--blue-tint`, press `--blue-tint-2`, checked `--blue-tint`; title 700 14/20, sub 500 13/18 `--ink-3`, state 600 13/18 at the end; disabled shows the reason in its sub and no hover                                                                                              |
| Check                | 20 box, radius 6 (like `kbd`), inset 2 `--line-2`; checked `--blue` with a 14 `--on-blue` tick; `check--radio` is a circle                                                                                                                                                                                                                        |
| Sheet size           | scrim z 90, sheet z 100, 560 wide, padding 24, 20 gap, radius 32, `--shadow-sheet`, slides up 8 in 250 ms; Esc and the scrim close it; foot buttons right aligned                                                                                                                                                                                 |
| Well                 | `--paper-2`, radius 14, padding 14, 6 gap; holds a dissent, a result list or a needs-you item in the orb panel                                                                                                                                                                                                                                    |
| Bullets              | `bullets`: 20 left padding, 6 gap, body text                                                                                                                                                                                                                                                                                                      |
| Item, wrapping       | `item__sub--wrap`: the sub line wraps instead of cutting; an `item` inside a `block` drops its side padding                                                                                                                                                                                                                                       |
| Stages               | one chip per phase in a row with 16 chevrons between: done `chip--ok` with a 16 tick, current `chip--blue` with the speaking mark, pending plain                                                                                                                                                                                                  |
| Seats                | one card, 5 equal cells, hairline between, padding 16 0 (cell 0 16): voice 32 + role 700 13/18 `--ink-3`, model 700 14/20, status chip below; working shows the speaking mark 16                                                                                                                                                                  |
| Decision             | card, padding 24, two columns 1.4fr and 1fr, 28 gap; recommendation `--text-title-3`; side column holds the dissent well, open questions and next steps; actions are 44 buttons                                                                                                                                                                   |
| Answer               | card, padding 20, 12 gap: voice 24 + letter `--ink-3` + model 700 15/22, position, bullets, chips, then quiet 36 buttons pinned to the bottom (outdent 12); three across at 16 gap                                                                                                                                                                |
| Timer item           | grid 44 + 1fr, 14 gap, padding 14 0 (inside a block); top row 36 high: time `--text-title-3`, state chip, then `Send now` secondary 36 and `Cancel` quiet 36 (`Retry` for failed); message 700 15/22; per-target results in the steps well                                                                                                        |
| Timer ring states    | `ringbox` 44 with a 16 icon: scheduled arc `--blue` = share of the wait already passed; partly sent full `--warning` + alert; failed full `--red` + cross; sent full `--green` + tick; cancelled track only                                                                                                                                       |
| Orb                  | 64 round button, `--surface`, `--shadow-float`, hover `--surface-3`, press scale 0.97; ring 56 box inset 4, stroke 5, arc `--blue`; mark 28 centred; 12 `--warning` dot at top 0 right 0 with a 2 `--surface` outline; no ring when nothing is scheduled                                                                                          |
| Orb panel            | 360 wide card, `--shadow-float`, padding 16, 12 gap: head (mark 28, title, close icon button), Upcoming (two Timer rows from Today), Quick timer (input, two picker pills, Set 40), Needs you (wells with the dock's ask, why and `mini` buttons)                                                                                                 |
| Review stage         | prototype only: `--paper-2` well, radius 20, padding 28 32, 240 column then the panel, 40 gap                                                                                                                                                                                                                                                     |
| Fact row             | `fact`: 168 label column + value, 44 high, hairline above, 600 14/20; label `--ink-3`; code 500 13/20                                                                                                                                                                                                                                             |
| Callout              | warning sentence: `--warning-tint`, radius 14, padding 12 14, 10 gap, 16 alert icon in `--warning`, 600 14/20                                                                                                                                                                                                                                     |
| Provider card        | card, padding 20 20 8: head (voice 32, name 700 15/22, version 500 13/18, state chip + one button), fact rows, then `Saved backends` row (52 high, 700 13/18)                                                                                                                                                                                     |
| Backend row          | grid 24 voice (custom) + 1fr + tools, padding 14 0, hairline above: name 700 15/22 (+ `chip--blue` In use everywhere), edit, clone and delete icon buttons; chips for model, host, masked token + reveal icon button, context, option; last line: test result chip + age left, `Test connection` quiet 36 and `Use everywhere` secondary 36 right |
| Group card           | card, padding 20 20 8: head (title 800 17/24, Default `chip--blue`, readiness chips, Edit, icon buttons), rules sentence 500 14/20, member rows                                                                                                                                                                                                   |
| Member row           | grid 24 voice + 1fr + strength picker pill, padding 14 0, hairline above: name 700 15/22, detail 500 13/18, five seat toggles 6 gap below                                                                                                                                                                                                         |
| Scorecard            | card block; 52 high rows on one grid (1fr 56 120 72 56 88, 12 gap); head row 40, eyebrow `--ink-3`; model = voice 24 + name 700 + provider 500 13/18; first pass = percent 700 + 4 high bar; strength chip at the right                                                                                                                           |
| Focus                | 2 px `--focus`, offset 2                                                                                                                                                                                                                                                                                                                          |

## The logo

The Flame (chosen by the owner on 2026-12-09). Source: `apps/web/public/uriel.svg`, viewBox 100:
tile radius 23, navy `#1B2742` to `#0E1526` top to bottom, a `#2F6FD0` glow at 55% from the
bottom centre (radius 62%); flame `#EE9C34` to `#FFEAA8` bottom to top; core `#B9D1FF` to
`#FFFFFF`. At 32 px and below the flame is scaled 1.14 about (50, 49.5). In the app it is
`UrielMark` (28 in the brand row); outside it, `pnpm run icons` renders every PNG and the ICO from
`uriel.svg` and `uriel-maskable.svg` (flame at 0.78, edge to edge). No shadow, no outline.

## The mark

7×7 dot-character archangel halo emblem inside a 24 box circular gradient disc (`#2358A6` to
`#6093E8`), with `#FFD98A` body dots and `#FFFFFF` halo/eye accent dots (the logo's gold and
core). Behaviours: `idle` (still),
`thinking` (gentle breath and eye blink), `speaking` (900 ms staggered dot cadence), `needs_you`
(accent pulse + notification pip at `(6, 0)`), `done` (single settle), and `error`. Reduced motion:
still.

## Voices

| Voice          | Gradient (135 degrees) | Dot character (7×7)              |
| -------------- | ---------------------- | -------------------------------- |
| Claude         | `#f08a63` to `#f8c1a8` | Wide-eared dot sprite (`claude`) |
| Codex          | `#7fb1f7` to `#cfe3fe` | Horned visor sprite (`codex`)    |
| Antigravity    | `#9aaaf0` to `#d3dbfb` | Star-crested sprite (`agy`)      |
| OpenCode       | `#6fcfb0` to `#c9f0e2` | Open-brow sprite (`opencode`)    |
| Qwen           | `#e3b866` to `#f6e3b8` | Tufted sprite (`qwen`)           |
| Hermes         | `#5cb8c9` to `#bbe8f0` | Winged-crown sprite (`hermes`)   |
| TUI            | `#8e9bb0` to `#d4dce8` | Terminal frame sprite (`tui`)    |
| ACP            | `#8b98d8` to `#cfd5f5` | Diamond sprite (`acp`)           |
| Replay         | `#a8a2b8` to `#dedae8` | Tall-legged sprite (`replay`)    |
| Custom backend | `#9aa8bf` to `#d9e0ec` | Fallback sprite (`custom`)       |

Two-letter initials (`Cl`, `Cx`, `Ag`, `Oc`, `Qw`, `Hm`, `Tu`, `Re`, `Ac`) are not used anywhere.
Qwen (`voice--qwen`, tufted sprite: three tufts, wide brow) and the custom backend (`voice--custom`, fallback sprite: a plain square face) are drawn in the prototype; a backend row uses the custom disc.
Each character renders as crisp SVG circles on its 135-degree gradient disc (or Unicode Braille in
the TUI). Gradients do not change in dark. A team, a council and Today use a `--paper-2` circle
with a 14 px icon.

## Exceptions to Trim (closed list)

1. A left rail of threads (Trim has no sidebar).
2. Geist Mono sets code, commands and paths, not only `kbd`.
3. Agent prose is 16/24.
4. Dense rows are 36 to 40 high; standalone controls keep a 44 target.
5. Three extra identity gradients (OpenCode, Qwen, custom).
6. The 7×7 dot-character Uriel emblem replaces the dove.
7. Theme: System, Light and Dark; System is the default.
8. Dark shadows reuse the light geometry with darker colour.
