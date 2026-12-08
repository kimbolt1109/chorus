# v2 Wave 6: port the web app to the v2 prototype

> For agentic workers: the plan is pre-approved by the orchestrator. Design law:
> `docs/design/v2/LEDGER.md`, `docs/design/v2/tokens.css`, `docs/design/v2/prototype/` (pages and
> `components.css`) and the reference screenshots in `docs/design/v2/shots/`. The prototype is the
> source of truth, value for value: sizes, spacing, radii, type roles, colours, states. Spec section
> 7 explains the law. Product name in user-visible text: **Uriel**.

## Rules for every task in this wave

- Start: `git merge --ff-only feat/v2`, then `git cherry-pick d3cc2af` (the RPC contract; skip
  this if `git log feat/v2` already contains "register usage, backends, timers and councils RPC
  methods"), then `pnpm install --frozen-lockfile` and `pnpm run build`.
- Edit only your own feature folder(s) under `apps/web/src/features/` named in the task, plus new
  files you create there. Do not edit `apps/web/src/ui/tokens.css`, `packages/core/**`, other
  features, `features/routing/**` or `features/shell/RouteContent.tsx`, unless the task says so.
  Class names stay owned by one folder (`ui/styleOwnership.test.ts` enforces it).
- Port CSS from the prototype into your feature's own `.css` files using the existing tokens
  (`var(--...)`); never hard-code a colour the tokens already name. No glass, no blur.
- Keep every accessible name that an e2e test or unit test uses unless the task changes it; if a
  test asserted old structure that this port intentionally replaces, update the test and say so.
- Visual check (required): run the web app in demo mode (`pnpm --filter @chorus/web exec vite
  --port <free port>` and open `/?demo` plus your route with `?demo`), capture 1440x900 screenshots
  in light and dark with Playwright from a script outside the repo (for example in `%TEMP%`), put
  them next to the matching prototype shot, and fix differences until they match. Save your final
  shots in `docs/design/v2/shots/app/<page>-<theme>.png` and list them in your report.
- Checks: `pnpm --filter @chorus/web run lint`, `pnpm --filter @chorus/web exec vitest run`
  (whole web suite is fine, it is fast), the e2e spec files that touch your screens
  (`pnpm --filter @chorus/web exec playwright test <spec>`), prettier on your files.

## Task 20: Usage page (Haiku)

Rewrite `apps/web/src/features/usage/` to match `prototype/usage.html` (shots `usage-*.png`),
reading `usage.summary` (`packages/core/src/usage/usageSummary.ts`): range control (today, 7 days,
30 days, 90 days, all), the hero total (tokens, value in USD when known), via-Uriel share, per-tool
rows with coverage notes, the by-day chart, by model and by project tables, unpriced models with
the existing "set a price" action (`EditPriceDialog`), and a "Rescan" button calling
`usage.rescan`. Zero and empty values are hidden. Add `usage.summary` and `usage.rescan` demo
responses in `features/demo/` (you may edit `createDemoSocket.ts` for these two cases only; put
the data in `demoUsage.ts`). `usage.history` stays in the contract; the page no longer needs it.

## Task 21: frame and Today (Sonnet)

Port the left rail and window frame (`prototype/frame.js`, all pages) and Today
(`prototype/today.html`, shots `today-*.png`) into `apps/web/src/features/shell/` and the home
screen (find the component `RouteContent.tsx` renders for `home`; you may edit that component and
`features/onboarding/` if Today lives there). The rail: Today row with its count, projects with
their threads and team runs (voices with dot characters, needs-you dots), the subscription limits
block, and the bottom icon row (Workflows, Timers, Usage, Settings; Timers navigates to `/timers`,
which the orchestrator adds later, so it may 404 for now). Keep the existing sidebar features
(sections, snooze, rename, move, drag order, keyboard shortcuts, compact layout) working.

## Task 22: thread screen (Sonnet)

Port `prototype/thread.html` (shots `thread-*.png`) into `apps/web/src/features/thread/`: header,
transcript items (user turns, assistant text, tool rows, approvals, run blocks), the composer and
its controls. Keep every existing behaviour (find bar, attachments, references, permission modes,
queue/steer/interrupt, approvals with risk grading, history paging).
