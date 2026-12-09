# Chorus v2: design

Status: approved by the owner on 2026-12-09 ("kind of use trim design rules to finish the plan and
run haiku most of the tasks and sonnet for hard tasks to finish the job"), together with what was
added that day: sections 7.6, 7.7, 19, 20 and 21.
Builds on `2026-12-06-chorus-design.md` (v1). Where the two disagree, this document wins once
approved. Written by the orchestrator so that weaker worker models can build from the plan that
follows it.

Words used here: **owner** = the person who uses and pays for Chorus. **Orchestrator** = the main
planning session. **Worker** = a cheaper model that builds one task. **Voice** = one model taking
part in a council. **Group** = a saved set of models with jobs.

## 1. Intent

The owner's requests, in their words:

- "really the UIUX is trash fable5.2 plz plan a better one so that inferior models can work on it"
- "estimated cost should not be like that but the total of claude code usage stats and opencode
  usage stats and codex usage stats and etc+ the use on the program"
- "I don't like electron"
- "not just only the things that I mentioned I need full upgrade and improvement"
- "Think more to improve especially like group thing counsel thing etc more improvements more
  meticulously"
- "any more ideas? if not add more interrctive stuff in the app and also kind of use trim design
  rules to finish the plan and run haiku most of the tasks and sonnet for hard tasks to finish the
  job"
- "oh also add the switch board and orca timer app features in the 배경화면 to our app"

Read together: Chorus should become the place where one person runs several paid AI coding tools
as a group, sees at a glance what needs them, trusts the results, and knows exactly how much of
each subscription is used. The look has been rejected three times, so the look is no longer
decided in words.

## 2. What is wrong today (evidence)

Screens were captured from the shipped v0.1.2 build; code was read in the repo.

| Area     | Finding                                                                                                                                                                                                                                                                                                                                                                             |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Look     | Flat white page, 1px gray boxes of equal weight, system font, sidebar dashboard. The owner's own design law for their Trim project lists exactly these under "Not" (flat-white minimalism, SaaS dashboard, pale Apple).                                                                                                                                                             |
| Thread   | Every step (todo, command, "Allowed", file change, subagent) is its own box. The agent's words are the least visible thing. Shortcut chips sit inside buttons and in a permanent row under the composer.                                                                                                                                                                            |
| Home     | An empty state with one button, while the sidebar says six threads are working. Nothing gathers what needs the owner.                                                                                                                                                                                                                                                               |
| Team     | A kanban of small cards with cut-off model names; a roster of eight unlabeled icons; the agents' conversation squeezed into a side column; a task dialog showing three disabled controls, each with a sentence explaining why it is disabled. The new-run dialog asks only for a project and a goal. Internal words reach the screen ("solo", "implement", "task-1", "Auto route"). |
| Team     | A real run with two providers has never completed (`HUMAN_WORK_LIST.md`). A reviewer must be a different provider with native Plan mode (ADR 011). Only Claude and Codex have Plan mode, so when Codex is near its limit no run can start.                                                                                                                                          |
| Council  | Does not exist. The closest thing is the `debate` staffing option inside a team task.                                                                                                                                                                                                                                                                                               |
| Usage    | Counts only turns run inside Chorus and multiplies them by list prices. The chart has no scale. The tools' own records on this PC are ignored.                                                                                                                                                                                                                                      |
| Settings | One long scroll. Routing says "Initialize team defaults below to edit routing". Provider cards show executable paths and steppers up front.                                                                                                                                                                                                                                         |
| Shell    | 292 MB installed; 201 MB of it is Electron. The web UI does not use the Electron bridge at all.                                                                                                                                                                                                                                                                                     |

## 3. Goals, non-goals, anti-goals

Goals

1. **A look the owner approves before it is built.** The orchestrator authors a clickable
   prototype; the owner picks and approves; workers port it exactly.
2. **Supervision first.** One screen shows what needs the owner, what is running and what
   finished.
3. **Three ways to work, one composer.** Solo (one agent), Council (several voices answer one
   question), Team (several agents build something).
4. **Groups.** Saved sets of models with jobs, used by both Council and Team.
5. **Team runs that finish on real subscriptions.** More models allowed to review, pause and
   resume, waiting out a limit, budgets, and proof for every task.
6. **Usage means everything on this PC.** Totals from Claude Code, Codex, OpenCode and Antigravity
   records, with the part that went through Chorus shown as a share.
7. **No Electron.** A Tauri shell with the same features and a much smaller install.
8. **Buildable by weaker models.** Every task names its files, numbered requirements and the exact
   checks that define done. The orchestrator owns the look and the shared contract.

Non-goals

- macOS and Linux installers (the code should not block them; they are not tested).
- Hosted services, telemetry, calling model APIs with keys taken from the CLIs.
- Rewriting the server, changing event sourcing, or replacing React.
- Translating the UI (see decision D9).

Anti-goals (a failure even if it works)

- A fourth look the owner rejects.
- Usage numbers that count the same turn twice.
- Product logic written in Rust. Rust starts the server, owns the window and tray, and shows
  notifications; nothing else.
- A feature lost in the move off Electron.
- A test deleted, skipped or weakened to make the redesign pass.
- A council whose voices saw each other's answers before answering.
- Jargon on screen.

## 4. Constraints

- Windows 11 first. WebView2 runtime is present (158 on this PC). Rust 1.95 and cargo are
  installed; the Tauri CLI is not and is added as a dev dependency.
- Repo rules in `CLAUDE.md` stay in force: layers, `@/` alias, colocated tests, env vars only in
  `src/config.ts`, no `utils` modules.
- `packages/core` is changed only by the orchestrator (the rule from the v1 build plan,
  `docs/superpowers/plans/2026-12-06-chorus.md`). Workers build against it.
- ADRs are binding. This design replaces or amends ADR 006, 010, 011, 015, 016 and 017; each
  change gets its own new ADR (section 16).
- The data folder used by v0.1.x keeps its exact path (`%APPDATA%\chorus`, or `APP_DATA_DIR` when
  set), so existing threads and settings survive.
- Tests are never removed to pass. A test changes only when the behaviour it checks was
  intentionally changed, and the task report lists each changed assertion with the reason.
- Worker sandboxes have no network: the orchestrator installs npm and cargo dependencies before a
  worker starts.

## 5. Approaches considered

### 5.1 The desktop shell

| Approach                                               | Trade-off                                                                                                                                         | Outcome    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| A. Tauri 2 window + the existing Node server beside it | Keeps all server code and the web UI. Needs a small Rust crate. Download about 40-45 MB instead of 117 MB (estimate). Memory only somewhat lower. | **Chosen** |
| B. No shell: server plus a browser window or PWA       | Smallest. Loses the tray, native notifications, single instance and window memory; depends on which browser is installed.                         | Rejected   |
| C. Rewrite the UI natively (WinUI)                     | Smallest memory. Throws away the web UI, its 493 tests and phone access.                                                                          | Rejected   |
| D. Keep Electron and trim it                           | Least work. The owner does not want Electron.                                                                                                     | Rejected   |

### 5.2 Where usage numbers come from

| Approach                                                 | Trade-off                                                                                                       | Outcome    |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------- |
| A. Read each tool's own local records, add nothing twice | Real totals with no model call. Needs one reader per tool and care with file formats that can change.           | **Chosen** |
| B. Keep counting only Chorus turns                       | Simple. It is the thing the owner rejected.                                                                     | Rejected   |
| C. Tool totals plus Chorus turns added on top            | Looks like what was asked, but Chorus turns are already inside the tools' records, so totals would be too high. | Rejected   |

### 5.3 How the look gets decided

| Approach                                                              | Trade-off                                                                                            | Outcome    |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------- |
| A. Orchestrator prototype, three looks shown, owner picks, exact port | One extra approval step. Removes guessing; gives workers values to copy.                             | **Chosen** |
| B. Describe the look in words and let workers build                   | Fast. Failed three times.                                                                            | Rejected   |
| C. Adopt Trim's design law as is                                      | Known to please the owner. Chorus is a different product; offered as one of the three looks instead. | Offered    |

Update 2026-12-09: the owner chose C, loosely ("kind of use trim design rules"). The three-look
gate is dropped. Section 7.6 is the adaptation.

### 5.4 The council

| Approach                                                             | Trade-off                                                                               | Outcome                              |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------ |
| A. First-class mode: independent answers, cross-check, chair decides | New contract, engine and screen. Reuses the team engine's structured turns and routing. | **Chosen**                           |
| B. Only a "compare answers" split view                               | Cheap. No cross-check, no decision, no dissent.                                         | Folded in as the "Quick poll" format |
| C. Reuse a team run with a `debate` task                             | No new engine. A team run plans, builds and merges; a question needs none of that.      | Rejected                             |

## 6. The product after v2

### 6.1 Three ways to work

|               | Solo                      | Council                                              | Team                                   |
| ------------- | ------------------------- | ---------------------------------------------------- | -------------------------------------- |
| For           | Doing one thing           | Deciding, reviewing, getting second opinions         | Building something with several parts  |
| Who           | One agent                 | 2-5 voices and a chair                               | A lead, builders, reviewers, judges    |
| Changes files | Yes, with the chosen mode | No, read-only                                        | Yes, each builder in its own worktree  |
| Ends with     | A conversation            | A decision with reasons and dissent                  | A reviewed branch ready to merge       |
| Leads to      | Second opinion, hand-off  | Start a thread or a team run from it, or save an ADR | Merge, pull request or keep the branch |

"Race" is a Team shortcut: the same task on two or three providers, a judge picks, the owner can
overrule.

### 6.2 Groups

A group is a named set of models with jobs (lead, builder, reviewer, judge, voice) and its rules
(how many reviewers, how strict). The owner picks a group when starting a council or a team run.
Groups replace the hidden "Routing" and "Team defaults" settings as the thing people edit.

### 6.3 Supervision

The home screen becomes **Today**: start anything from one composer, answer everything that needs
the owner in one list, see what is running and what finished.

## 7. Design law (the look and the screens)

### 7.1 Process

1. **Look.** Decided by the owner on 2026-12-09: Trim's design rules, adapted for Chorus (section
   7.6). There is no three-look gate.
