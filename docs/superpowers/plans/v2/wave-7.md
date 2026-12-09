# v2 Wave 7: the new pages (timers and orb, council, backends and groups)

> For agentic workers: the plan is pre-approved by the orchestrator. Every rule in the "Rules for
> every task in this wave" section of `wave-6.md` applies here too (start steps, design law, CSS
> ownership, visual check, checks). Prototypes: `docs/design/v2/prototype/{timers,widget,council,settings}.html`
> with shots in `docs/design/v2/shots/`. Product name in user-visible text: **Uriel**.

Shared files, the exception for this wave: each task may add its own route(s) to
`apps/web/src/features/routing/routes.ts` (`Route` union and `parseRoute`) and its case(s) to
`apps/web/src/features/shell/RouteContent.tsx`, and one delegating line for its demo responses to
`apps/web/src/features/demo/createDemoSocket.ts` (the responses themselves live in a new
`features/demo/demo<Feature>.ts`). Keep those edits minimal; the orchestrator merges them.
Copy must describe only what the server really does (for example: a backend is used "everywhere"
by writing the tool's settings file; per-profile backends inside Uriel are not built yet, so do not
claim them). RPC methods: `packages/core/src/timers/timerContract.ts` (`TimerRpc`),
`packages/core/src/council/councilRpc.ts` (`CouncilRpc`), `packages/core/src/backends/backendContract.ts`
(`BackendRpc`), `packages/core/src/orchestration/groups.ts` (groups live in preferences:
`preferences.update({ groups, defaultGroupId })`), `orchestration.scorecard`.

## Task 23: Timers page, Send later, and the orb page (Sonnet)

Folder `apps/web/src/features/timers/` (new). Routes `/timers` (`{ name: "timers" }`) and
`/widget` (`{ name: "widget" }`; the orb page renders without the app frame, so in
`RouteContent.tsx` or its parent make `/widget` skip the rail; read how `pair` is handled).
Port `timers.html`: Upcoming with countdown rings that tick every second, Needs a look with
per-target results and Retry, History, Cancel and Cancel all (Cancel all asks first with an inline
confirm, no browser dialog), and the New timer form (message, trigger: at a time / after a delay /
limit resets with a profile picker from the shell's providers, target picker from `timers.targets`
grouped by kind with connected state). Port `widget.html`: the 64 px orb with the next timer's ring
and a needs-you dot, opening the compact panel (upcoming timers, a quick timer, the first items that
need the owner, from the shell snapshot). Also export a `SendLaterButton` component (clock icon
button that opens a small popover to schedule the composer's text to the current thread through
`timers.create`) with its test; the orchestrator mounts it in the composer later. Refresh the list
after each action and every 15 s.

## Task 24: Council (Sonnet)

Folder `apps/web/src/features/council/` (new). Routes `/council` (`{ name: "council" }`, the list
plus the New council sheet) and `/council/<id>` (`{ name: "councilRoom"; councilId }`). Port
`council.html` in all three states (decided, `running`, `new` sheet): stage chips, seats with live
status, anonymous answers, cross-check, verification, the chair's decision with majority,
confidence, verification score, the dissent kept visible, open questions and next steps, and the
follow-up composer (`councils.followUp`); Cancel while running (`councils.cancel`). While a council
is running poll `councils.get` every 1.5 s and stop when it settles. The New council sheet: question,
context, format (quick poll / council / debate / fugu), group picker from preferences with
readiness from `describeGroup` (`packages/core/src/orchestration/groups.ts`) and the shell's
providers; submit calls `councils.start` and navigates to the room. "Start a thread from this"
creates a thread with the decision as its first message (`threads.create` + `threads.send`); "Save
as ADR" and "Start a team run" may be left out if they need server work (say so).

## Task 25: Settings, Providers and backends, and Groups (Haiku)

Folder `apps/web/src/features/settings/` (existing). Port the `settings.html` section nav and the two
drawn sections, keeping every existing section and its tests working (the other nav entries map to
the existing sections). **Providers and backends**: for each tool from `backends.list`, the facts
(installed, version, sign-in state with account and plan, settings file, what is active everywhere,
env-override warning), saved backends with masked token (reveal through `backends.reveal`, shown
for 20 s then hidden again), Test connection (`backends.test`, show the result chip), Use everywhere
/ back to the official account (`backends.useEverywhere`), Add / Edit (`backends.save`, a form with
name, base URL, model, token, max context and the per-tool option), Clone, Delete (inline confirm),
Sign in (`backends.signIn`), and Import from Switchboard (`backends.importSwitchboard`, show
"N imported, M skipped"). The existing provider profile cards stay available on this section.
**Groups**: saved groups from preferences with members, seats (lead, builder, reviewer, judge,
voice) and strength (light, standard, heavy), readiness per group from `describeGroup`, the
default group, add/rename/delete a group, and the model scorecard table from
`orchestration.scorecard`. Saving writes `preferences.update({ groups, defaultGroupId })`.
