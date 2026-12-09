# ADR 029: One model picker with favourites and recents, and a start that shows models at once

Date: 2026-12-10
Status: accepted

## Context

The model menu was a flat list, one row per model and effort. With OpenCode connected the catalogue
is about 460 models across many vendors, so the list was unusable. Separately, the app opened with
no provider status at all: the CLIs are probed after launch and on this PC their answers arrived 3.2
to 14.3 s later, and quitting while they were still being probed took 15.8 s because shutdown
waited for each probe.

## Decision

- **Preferences.** `favoriteModels` (up to 64, the oldest star drops first) and `recentModels` (up to
  32, each with a use count and a last-used time). Recents rank by frecency with zoxide's weights:
  times four within the hour, two within the day, a half within the week, a quarter after that. The
  helpers are pure and live in `packages/core/src/provider/modelUse.ts`.
- **One picker** in `apps/web/src/features/models/`, used by the composer, the Today composer and the
  New thread dialog; the command palette orders its models the same way. Search scores like fzf
  (word starts, camel humps, consecutive runs) over name, id, vendor and provider and highlights the
  match. Empty search shows Favourites, then Recent (top five), then all models by provider and by
  vendor. Models of vendors that are not connected sit behind a "Show N models from vendors you have
  not connected" row. Each section shows at most 50 rows. One row per model, with effort chips on
  the row. Keys: Up and Down, Home and End, Enter, Esc, Ctrl or Cmd with D (and `*`) to star.
- **Settings** shows a dozen model chips per tool with "Show all N models".
- **Warm start.** The registry saves each profile's last probe under `providers.statuses` and loads it
  at construction, so the first snapshot already has models; the live probe replaces it. A saved
  status is dropped when its profile is removed or its kind, flavor or binary changes. `close()` now
  waits at most one second for probes still running; they check `closed` before touching anything.

## Consequences

Measured on this PC with the built server: every provider has a status in the first snapshot at
0.82 s (was 3.2 to 14.3 s), and quitting while probes run takes 1.08 s (was 15.8 s). Searching 600
models takes about 1 to 2 ms.

A saved status can be a few seconds stale, for example for a tool uninstalled since the last run. A
probe that failed is saved as well and is replaced by the next start's probe. The group editor in
Settings has no model select, so it was not changed; the Conductor and routing selects in Settings
still use plain lists.