2. **Prototype.** The orchestrator finishes every screen in section 7.4 in the chosen look under
   `docs/design/v2/prototype/` (plain HTML and CSS, no framework, one file per screen, shared
   `tokens.css` and `components.css`).
3. **Law.** `docs/design/v2/DESIGN.md` records principles, tokens, components and each screen's
   anatomy. `docs/design/v2/LEDGER.md` lists every size, radius, gap, z-index and duration. A value
   not in the ledger is a spec change, never a worker's choice.
4. **Showing it.** The orchestrator shows the owner screenshots of the prototype as soon as the
   first screens exist. Work goes on meanwhile; anything the owner objects to is changed in the
   law first and then in the build.
5. **Port.** One screen or component per task. Demo mode (`?demo`) is updated to hold the same
   content as the prototype, so the built screen and the prototype can be compared side by side.
6. **Checks.** A Playwright spec `apps/web/tests/e2e/designAssertions.spec.ts` reads computed styles of
   named elements (font, size, radius, colour, height) and compares them with the ledger. The
   orchestrator also reviews screenshot pairs (prototype against build) for every screen.

`docs/design/studio/` stays as history. The developer page `/dev/components` is rebuilt to show
the v2 components.

### 7.2 Principles (hold for whichever look is chosen)

Taken from what the owner has approved before (their Trim design law) and from the findings in
section 2.

1. The agent's words are the content. Work logs are footnotes.
2. One place for what needs you.
3. One accent colour for actions. Provider colours mean only "who is speaking".
4. Soft shapes, hard hierarchy: hierarchy comes from size, weight and ink, not from boxes.
5. The page is tinted, never pure white; ink is never pure black. Borders are hairlines. Cards sit on the page by surface colour and a faint shadow, not by an
   outline. No glass and no blur anywhere.
6. Hide the empty: no zero counters, no empty columns, no disabled control with an excuse under
   it. An action that does not apply is not shown.
7. Say the true thing in plain words. Sentence case. No exclamation marks.
8. Shortcuts are discoverable, not displayed: tooltips and one cheat sheet (`?`), no chips in
   buttons, no permanent hint rows.
9. Never trap the user: Esc closes, destructive actions confirm or undo, drafts survive.
10. Motion is punctuation: 140-300 ms, transform and opacity only, and respected reduced-motion.
    The three-bar Chorus mark moves only while an agent is speaking.
11. One UI typeface and one monospace, both bundled with the app (no network fonts). Korean text
    falls back to bundled Pretendard, not the system face.
12. Light is the default; dark is a re-grade, not an inversion. Reduced transparency and increased
    contrast are honoured as today.
13. Standalone controls have a 44 px target, as in Trim. Dense list rows (sidebar, work log, tables)
    are at least 36 px, with the whole row as the target.

### 7.3 Words on screen

| Internal             | Shown                                         |
| -------------------- | --------------------------------------------- |
| topology `solo`      | One agent                                     |
| topology `best_of_n` | Best of N                                     |
| topology `debate`    | Debate first                                  |
| topology `pipeline`  | In stages                                     |
| kind `implement`     | Build                                         |
| conductor            | Lead                                          |
| `task-1`             | The task's title; ids appear only in tooltips |
| Auto route           | "Chorus picks" plus the model it would pick   |
| escalated            | Needs you                                     |
| Estimated cost       | API-equivalent value                          |
| Diff (Inspector tab) | Changes                                       |

### 7.4 Screens

Sketches show arrangement only. Colours, type and sizes come from the approved prototype.

**App frame.** A slim sidebar, a top bar and the main view. The sidebar lists Today (with a count
when something needs the owner), then each project with its threads, councils and team runs (status
dot, title, age; unread in bold), then one line per subscription limit (name, percent, thin bar;
click opens Usage), then Workflows, Usage and Settings. The separate "Working" list goes away: its
job moves to Today, and every row keeps a status dot.

```
+-----------+----------------------------------------------------------------+
| Chorus    |  Search or run a command                        Needs you  2   |
+-----------+----------------------------------------------------------------+
| Today   2 |                                                                |
| chorus    |                         main view                              |
|  . Fix .. |                                                                |
|  . Team . |                                                                |
| ledgerline|                                                                |
| Claude 62 |                                                                |
| Codex  31 |                                                                |
| Antigr 84 |                                                                |
| Wf  Us  St|                                                                |
+-----------+----------------------------------------------------------------+
```

**Today** (route `/`).

```
What do you want done?
[ composer ................................................ ]  [Send]
 Solo v    Claude Opus 5.5 v    in: chorus v

Needs you (2)
  Approve   Run `pnpm install`   Replay harness, Codex      [Allow] [Deny] [Open]
  Plan      Usage cutoffs in the routing table, 6 tasks     [Review plan]

Working now (3)
  Claude    Backpressure on the thread stream    editing src/stream.ts     2m
  Antigrav  Tune the harbor map layout           running tests             40s
  Team      Resume and backpressure              3 of 7 merged, 2 working

Finished since you were last here (1)
  Codex     Verify the reconciled exports   "All 14 exports reconcile."    12m ago
```

- The mode switch offers Solo, Council and Team. Council and Team show a group picker in place of
  the model picker. Sending creates the thread, council or team run and opens it. No dialog; the
  title is written from the first message.
- "Needs you" gathers approvals, agent questions, plans waiting for review, results waiting for a
  merge decision, stuck tasks and questions waiting in Workflows, across everything. Approvals and
  simple questions are answered in place. The server builds this list once for every client
  (section 14); the page does not open every thread to find it.
- A section with nothing in it is not shown. With nothing at all, the page is the composer and
  three example requests.

**Thread** (route `/t/<id>`).

```
Fix rounding in ledger export          Claude Opus 5.5 . Ask . chorus/fix-rounding   [Inspector]
----------------------------------------------------------------------------------------------
You
  can you look at the ledger export rounding?

Claude
  The export rounds each line before summing, so totals drift by a cent on long ledgers.
  I moved the rounding to the end and added a test for a 200-line ledger.

  Worked 42s: read 4 files, ran 2 commands, edited 1 file                              [show]
  Changed  ledger/export.ts +12 -3    ledger/export.test.ts +20                 [Review changes]

------------------------------------------------------------------ needs you ----------------
  Run `pnpm test ledger`?   Low risk: runs the project's tests.
  [Allow once]  [Always in this thread]  [Deny]
[ Message Claude ...                                                                        ]
 Ask v   Opus 5.5 v   +                                         [Second opinion]   [Send]
```

- Prose is set at a reading width (about 68 characters) and is the largest text in the transcript.
- Consecutive tool steps fold into one work-log line per stretch of work. Opening it shows one
  line per step; a step opens its output. A failed step opens by itself.
- File changes are one line of chips with counts; the diff lives in the Inspector.
- Pending approvals and questions for this thread are docked above the composer and stay visible
  while scrolling. After an answer, the transcript keeps a one-line receipt inside the work log.
  Risk grading from ADR 016 stays.
- Time, tokens and model for a turn appear on hover or focus, not permanently.
- When the provider is close to a limit, one line appears above the composer: "Claude is at 96% of
  its 5-hour limit (resets 14:20). Keep going here, or hand off to Codex." (section 13.1).
- Composer: a mode pill, a model pill (provider, model and effort in one popover), an attach
  button, Second opinion, Send. `@` and `/` keep working. Send turns into Stop while the agent
  works; messages typed meanwhile queue as today.

**Inspector** (the right panel). Tabs: Changes, Files, Terminal, Preview, Pull request. Same
functions as today. Each tab keeps one scope switch and one main action; the rest moves into a
menu. On a narrow screen it opens as a sheet over the thread.

**Team room** (route `/team/<id>`). Three states.

Plan review:

```
Usage cutoffs in the routing table                        Plan ready for your review
Lead: Claude Opus 5.5 . Group: Balanced
"Six tasks in three waves. Risk: the rollover logic touches the scheduler."

Wave 1, in parallel
  Read quota            Codex Sol        medium   One agent     2 checks
  Choose threshold      Claude Sonnet    easy     One agent     1 check
Wave 2
  Route requests        Claude Opus      hard     Best of 2     3 checks

About 14 agent turns: Claude 6 (62% used), Codex 5 (31%), Antigravity 3 (84%, near your 85%
cutoff, so its tasks may move).

[Ask the council to review this plan]  [Edit]   Feedback [..............] [Send back]
                                                                  [Approve and start]
```

- Tasks are grouped into waves computed from their dependencies. Each row shows who will do it and
  how it is staffed; clicking a row edits title, brief, checks, staffing and assignee in place.
- The turn count is arithmetic on the plan (builders, reviewers, judges per task) grouped by
  provider, shown beside current limits. Chorus does not predict percentages it cannot know.
- The lead's risks are shown at the top, not hidden.

Running:

```
Resume and backpressure for the event stream     Building . 3 of 7 merged . nothing needs you
Plan done --- Build 3/7 --- Integrate --- Approve                            [Pause]  [...]

Now                                                     |  Team chat
  Antigravity   Reconnect behavior        working 4m    |  Lead to all: Wave 2 has started.
     "Editing src/reconnect.ts: adding jittered backoff"|  Codex to Claude: is the replay
  Codex         Slow subscribers          in review     |    cursor inclusive?
     Claude Opus reviewing, 1 of 2 verdicts in          |  Claude: exclusive. See cursor.ts:41
Up next (3)   Schema validation . Process cleanup . ... |
Merged (2)    Replay cursor  92     Snapshot window  88 |  [Message the team ...  to: everyone]
Views: Now . Board . Graph . Timeline
```

- "Now" is the default view: one card per working agent with its task, state and its latest line
  of activity, live. Board and Graph remain as views. Timeline lists every run event with filters.
- The team chat is a full column, with questions between agents threaded under each other and the
  owner able to address one agent or everyone.
- A task opens as a side sheet, not a dialog: brief, how it is staffed, the checks with each
  reviewer's finding per check (section 9.7), rounds so far, links to the diff and the worker
  thread, and only the actions that apply.
- One status sentence at the top always says whether anything needs the owner.

Result:

```
Ready to merge: Resume and backpressure for the event stream
(lead's summary)
Proof    7 of 7 tasks passed review, lowest score 84 . `pnpm run test` passed . 2 minor notes open
Changes  23 files, +812 -240                                               [Open changes]
[Merge into main]  [Open pull request]  [Keep branch]         [Send back with feedback]
```

**Council** (route `/council/<id>`).

```
Should the event store move to WAL mode?            Council . 3 voices . chair Claude Opus 5.5
Answers done --- Cross-check done --- Decision

Decision
  Recommendation: yes, with synchronous=NORMAL and a checkpoint on idle.
  Agreement: 2 of 3. Dissent, Antigravity: "WAL makes copying the file for backup unsafe."
  Confidence: medium.   Open questions: how backups are taken today.
  [Start a thread from this]  [Start a team run]  [Save as ADR]  [Ask a follow-up]

Answers        (the voices did not see who wrote what; you do)
  A  Claude Opus 5.5        B  Codex Sol              C  Antigravity Gemini
  ...                       ...                       ...
  ranked first by 2         ranked second             ranked third
Cross-check    who changed their mind, the strongest objection to each answer       [show]
```

- While it runs, the three answers stream side by side, then the cross-check, then the decision
  appears on top.
- On a narrow screen the answers become tabs.

**Usage** (route `/usage`).

```
Usage                                              Today  7 days  30 days  90 days  All
Everything on this PC
  412.6M tokens        $1,284 API-equivalent value        96 sessions      via Chorus 34%
  in 18.2M . out 4.1M . cache read 382M . cache write 8.3M

By tool
  Claude Code   301.2M   $1,012   61 sessions   via Chorus 41%   5-hour 62%, resets 14:20 . week 38%
  Codex          88.0M     $214   24 sessions   via Chorus 22%   5-hour 12% . week 31%, resets Thu
  OpenCode       23.4M      $58   11 sessions   via Chorus  9%   real cost reported by OpenCode
  Antigravity    only what ran through Chorus: 1.9M              Gemini pool 84%, resets in 3h

By day        (stacked bars, one colour per tool, with a scale and values on hover)
By model      By project
Where these numbers come from                                                        [show]
```

- Tokens and API-equivalent value are both totals across tools. "API-equivalent value" is what
  the same tokens would cost at list prices; it is labelled as such and is not a bill. OpenCode's
  own recorded cost is used where it exists.
- Limits sit on each tool's row; the separate Limits tab goes away.
- "Where these numbers come from" lists, per tool, the folder read, when it was last read, and how
  far back the history goes.

**Settings** (routes `/settings/<page>`). Real pages instead of one scroll: Providers, Groups,
Appearance and behaviour, Shortcuts, Remote access, Data and maintenance, About and updates.

- Providers: one row per tool with status and limits, and the plan name when the tool reports it. Models, the executable path, the lean
  profile and the session cap sit behind "Advanced".
- Groups: section 8. The routing table stays reachable as "Advanced routing" inside a group.

**First run.** Chorus looks for the four tools, says in one sentence each what it found ("Codex is
installed and signed in"), tells how to fix what is missing, builds a default group from what
works, and asks for the first project.

**Phone.** The same pages in one column: Today first, approvals and questions answerable, the team
room as tabs (Now, Chat, Tasks), council answers as tabs, the Inspector as a sheet.

**Everything else.** Workflows (queue, workflows, schedules), Pair, the command palette, the
dialogs (add project, add provider, rename, delete, snooze, move) and the first-run checklist keep
their current layout and behaviour and are rebuilt from the new components. They are in the
prototype too, so no value is left to a worker.

### 7.5 Rules for the workers who port it

1. Tokens and primitives (`apps/web/src/ui/`) first; screens after.
2. Class names stay owned by one folder (`ui/styleOwnership.test.ts` already enforces this).
3. Accessible names and roles stay as they are unless this design changes the behaviour. Tests
   keep finding things by role and name.
4. No `backdrop-filter` anywhere. Trim's rules forbid glass, which retires the glass chrome of ADR 017.
5. No new dependency without the orchestrator's say; no CSS framework (ADR 006 stays on this).
6. Every UI task ends with: unit tests, the e2e suite, the design-assertions spec, and screenshots
   at 1440x900 and 390x844 in both themes attached to the report.

### 7.6 The Chorus look: Trim's rules, adapted

Source: the owner's `trim-design-system` skill. Everything in it applies unless listed under
"Changed for Chorus". The orchestrator copies the values into `docs/design/v2/LEDGER.md`; workers
read the ledger, never the skill.

Taken as it is:

- **Colour, light:** page `#E6EEFC`, well `#D8E5FA`, card `#F8FAFF`, strong inset `#CFE0FA`; ink
  `#141B2D`, `#3B4A68`, `#4A5875`; hairline `rgb(49 64 91 / 0.12)`; blue `#2358A6`, pressed `#1B4687`,
  tints 10% and 16%; green `#086644`; red `#B82828`; warning `#87520A`; night `#141B2D`.
- **Colour, dark:** page `#141622`, well `#181D2B`, card `#1E2538`, strong inset `#28324C`; ink
  `#F9FBFF`, `#C5D0E6`, `#A3B1C8`; hairline 9% white; blue `#9FBFF2` with `#0A1A2B` text; green
  `#4ADEAC`; red `#FF8585`; warning `#F5C26B`. Resting cards have no shadow in dark.
- **Colour law:** blue means interaction, green success, red danger, warning unfinished or "needs
  you", night inverse emphasis (toasts). No new hue in the frame.
- **Type:** Manrope 400 to 800 only. 800 titles and numbers, 700 buttons and labels, 600 metadata,
  500 hints, 400 body. Sizes 34/40, 22/28, 17/24, 15/22 (body), 14/20, 13/18, 12/16. Sentence case,
  no italics, tabular numbers with commas.
- **Shape:** pill for everything pressable; 14 for inputs, media and rows; 20 for cards and
  popovers; 32 for sheets; 10 for small inner surfaces; `kbd` 6; circles.
- **Space and depth:** Trim's spacing set; shadows raised, float and sheet; cards have no border;
  focus ring 2 px at offset 2.
- **Parts:** buttons 44 high pills (primary blue, secondary surface with hairline, quiet); chips 28;
  the segmented control; inputs 48 high on the well colour with no border; sheets centred with a
  scrim and 32 radius; menus with 14 radius and 44 rows; toasts as night pills at bottom centre with
  Undo.
- **Motion:** 150, 200 and 250 ms with Trim's soft easings; press scales to 0.97; only transform and
  opacity move; one moving thing at a time; no spinners and no skeletons (a wait shows the mark
  thinking).
- **Words, empties, access:** Trim's voice rules, "hide the empty", its accessibility list, its
  breakpoints (1280, 1023, 767) and review at 390 wide.

Changed for Chorus (each is a recorded exception in the ledger):

1. **A workbench keeps its list.** Chorus keeps threads on the left. It is drawn the way Trim draws
   the Messages list: a card on the page with 14-radius rows and a blue-tint selection, not
   dashboard chrome. Today uses Trim's Home grid (a 680 column and a 320 rail); a thread uses a 720
   reading column beside the Inspector.
2. **Code needs a face.** Geist Mono also sets code, diffs, terminals and commands (13/20). Trim
   keeps it for `kbd` only.
3. **Reading size.** Transcript prose uses Trim's post body, 16/24, at 65 characters.
4. **Dense rows.** Sidebar, work-log, table and task rows are 36 to 40 high.
5. **Identity colours name voices.** Claude coral, Codex sky, Antigravity periwinkle (Trim's three
   gradients), plus three more defined in the ledger for OpenCode, Qwen and custom backends. They
   appear only on a voice's mark and in usage charts.
6. **The character.** Trim has the dove; Chorus has its three bars, treated the same way: a living
   mark with a job. Seven behaviours: rest, listen, think, speak, needs you, done, trouble. It
   appears where an agent works or waits: thread header, Today rows, team room cards, council
   seats, the floating orb, toasts and empty states. There is no dove in Chorus.
7. **Theme.** System, Light and Dark, with System as the default the owner chose on 2026-12-08.
8. **Charts.** Trim's recipe for a single series; stacked usage bars use the identity colours.
9. **Window.** The Windows title bar is coloured to the page colour.

Retired by this: the Apple palette, SF font stacks and glass materials (ADR 017) and the Studio
palette (ADR 006).

### 7.7 Interaction

Every interaction has a keyboard path. Anything that opens on hover also opens on focus, and
nothing on a phone depends on hover. All of it follows the motion law.

1. **Hover cards** (after 450 ms) on any thread, team run, council or model name: its state, its
   last answer line, its limit. A file chip peeks the first lines of its diff.
2. **Select text in an answer** to get a small pill bar: Ask about this, Second opinion on this,
   Quote in reply.
3. **Live work log.** A step opens its output. "Go back to here" restores that checkpoint (the
   existing revert), with Undo.
4. **Drag and drop.** A file from Files or from Windows into the composer; a task onto an agent to
   reassign it; a task between waves in plan review; a thread onto a project; an answer into the
   composer to quote it.
5. **A plan graph you can touch.** Hovering a task lights what it waits for and what waits for it.
   Dragging from one task to another adds a dependency; a cycle is refused with the reason.
6. **"How careful?"** A slider in plan review from Economy to Thorough changes reviewers and
   staffing and updates the turn count as it moves.
7. **Run replay.** A time slider on team runs and councils shows the room as it was at any moment;
   Play runs it at ten times speed. Runs are stored as events, so this is the same fold stopped
   early.
8. **In a council:** side with an answer (it becomes a follow-up to the chair), challenge a key
   point (the other voices are asked whether it holds), ask one voice a follow-up, drag answers to
   re-rank them.
9. **In team chat:** address an agent with @, reply under a message, pin a message as a standing
   instruction that every later builder brief includes.
10. **In Usage:** click a day to filter everything to it, drag across days for a range, click a tool
    or model to isolate it, hover for exact values.
11. **Next-step chips** under an answer, built from state with no model call: "Review changes" when
    files changed, "Run the tests" when no check ran, "Open a pull request" when the branch is
    ahead, "Second opinion".
12. **Keys:** J and K move through Today and a transcript, A allows, D denies, Enter opens, N starts
    something new, ? opens the sheet. Single keys are off while typing.
13. **The mark reacts:** it listens while you type to a waiting agent, speaks while text streams and
    settles when the work is done.
14. **Quick ask.** A global hotkey opens a small composer over any app; Enter sends to a new thread.
15. **The floating orb** (section 20).

Items 1 to 3 and 10 to 13 ship with the screens they belong to. Items 4 to 9 ship in v0.3. Items 14
and 15 need the Tauri shell.

## 8. Groups

### 8.1 Model (orchestrator adds to `packages/core`)

```ts
type Seat = "lead" | "builder" | "reviewer" | "judge" | "voice";
type Strength = "light" | "standard" | "heavy";

interface GroupMember {
  id: string;
  ref: ModelRef; // profile, model, effort
  seats: Seat[]; // at least one
  strength: Strength;
  lens: string | null; // optional one-line stance for councils, e.g. "argue for the simplest option"
}

interface Group {
  id: string;
  name: string;
  members: GroupMember[];
  policy: {
    maxParallel: number;
    reviewersPerTask: number;
    maxReviewRounds: number;
    passScore: number;
    usageCutoffPercent: number;
    requirePlanApproval: boolean;
    requireFinalApproval: boolean;
    reviewIsolation: "native_only" | "allow_isolated"; // section 9.6
    budget: { maxAgentTurns: number | null; maxMinutes: number | null };
  };
  /** When set, used as is instead of the compiled table. Keeps old settings lossless. */
  advancedRouting: RoutingTable | null;
}
```

Stored in preferences as `groups` and `defaultGroupId`.

### 8.2 From a group to the engine

The team engine keeps consuming `TeamOptions`. A pure function in core,
`compileGroup(group): TeamOptions`, builds it:

- `conductor` is the lead's model.
- `routing.easy` lists builders light, then standard, then heavy. `medium`: standard, heavy,
  light. `hard`: heavy, standard. `hardest`: heavy, and standard only if there is no heavy.
- `reviewers` and `judges` list members holding those seats in the group's order. With no judge,
  the lead judges.
- Policy fields copy across.
- With `advancedRouting` set, it replaces the compiled lists.

`describeGroup(group, providers)` returns what the group can do and, when it cannot, one sentence
saying what is missing: a team needs a lead, a builder and (when reviews are on) a reviewer on a
different provider than some builder; a council needs a lead and two voices.

### 8.3 Behaviour

- First run creates "Balanced" from the tools that are installed and signed in. Two more presets
  can be added from a menu: "Thorough" (two reviewers, Best of N allowed) and "Economy" (one
  reviewer, light models first).
- Existing saved team defaults become a group named "My team", with `advancedRouting` holding the
  old table unchanged.
- The Groups page shows each group as a card: members as rows (provider mark, model, seats as
  toggles, strength), the rules in plain words, and what it can do. A member whose provider is
  signed out or over its cutoff is marked, with the reason.
- The composer's group picker lists groups that can do the chosen mode; the others appear dimmed
  with the missing piece.

## 9. Team engine upgrades

Each item lists behaviour, the contract change (orchestrator) and how it is proven.

### 9.1 A plan can be supplied

`teams.create` accepts optional `groupId`, `options` and `plan`. With a plan, the lead does not
plan; the run goes to plan review (or straight to building when plan approval is off). This is what
makes "start a team run from a council decision", "Race" and re-running a saved plan possible.
Proof: an integration test creates a run with a supplied plan and sees no lead planning turn.

### 9.2 Pause and resume

New status `paused` with `pause: { reason: "user" | "limit" | "budget", detail, resumeAt }`.
`teams.pause` stops new turns from starting and lets running turns finish. `teams.resume`
continues. A run can be paused while it is building or integrating, and resumes into the state it
was paused in (`pause.from`). A run that is still planning can be cancelled, not paused. Proof: scheduler tests show no start action while paused and unchanged behaviour after
resume; a restart test rebuilds a paused run as paused.

### 9.3 Waiting out a limit

Today a task with no model left under its limit is handed to the owner. Instead the run pauses
with reason `limit`, says which limit and when it resets, and resumes by itself at that time. The
owner can resume now (Chorus rechecks), move the work to another model, or cancel. The timer is
rebuilt from events after a restart. Proof: scheduler tests with a fake clock; a restart test.

### 9.4 Budgets

`budget.maxAgentTurns` and `budget.maxMinutes` per run. Reaching one pauses the run with reason
`budget` and asks whether to raise it. Proof: scheduler tests.

### 9.5 Adding a task while running

`teams.addTask({ runId, task })` appends a planned task after validating ids, dependencies and
cycles; the scheduler picks it up. Asking the lead to re-plan the remaining work is left for later
(section 13). Proof: plan validation tests and one integration test.

### 9.6 More models may review (amends ADR 011)

The rule "a reviewer is on a different provider" stays. The rule "and has native Plan mode"
becomes "and can be kept read-only", in one of two ways:

- **Native**: the tool's own Plan mode (Claude, Codex). Preferred whenever available.
- **Isolated**: the reviewer works in a throwaway detached worktree at the exact commit under
  review; the worktree is deleted afterwards; and merging always uses the recorded commit, never a
  branch name, so nothing a reviewer does can change what gets merged.

What holds each kind of tool:

| The tool has                                       | As a team reviewer                                                                             | As a council voice                                                                                                                                                                                               |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan mode (Claude, Codex)                          | Native, as today                                                                               | Native, in the live project folder, so it sees uncommitted work                                                                                                                                                  |
| Ask mode but no Plan (Antigravity)                 | Throwaway worktree; Chorus declines edit requests and allows commands, so it can run the tests | Live project folder; Chorus declines every edit and every command request                                                                                                                                        |
| Only an automatic mode (OpenCode, other ACP tools) | Throwaway worktree; the tool never asks, so the worktree is the only guard                     | Throwaway worktree made from a snapshot of the current folder, uncommitted work included (the checkpoint mechanism of ADR 007). Needs a git project; otherwise the voice is not offered, and the picker says why |

A verdict records `readOnly: "native" | "isolated"`, shown on the verdict. A group can demand
`native_only`. The same helper keeps council voices read-only. Proof: tests that a reviewer's
changes never reach the merge; a routing test that an Antigravity reviewer is eligible only with
`allow_isolated`.

ASSUMPTION: an isolated reviewer can still run commands, exactly as a builder can. It carries the
same risk as a builder, not less. This is why it is a rule the owner can switch off per group.

### 9.7 Verdicts answer each check

`VerdictBlock` gains `acceptance: Array<{ index: number; met: boolean; evidence: string }>`
(optional when reading old verdicts; required by the new reviewer prompt). A verdict that says
"pass" while a check is unmet is invalid and gets the usual one repair retry. The task sheet shows
each check with each reviewer's finding. Proof: schema tests, prompt tests, a replay fixture.

### 9.8 The latest activity of each agent

Thread summaries in the shell snapshot gain `activity: { text, at } | null`, kept current by the
server from tool and message events (for example "Editing src/reconnect.ts", "Running pnpm test").
Used by Today, the sidebar tooltip and the team room. It is held in memory, sent at most once a
second per thread and not stored as an event; after a restart it is empty until the agent's next
step. Proof: unit tests for the text and the throttle.

### 9.9 Race

A run created with a supplied one-task plan staffed Best of N. The room shows the candidates'
changes side by side with the judge's pick and reasons. `teams.pickWinner({ runId, taskId,
threadId })` lets the owner overrule before review. Proof: scheduler test for the override.

### 9.10 A real run, recorded

Before v0.3 ships, a real team run with two providers completes on this PC and its transcript is
saved as a fixture; whatever breaks is fixed at the cause. This uses subscription quota (decision
D10). Until it passes, the release notes say the live run is unverified.

## 10. Council

### 10.1 Flow

1. **Ask.** A question, optional context (a project, files, a thread's answer, a team plan, a
   task) and a group. Before starting, Chorus shows the number of turns per provider and each
   provider's current limit, and marks any voice that cannot run.
2. **Answer.** Each voice answers alone, read-only (section 9.6), in its own session. No voice
   sees another answer. Each ends with a `chorus-answer` block.
3. **Cross-check.** Each voice receives the other answers labelled A, B, C with no model names,
   and returns a `chorus-critique` block.
4. **Decide.** The chair receives every answer and critique, still anonymous, and writes the
   decision ending with a `chorus-decision` block.
5. **Act.** Start a thread from it, start a team run from it, save it as an ADR, or ask a
   follow-up (a new round with the same voices, who now also see the earlier decision). "Save as ADR" drafts
   a file in the project's `docs/adr/` (or `docs/decisions/` when that is the folder the project
   has; otherwise the owner picks a folder once), numbered after the highest existing one. It
   opens in the Inspector's editor and is written only when the owner saves it.

Formats: **Quick poll** (step 2 only, then a short agreement summary by the chair), **Council**
(all steps; the default) and **Debate** (two voices are given opposite sides for two rounds, then
the chair decides).

### 10.2 Blocks (orchestrator adds to `packages/core/src/council/`)

```ts
// chorus-answer: after the voice's written answer
{ position: string; confidence: "low" | "medium" | "high"; keyPoints: string[] }

// chorus-critique
{
  ranking: string[]; // labels of the OTHER answers, best first
  notes: Array<{ label: string; strongest: string; problems: string[] }>;
  changedPosition: boolean;
  revisedPosition: string | null;
}

// chorus-decision: after the chair's written decision
{
  recommendation: string;
  reasons: string[];
  agreement: "unanimous" | "majority" | "split";
  dissent: Array<{ label: string; point: string }>;
  confidence: "low" | "medium" | "high";
  openQuestions: string[];
  nextSteps: string[];
}
```

A voice's own answer is left out of its ranking. Blocks are validated like team blocks, with one
repair retry (`teamStructuredTurn` is the model to follow).

### 10.3 State and protocol

- A council is an event stream folded by a pure `reduceCouncil` in core, like a team run. Status:
  `answering`, `cross_checking`, `deciding`, `decided`, `failed`, `cancelled`.
- Seats carry a letter label, a model, an optional lens and the thread that holds their turns.
  Those threads use the normal transcript and are listed under the council, not in the sidebar.
  For that, a thread's `parent.kind` gains `council` and the thread carries
  `council: { councilId, seatId, role: "voice" | "chair" }`.
- RPC: `councils.create`, `councils.followUp`, `councils.cancel`, `councils.promote` (to a thread,
  a team run or an ADR draft). Subscription topic `{ kind: "council", id }`. The shell snapshot
  lists councils per project.
- A council may run without a project (a general question); it then runs in a scratch folder.

### 10.4 When things go wrong

- A voice that fails or is out of quota is marked absent with the reason. The council continues
  with two or more answers; with fewer it stops and says why.
- If the chair fails, the highest-ranked remaining voice chairs, and the decision says so.
- Cancelling interrupts every open turn and keeps what was answered.
- After a restart, an unfinished council is rebuilt from events; interrupted turns are retried
  once, as team turns are.

### 10.5 Where councils start

- Today's composer, in Council mode.
- **Second opinion** in a thread: one or two voices from other providers check the last answer
  (Quick poll). Their notes appear folded under that answer: "Codex agrees and adds ...",
  "Antigravity disagrees: ...".
- **Plan review** in the team room: the council reads the plan. Its concerns appear on the plan
  with one button that sends them back to the lead as feedback.
- A stuck team task: "Ask the council".
- The command palette.

### 10.6 Proof

Reducer and prompt tests in core; engine integration tests with the Replay provider covering all
three formats, an absent voice, a failed chair, cancel and restart; one e2e spec that runs a
Replay council from Today to a decision and promotes it to a thread; a test that the cross-check
prompt contains no model or provider name.

## 11. Usage: everything on this PC

### 11.1 Sources

| Tool        | Where                                                                | What is read                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/projects/**/*.jsonl`                                      | Rows with `type: "assistant"` and `message.usage`: tokens in, out, cache read, cache write; `message.model`; `timestamp`; `sessionId`; `cwd`. Counted once per `message.id` + `requestId` across all files, keeping the last (forked sessions repeat rows in a second file). Rows with model `<synthetic>` are skipped.                                                                       |
| Claude Code | `~/.claude/stats-cache.json`                                         | `dailyModelTokens` only, and only for days older than the oldest transcript still on disk. Such days are marked "summary only".                                                                                                                                                                                                                                                               |
| Codex       | `~/.codex/sessions/**/rollout-*.jsonl`, `~/.codex/archived_sessions` | `session_meta` (id, `cwd`, `originator`), `turn_context` (model), and `event_msg` rows of type `token_count`: each step is the growth of `total_token_usage` since the previous such row in the same file, dated by the row. `last_token_usage` is never summed: rows repeat, and summing it reads about 1% high on this PC. Cached input is subtracted from input and counted as cache read. |
| OpenCode    | `~/.local/share/opencode/opencode.db` (opened read-only)             | `message.data` JSON of assistant messages: model, provider, tokens, time and the cost OpenCode recorded.                                                                                                                                                                                                                                                                                      |
| Antigravity | none for tokens                                                      | Limits only, from `agy usage --json` as today. Tokens shown are the ones Chorus counted itself.                                                                                                                                                                                                                                                                                               |
| Chorus      | its own usage records                                                | Used for tools with no records of their own, and to know which sessions were Chorus's.                                                                                                                                                                                                                                                                                                        |

Verified on this PC: Claude Code transcripts have the fields above; Chorus's Claude turns are
saved there (`sessionArgs()` does not pass `--no-session-persistence`); Codex records carry
`originator: "chorus"` for Chorus sessions. So Chorus turns are already inside the tools' totals
and are never added again.

### 11.2 Rules

1. A tool's own records are the truth for that tool. Chorus's own records count only for a tool
   that has none (Antigravity today).
2. "Via Chorus" is found by matching session ids. Chorus keeps only the latest session id per
   thread today and loses it when a thread is deleted, so v0.2 adds a small table that records
   every session id Chorus starts (thread, tool, session id, first seen) and never deletes from
   it. It is filled from surviving threads when the migration runs. Codex also marks its own
   records with `originator: "chorus"`, which works for all history. The page states the date from
   which the share is exact; before it, the share can read low. It is a share of the total, never
   an addition.
3. Only counts are stored: no message text, ever.
4. Files are read, never written. The OpenCode database is opened read-only and a busy database
   is retried, not forced.
5. API-equivalent value uses the price table and the owner's custom prices; OpenCode's recorded
   cost wins where present. A price gains an optional cache-write rate (when absent, the input
   rate is used). The price table is checked against each provider's published prices as its own
   task, never filled from memory, and records the date checked. A model with no price is left out
   of the value and named in one line with a "set a price" action; today `priceForModel` silently
   prices it at zero, which changes on purpose.
6. Folder locations default to the standard ones and can be overridden by `APP_CLAUDE_CONFIG_DIR`,
   `APP_CODEX_HOME` and `APP_OPENCODE_DATA_DIR`, read in `src/config.ts` only.
7. Output tokens always include reasoning tokens; the reasoning figure is an "of which". Where a
   tool reports them apart (OpenCode), they are added into output.

### 11.3 Reading without slowing the app

- Reading runs in a worker thread so agent streams are never blocked. Transcript files can be
  tens of megabytes with single lines of several megabytes.
- A table remembers, per file, its size, modified time and how far it was read. The next pass
  reads only what was appended. A file that shrank or was replaced is read again from the start.
- Lines are parsed only if they contain the marker text for a usage row.
- Passes run at server start, when the Usage page opens, on `usage.rescan`, and every ten minutes
  while the page is open.
- Rows go into a new SQLite table `external_usage` keyed by tool, session and message, so history
  survives even after a tool deletes its old transcripts (Claude Code removes them after about 30
  days by default). The migration only adds tables.

### 11.4 Contract (orchestrator)

`usage.history` is replaced by:

```ts
"usage.summary": { range: "today" | "7d" | "30d" | "90d" | "all" } -> {
  generatedAt, range,
  totals: Amounts & { sessions: number; activeDays: number; viaChorus: Amounts },
  bySource: Array<{ source, amounts: Amounts, viaChorus: Amounts, sessions: number,
                    coverage: { since: string | null; lastReadAt: string | null;
                                detail: "per_message" | "daily_summary" | "chorus_only" | "limits_only";
                                note: string | null;
                                viaChorusExactSince: string | null } }>,
  byDay: Array<{ date: string; bySource: Record<source, Amounts> }>,
  byModel: Array<{ source, model, amounts: Amounts }>,
  byProject: Array<{ path: string; projectId: string | null; amounts: Amounts }>,
  unpricedModels: string[],
}
"usage.rescan": {} -> { started: boolean }

Amounts = { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens,
            totalTokens, valueUsd: number | null }
```

### 11.5 Layers

- Domain: `domain/usage/externalUsagePort.ts` (the port), `usageSummaryService.ts` (merging,
  ranges, via-Chorus matching, pricing). Pure, unit tested.
- Infrastructure: `infrastructure/usage/claudeCodeUsageReader.ts`, `codexUsageReader.ts`,
  `opencodeUsageReader.ts`, `usageScanWorker.ts`, and the store migration.
- Tests use made-up fixture files under `apps/server/tests/fixtures/usage/`. No real transcript is
  ever copied into the repo.

### 11.6 Proof

- Unit tests per reader: duplicates, a file that grows, a file that shrinks, a broken line, an
  unknown model, a locked database.
- An integration test through `createApp()` that a Chorus session's rows count once and show up
  under via Chorus.
- A script `scripts/check-usage-totals.mjs` that recomputes totals by a different route from the
  page: it reads every file whole with no remembered positions, and for Codex it takes each
  session's final `total_token_usage`. The page's totals for the same sessions must equal it. The comparison with
  `stats-cache.json` is reported, not enforced (that file is a cache and can lag).

## 12. The shell: Tauri instead of Electron

### 12.1 Shape

```
Chorus.exe (Tauri 2, Rust, small)
  |- opens one WebView2 window at http://127.0.0.1:<port>/#token=...
  |- starts and watches:  node.exe  server/index.js   (the same server as today)
  |- tray icon, single instance, window memory, notifications, updates
```

- The Tauri app is a new package, `apps/shell` (amended 2026-12-09, ADR 018: `apps/desktop` keeps
  the Electron app until the parity list passes and the owner approves its removal). Rust lives in
  `apps/shell/src-tauri/`, with one module per job (`server.rs`, `tray.rs`, `notify.rs`,
  `window.rs` and others). `src-tauri` is Tauri's fixed folder name and a recorded exception to
  the `src/` rule. The spike's measured numbers are in `docs/research/tauri-spike.md`.
- The server runs on a bundled copy of Node 24 (88 MB unpacked, about 30 MB compressed,
  estimate), no longer on Electron's Node. The server bundle targets Node 24.
- The window uses the normal Windows frame with its caption coloured to match the page. A custom
  title bar is left for later because it costs the snap-layout menu and needs page-to-shell calls.
- The page needs no calls into the shell. That keeps the web UI identical in the shell, a browser
  and on a phone. The shell moves the page to a route (the tray's New thread and Settings, a
  notification click) by navigating the window, as the Electron shell does today.

### 12.2 How the shell and server talk (replaces ADR 010)

Node IPC does not exist between Rust and Node, so the same messages move to the server's standard
streams when `APP_SHELL_STDIO=1`:

- Server to shell, one JSON object per line on stdout: `{"type":"chorus.ready","port":N}` once
  listening; `{"type":"chorus.notify","id","title","body","route"}` when the owner should be told
  something.
- Shell to server on stdin: `{"type":"chorus.shutdown"}`, and
  `{"type":"chorus.window","focused":true}` whenever the window gains or loses focus. Stdin
  closing means the shell died, and the server shuts down in the same orderly way.
- Server to shell: `{"type":"chorus.busy","working":N}` whenever the number of working agents
  changes, so the shell can ask before quitting without knowing anything else.
- The shell checks `/api/health` before showing the window, as today.
- Last resort on exit: the server and everything it started live in a Windows job object that
  closes with the shell, so no agent process is left behind.

The logic that decides when to notify (today `notificationWatcher.ts` in the Electron code) moves
into the server as a domain service with tests, together with its two rules: no notification
while the window is focused, and none when the owner has turned them off in preferences. Rust only
displays what it is told.

### 12.3 What must still work (the parity list)

Each line becomes a check in the shell's smoke test.

1. A second launch focuses the running window.
2. Window size, position and maximised state are remembered.
3. Tray icon with Open, New thread, Settings and Quit, as today; closing the window with the tray
   present keeps Chorus running.
4. With `APP_QUIT_MODE=confirm`, quitting asks first, as today (the default stays a direct quit).
5. If the server stops, an error box says so and Chorus quits, as today. Offering a restart is an
   improvement listed in section 13, not part of parity.
6. Links to other sites open in the default browser; the window never leaves the app.
7. Notifications for approvals, questions, plans, results and finished threads. Clicking one
   brings the window forward and opens that exact item, as today. Whether Tauri can receive a
   click on a Windows notification is unproven, so the spike in 12.5 must show it working. If it
   cannot, that is reported to the owner before the shell work goes on; it is not quietly dropped.
8. The data folder is the exact folder v0.1.x used, passed to the server explicitly.
9. No console window flashes at start.
10. With Node removed from PATH the installed app still runs.

### 12.4 Packaging and updates

- `tauri build` produces a per-user NSIS installer. `scripts/package-windows.mjs` builds the web
  UI, bundles the server (target Node 24), and copies `node-pty`'s native files and `node.exe`
  into the app's resources.
- The README one-liner stays: it downloads the installer and runs it silently. On first upgrade
  it removes the v0.1.x Electron folder after the new app starts once.
- Updates in the app (section 13.2) use Tauri's updater with a free self-made signing key kept on
  this PC, outside the repo.
- Smoke tests drive the real window through WebView2's debugging port with Playwright.

### 12.5 Order and proof

1. The orchestrator reads the docs of the current Tauri 2 release, picks the plugins (single
   instance, window state, notification, updater, opener; the tray is built in), pins them, fetches
   them and commits the lock file, so workers need no network.
2. A spike measures the real installer size, installed size, idle memory and start time against
   v0.1.2, proves that a click on a notification reaches the app, and records the results. The
   estimates above are unverified until then.
3. The server gains the stdio protocol with tests, while the Node IPC path still works.
4. The Tauri shell reaches the parity list.
5. Only then are the Electron sources and dependencies removed (decision D2).

## 13. Other upgrades

1. **Hand off at a limit.** When a thread's provider is near its limit, the owner can continue on
   another provider. Chorus builds the hand-off note from events with no model call (the goal,
   the current todo list, files changed, the last answer) and opens a new thread on the other
   provider in the same worktree, linked to the old one.
2. **Updates in the app.** About shows the installed and the latest version and updates in one
   click.
3. **Search everything.** Find text across all threads, councils and team chats from the command
   palette (SQLite full-text search; FTS5 works in `node:sqlite` on Node 24.17, checked on this PC).
4. **What the team learned.** After a run, the lead writes three to five short lessons (what
   failed review and why). They are stored per project and given to the lead next time.
5. **Shortcut sheet.** `?` opens one sheet with every shortcut; shortcuts otherwise live in
   tooltips.
6. **Speed budgets.** Start to usable window, typing delay in a long thread and idle memory are
   measured before and after, and the numbers are written down.
7. **Re-planning mid-run** by the lead, beyond adding single tasks.
8. **Recover from a stopped server.** Offer a restart in the window instead of only an error box.

## 14. Contract changes at a glance (orchestrator only)

| Area     | Change                                                                                                                                                                                                                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Groups   | `Group`, `GroupMember`, `compileGroup`, `describeGroup`; preferences `groups`, `defaultGroupId`                                                                                                                                                                                                                                                                                 |
| Team     | `teams.create` (+`groupId`, `options`, `plan`), `teams.pause`, `teams.resume`, `teams.addTask`, `teams.pickWinner`; status `paused`; `budget`; `reviewIsolation`; verdict `acceptance` and `readOnly`                                                                                                                                                                           |
| Council  | `packages/core/src/council/`: schemas, blocks, prompts, `reduceCouncil`; `councils.*` RPC; council topic; councils in the shell snapshot                                                                                                                                                                                                                                        |
| Usage    | `usage.summary`, `usage.rescan` replace `usage.history`                                                                                                                                                                                                                                                                                                                         |
| Shell    | In the shell snapshot: `attention` (one list of everything that needs the owner: approvals, questions, plans, results, stuck tasks and workflow questions, each carrying what is needed to answer it in place), progress counts on each team run, councils per project, thread `activity`, thread `seenAt` (if nothing equivalent exists). Thread `parent.kind` gains `council` |
| Prices   | `ModelPrice` gains optional `cacheWritePerMillion`; an unknown model has no price instead of a zero price                                                                                                                                                                                                                                                                       |
| Backends | `Backend` model; `backends.*` RPC (list, save, remove, clone, test, reveal, useEverywhere, importSwitchboard); a profile may name a backend; provider identity is the backend, not the CLI                                                                                                                                                                                      |
| Timers   | `Timer` model; `timers.*` RPC (list, create, sendNow, retry, cancel, cancelAll, targets, focusTarget); pending timers in the shell snapshot                                                                                                                                                                                                                                     |

Every new field that old saved data lacks is optional when read, as `pipeline` and `finalization`
already are.

## 15. Workstreams, order and who does what

| #   | Stream                                                                       | Depends on           | Mostly built by                                    |
| --- | ---------------------------------------------------------------------------- | -------------------- | -------------------------------------------------- |
| S0  | Design law: look gate, prototype, DESIGN.md, LEDGER.md                       | owner's pick         | Orchestrator                                       |
| S1  | Shell: stdio protocol, Tauri app, packaging, smoke tests                     | nothing              | Sol (Rust and scripts)                             |
| S2  | Usage: readers, store, service, contract                                     | nothing              | Sol; page by Sonnet after S0                       |
| S3  | UI foundation: tokens, primitives, frame, Today, thread, Inspector, settings | S0                   | Sonnet; Haiku for mechanical swaps                 |
| S4  | Groups: core model, settings page, pickers                                   | core by orchestrator | Sonnet                                             |
| S5  | Team engine: 9.1 to 9.10                                                     | core by orchestrator | Sol                                                |
| S6  | Team room                                                                    | S0, S5               | Sonnet                                             |
| S7  | Council: core, engine, screen, entry points                                  | S0, 9.6              | Orchestrator (core), Sol (engine), Sonnet (screen) |
| S8  | Other upgrades (section 13)                                                  | S1, S3               | mixed; OpenCode for independent pieces             |
| S9  | Release: ADRs, README, installer, notes                                      | each release         | Orchestrator                                       |
| S10 | Backends (section 19)                                                        | core by orchestrator | Haiku (ports), Sonnet (session wiring)             |
| S11 | Timers and the floating orb (section 20)                                     | S1, S3               | Haiku (ports), Sonnet (orb window)                 |

Update 2026-12-09, the owner's routing: Haiku builds most tasks and Sonnet builds the hard ones.
The "Mostly built by" column above is replaced by the H and S marks in the build plan. The
orchestrator still owns the design law, `packages/core` and every review. A Haiku task changes about
three files at most, names them, shows the code shapes it must match and lists the exact commands
that prove it.

Releases:

- **v0.2 "Foundation"**: S0, S1, S2, S3, S4, S10. The app looks new, runs without Electron, shows
  real usage, has groups and backends.
- **v0.3 "Group work"**: S5, S6, S7, S11. Team runs proven live; the council; timers and the orb.
- **v0.4 "Reach"**: S8 and the ideas in section 21.

Every release passes, in this order: setup, build, lint, test, e2e, design assertions, shell
smoke, packaged smoke with Node off PATH. v0.3 adds the recorded live team run. Publishing a
release is asked for each time; it is never implied by this approval.

The orchestrator reviews every worker diff itself, merges, and never accepts a worker's summary as
proof.

## 16. Decisions made for the owner (approving this document accepts them)

| #   | Decision                                                                                                                                                                           | New ADR                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| D1  | Tauri 2 shell with the Node server beside it                                                                                                                                       | 018 (replaces 010, amends 003, 015)            |
| D2  | Electron code and dependencies are deleted once the parity list passes                                                                                                             | 018                                            |
| D3  | Usage shows totals across tools; both tokens and API-equivalent value; Chorus as a share, never added twice                                                                        | 019                                            |
| D4  | The look follows Trim's design rules, adapted (section 7.6); fonts are bundled; the glass chrome of ADR 017 is retired                                                             | 020 (replaces the look parts of 006, 016, 017) |
| D5  | Reviewers and council voices may be kept read-only by isolation when the tool has no Plan mode, including tools that never ask (OpenCode), which only the throwaway worktree holds | 021 (amends 011)                               |
| D6  | Groups replace Routing and Team defaults as the main setting                                                                                                                       | 022                                            |
| D7  | Council as a first-class mode with anonymous cross-check                                                                                                                           | 023                                            |
| D8  | Three releases: v0.2, v0.3, v0.4                                                                                                                                                   | none                                           |
| D9  | The UI stays in English; Korean text renders in bundled Pretendard                                                                                                                 | none                                           |
| D10 | The live team proof spends real subscription quota (about 15 to 25 agent turns across two providers)                                                                               | none                                           |
| D11 | An update-signing key (free, self-made) is kept on this PC outside the repo                                                                                                        | 018                                            |
| D12 | Backend tokens are stored encrypted for this Windows user, never logged, never sent to a paired device                                                                             | 024                                            |
| D13 | "Use everywhere" edits the tools' own settings files, as Switchboard does, with a backup first                                                                                     | 024                                            |
| D14 | Timers can type into other apps' consoles (the Orca Timer helper), only to targets the owner picked                                                                                | 025                                            |
| D15 | Haiku builds most tasks, Sonnet the hard ones (owner, 2026-12-09)                                                                                                                  | none                                           |

## 17. Risks and things not yet verified

- Size, memory and start-time gains from Tauri are estimates until the spike (12.5).
- Receiving a click on a Windows notification from Tauri is unproven; parity needs it, and the
  spike must settle it first.
- `node:sqlite` and `node-pty` have run packaged only under Electron's Node 22; Node 24 packaged
  is unverified.
- Driving WebView2 with Playwright over its debugging port is documented by Microsoft but untried
  here.
- Other tools can change their file formats. Each reader skips what it cannot read, reports how
  many rows it skipped, and the page says when a tool's numbers look incomplete.
- A first read of several gigabytes of transcripts may take a minute; the page shows progress.
- Isolated review is as risky as a builder, not safer (9.6).
- A council of three with cross-check costs seven turns; the cost is shown before it starts.
- WebKit on macOS and Linux may render some CSS differently; untested.

## 18. Left to the builder

File and component structure inside a feature; test names; which Tauri calls each Rust module uses, after reading the docs of the pinned version (never from
memory); the exact wording of prompts outside the blocks defined here; how the Today
lists are sorted within a section; the library used to compare screenshots.

## 19. Backends (the Switchboard features)

Source: the owner's Switchboard app in `C:\Side projects\api` (shortcut "Switchboard" on the
Desktop). It switches each coding CLI between its official account and saved custom providers.

### 19.1 What Switchboard does, all of which Chorus takes over

1. For each of Claude Code, Codex CLI, OpenCode and Qwen Code: choose the official account or a
   saved custom provider.
2. A custom provider has a name, base URL, model name, auth token and maximum context length, plus
   one option per tool (Claude: token or API key; Codex: Responses or Chat wire format; OpenCode:
   OpenAI-compatible or Anthropic; Qwen: protocol and auth type).
3. Selecting one rewrites that tool's own global settings file so the tool uses it from any folder:
   `~/.claude/settings.json`, `~/.codex/config.toml`, `~/.config/opencode/opencode.jsonc`,
   `~/.qwen/settings.json`. Other settings in those files are left untouched, the write is atomic,
   and a one-time backup is made first. Going back to the official account restores the model that
   was set before.
4. Per tool: installed or not, version, settings path, sign-in state with account and plan labels,
   what is active now, and a warning when a shell environment variable would override the file.
5. A button that opens a terminal to sign in to the official account.
6. A connection test for a provider: reachable, token accepted, how long it took.
7. Create, edit, clone and delete providers; tokens are masked, with an explicit reveal.

### 19.2 In Chorus

A saved custom provider is a **backend**. Settings, Providers shows each tool with its account
state and its backends. A backend can be used in two ways:

- **In Chorus.** A Chorus provider profile names a tool and a backend. "Claude Code on my account"
  and "Claude Code on GLM" are then two profiles that can run at the same time, and each can be a
  member of a group. Chorus passes the backend to that one session when it starts the tool (through
  environment variables or start-up options), and does not touch the tool's global file.
- **Everywhere.** The Switchboard behaviour: write the tool's global settings so the tool uses this
  backend from any terminal. The page says plainly which backend is in effect everywhere, and that
  this writes the token into the tool's own settings file.

Additions that Switchboard does not have:

- **Import.** One button reads `~/.switchboard/state.json` and brings its providers and selections
  in. Tokens go straight into Chorus's encrypted store and are never shown.
- **Independence follows the backend.** For "a reviewer on a different provider" (section 9.6), the
  provider is the backend, not the tool: Claude Code on GLM may review Claude Code on the owner's
  Claude account. This amends ADR 011 together with D5.
- **Usage.** Sessions on a custom backend show up in that tool's records under their own model
  names, and get a price through the existing "set a price" action.

### 19.3 Rules

1. Tokens are stored encrypted for the current Windows user (DPAPI). They never appear in logs,
   events, error messages, the shell snapshot or anything sent to a paired device. Every result
   carries a masked token. Reveal works only from the host itself.
2. Writing a tool's settings file follows Switchboard's rules exactly: it changes only the keys it
   owns, and every other key and value is kept. The JSON files (Claude, Qwen) are written back in
   two-space form with Unix line endings, as Switchboard does; the TOML and JSONC files (Codex,
   OpenCode) are edited in place, so their comments and layout stay. The write is an atomic rename
   with one backup before the first change. A byte-order mark at the start of a file is removed
   before patching and not written back.
3. The pure patchers (`claudeConfig`, `codexConfig`, `opencodeConfig`, `qwenConfig`, `validation`)
   and their tests are copied from the owner's `@switchboard/core` into
   `apps/server/src/domain/backends/` and adapted to this repo's module rules. The adapters go in
   `apps/server/src/infrastructure/backends/`.
4. This does not break the v1 rule against lifting credentials from the tools: a backend's token is
   one the owner typed in for their own provider.

### 19.4 To verify before building the "In Chorus" path

For each tool, whether a backend can be set for one session without touching the global file, and
what wins when both are set: Claude Code by environment variables; Codex by `-c` overrides, also in
app-server mode; OpenCode by a config path or content variable; Qwen by environment variables.
Where one session cannot be given its own backend, that tool offers "Everywhere" only, and the page
says so. Whether Qwen Code can be driven in threads (it needs ACP) is checked the same way; if not,
Chorus manages its backend but does not run it.

### 19.5 Proof

The copied unit tests pass in place; an integration test saves, tests, selects and removes a
backend against temporary home folders and checks that every key the patcher does not own keeps its
value, and that comments in the TOML and JSONC files survive; a
test that no RPC result, event or log line contains a token; a session test per tool that the
backend reaches the started process.

## 20. Timers and the floating orb (the Orca Timer features)

Source: the owner's Orca Timer in `C:\Side projects\orca messages` (shortcut "Orca Timer" on the
Desktop). It sends a message to terminals at a set clock time and shows a floating countdown.

### 20.1 What Orca Timer does, all of which Chorus takes over

1. A timed message: text, one or more targets, and a clock time (12-hour with AM/PM or 24-hour; a
   time already past means tomorrow) or a delay from now.
2. States: scheduled, sent, partly sent, cancelled, failed, with a result per target. Send now,
   retry, cancel one, cancel all.
3. Targets: Orca terminals (through the `orca` CLI), and any visible Windows console (typed into
   its input without taking focus, by the small C# helper in `native/win-console-helper.cs`). The
   console a command was started from is preselected. A target can be brought to the front.
4. Each target shows its title, project, branch, a preview, which agent runs in it, and whether it
   is connected.
5. Pending timers survive a restart, and a watchdog fires timers that slept through a Windows
   sleep.
6. A floating, draggable, always-on-top round widget with a live countdown ring that opens into a
   small panel; a full dashboard page; a tray entry; a Desktop shortcut.
7. A `timer` command (start, stop, status) usable from any folder.

### 20.2 In Chorus

- **Targets grow.** A Chorus thread (the message is sent as a turn, with the existing queue, steer
  or interrupt choice), a team run's chat, a terminal in the Inspector, an Orca terminal, any other
  Windows console.
- **Triggers grow.** At a clock time, after a delay, and **when a subscription's limit resets**
  (Chorus knows the reset times), for example "send 'continue' to this thread when Claude resets".
- **Where it lives.** A clock button in every composer ("Send later"); a Timers page (`/timers`)
  with a countdown ring per timer, the target picker and history; pending timers on Today's rail.
- **The orb.** A second, small Tauri window: round, always on top, draggable, remembered position.
  It shows the next timer's countdown ring, the mark's current behaviour, and a dot when something
  needs the owner. Clicking it opens a compact panel: upcoming timers, a quick new timer, and the
  first items that need the owner, answerable there. It is drawn by a normal page (`/widget`), in
  Chorus's look (no glass). It is switched on from the tray or Settings.
- **A command.** Settings offers to install a `chorus` command: `chorus timer` opens the orb with
  the calling console preselected, `chorus timer add "text" --at 03:00` or `--in 25m`, and
  `chorus status`.
- History is kept (Orca Timer keeps only pending timers).

### 20.3 Rules

1. The timer logic (`src/domain/clockTimer.ts` and its tests) is copied from the owner's project
   into `apps/server/src/domain/timers/` and adapted; its clock rules, states and watchdog stay as
   they are. Timers are stored in SQLite.
2. The Orca and Windows-console adapters and the C# helper are copied into
   `apps/server/src/infrastructure/timers/` and `apps/server/native/`. The helper is compiled when
   packaging; if the compiler is missing, the build still succeeds and other consoles are simply
   not offered, as today.
3. Typing into another app's console happens only for a target the owner picked for that timer.
4. The orb is the one page that may ask the shell for something (moving its own window). Opened in
   a browser it is just a small page.

### 20.4 Proof

The copied unit tests pass in place; an integration test through `createApp()` creates, fires (with
a fake clock), retries and cancels timers against a fake target and survives a restart; a test for
the reset trigger with a fake limit; the shell smoke test opens the orb, drags it and reads the
countdown.

## 21. More ideas added on 2026-12-09

1. **Model scorecard.** From finished team tasks: per model, how often its work passed review the
   first time, its average score, turns used. Shown in Groups to help set who is light, standard
   or heavy. Pure arithmetic on stored verdicts.
2. **Pace warning.** From usage history: "at this pace Codex's weekly limit runs out on Wednesday".
   Shown on the limit line and in Usage.
3. **Recipes.** Saved prompts with blanks ("Fix the failing test ...") and saved team plans, run
   from the composer or the palette.
4. **While you were away.** Opening Chorus after an hour or more shows one short card: what
   finished, what failed, what waits.
5. **Council reviews a pull request.** Pick a pull request; the voices review it; the owner chooses
   which notes are posted as comments (existing pull request commands).
6. **A soft sound** when something needs the owner. Off by default.
7. **Export** a thread, a council decision or a team result as Markdown.

All seven ship in v0.4 except the scorecard, which ships with Groups once team history exists.
