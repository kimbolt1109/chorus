# Uriel terminal workbench

Date: 2026-12-21
Status: in progress
Owner: Uriel

## Goal

Give Uriel a terminal app that feels like Claude Code or OpenCode: one command, a thread-first
screen, a composer, streaming turns, inline tool cards and approvals, and every capability the web
workspace has — without opening a browser.

Today `apps/tui` is a supervision dashboard. It can read six tabs and approve or deny, but it cannot
create a thread, send a message, render a transcript, answer a question, see a diff, or change a
setting. This plan turns it into a workbench and keeps the dashboard as a second view.

## Decisions

1. **The terminal stays a client of the server.** Provider adapters, SQLite, pty sessions and Git
   live in `apps/server`; duplicating them in the TUI would double every adapter. `apps/tui` keeps
   importing `@chorus/core` only ([ADR 035](../../adr/035-terminal-workbench.md)).
2. **`uriel` boots its own server** on an ephemeral port when none is given, then connects with the
   token the server prints. `--server <url>` and `--token` attach to one that is already running,
   `--no-start` forbids spawning. This is what makes it one command.
3. **No new runtime dependencies.** The renderer is a frame buffer with row diffing, built on the
   existing `ui/ansi.ts` primitives. Everything that decides what to draw is a pure function with a
   test, matching the current `apps/tui` style.
4. **`uriel` opens the workbench; `uriel dashboard` keeps today's six-tab view.** The dashboard's
   tests stay valid, and fleet supervision remains available.
5. **Terminal chords are fixed in Phase 1.** Settings → Keybindings is read in Phase 5; until then
   the workbench uses the chords its `?` overlay lists.

## Architecture

```
uriel
 ├─ config.ts               env, flags, autostart switch
 ├─ bootstrap/serverProcess  spawn server, read the launch line, stop it on exit
 ├─ client/urielClient       existing WS + HTTP client (adds attachment upload)
 ├─ app/
 │   ├─ state.ts             AppState, pure reducers over the core event appliers
 │   ├─ keymap.ts            key + context → command id (table driven, pure)
 │   ├─ actions.ts           RPC calls and subscription wiring
 │   └─ workbench.ts         the terminal loop: raw mode, resize, paint, restore
 ├─ views/
 │   ├─ layout.ts            header, sidebar, transcript, composer, status bar
 │   ├─ sidebar.ts           threads grouped Working/Pinned/projects/Snoozed/Settled
 │   ├─ transcript.ts        TurnItem cards, run separators, live output
 │   ├─ composer.ts          draft, slash menu, mentions, mode and model chips
 │   └─ overlays.ts          palette, model picker, approval, question, diff, help, confirm
 └─ ui/
     ├─ ansi.ts              existing primitives
     ├─ frame.ts             width/height-fitted frames and row-diff writes
     ├─ theme.ts             glyphs and palette, truecolor → 256 → 16 fallback
     ├─ textInput.ts         cursor, history, multi-line, paste
     └─ markdown.ts          headings, lists, fences, inline code and emphasis
```

Data flow: stream snapshots and events land in `AppState` through the appliers already exported by
`@chorus/core` (`applyShellEvent`, `applyThreadEvent`, `applyTeamEvent`, …), the keymap turns keys
into commands, actions perform RPC, and every state change repaints the frame. Nothing in a view
touches the network.

## Feature parity

Every screen in `apps/web` with its terminal equivalent. "Built" means it works in `apps/tui`
today; the last column names what deliberately stays in the browser.

| Web surface                                   | Terminal equivalent (built)                                                                                                                                                                                                                                                                                            | Not in the terminal                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Sidebar threads, pins, groups, snooze, settle | Same groups; `j`/`k` then `Enter`; pin and settle via the palette, `/pin`, `/settle`                                                                                                                                                                                                                                   | `z` snooze, `Shift+J/K` reorder, drag               |
| Thread transcript                             | Scrolling viewport, follow-tail, `Ctrl+F` find, `z` / `Shift+Z` open or close the steps                                                                                                                                                                                                                                | jump to a specific turn                             |
| Composer, send/queue/steer/interrupt          | Multi-line draft, `Enter` queue, `Ctrl+Enter` steer, `Esc` stop, own history                                                                                                                                                                                                                                           | clipboard image paste                               |
| Slash commands                                | `/plan /ask /edits /full /auto /model /new /fork /diff /revert /attach /rename /pin /settle /archive /delete /usage-limits /clear /section /teams /councils /layers /workflows /schedules /timers /usage /settings /files /pr /terminal /help /exit /quit`                                                             | `/open`                                             |
| Approvals                                     | Dock with `y` allow once, `a` allow always, `n` deny, `N` always deny, `Esc` deny and stop; detail and diff shown                                                                                                                                                                                                      | risk badges                                         |
| Agent questions                               | `1-9` picks a choice (multi-select toggles), `Enter` next or send, `Esc` skip, free text typed in the composer                                                                                                                                                                                                         | —                                                   |
| Permission modes                              | Mode chip; `Ctrl+T` or `Alt+M` cycles supported modes; `/plan /ask /edits /full /auto` set one                                                                                                                                                                                                                         | —                                                   |
| Model picker                                  | `Ctrl+P` or `/model`: search, filter, `Enter` switch; one row per model and effort                                                                                                                                                                                                                                     | stars and recents ordering                          |
| Command palette                               | `Ctrl+K` over actions and threads                                                                                                                                                                                                                                                                                      | model rows (use `Ctrl+P`)                           |
| New thread, scratch thread, worktree          | `/new` wizard: project, provider, model, mode, worktree; a typed message is sent as the first message                                                                                                                                                                                                                  | editing the title in the wizard                     |
| Fork, revert, archive, delete                 | `/fork`, `/revert` (confirm), `/archive` (confirm), `/delete` (confirm)                                                                                                                                                                                                                                                | undo toast                                          |
| Providers and quota                           | `/usage-limits`; `/settings` shows each provider's quota windows                                                                                                                                                                                                                                                       | rail meters                                         |
| Diff panel                                    | `/diff` pager over the whole diff; `]` cycles uncommitted → last turn → whole thread → vs base                                                                                                                                                                                                                         | whitespace toggle, line comments, commit actions    |
| Files browse, read, edit, save                | `/files`: search, read with cache, `e` edits in `$EDITOR` / `notepad.exe`, mtime guard                                                                                                                                                                                                                                 | inline editor, HTML/CSV preview                     |
| Terminals (pty)                               | `/terminal`: real pty through the server, keys pass through, resizes, `Ctrl+]` detaches                                                                                                                                                                                                                                | xterm.js features (search, links)                   |
| Pull requests                                 | `/pr`: list, detail (checks, comments, files), `c` comment, `m` merge with method, `l` link, `o` open in browser                                                                                                                                                                                                       | inline diff comments                                |
| Preview proxy                                 | none; the iframe is browser-only                                                                                                                                                                                                                                                                                       | whole feature (see below)                           |
| Team runs                                     | `/teams`: run list, live tasks and messages, `a` approve plan, `x` reject, `f` finish (merge / PR / keep branch), `b` feedback, `p` post, `1-9` retry task, `s` skip task, `c` cancel, `Enter` conductor thread                                                                                                        | plan editing, task reassignment, DAG graph          |
| Councils                                      | `/councils`: list, seats and decision text, `n` start (question + format), `f` follow-up, `c` cancel                                                                                                                                                                                                                   | editing seats, per-answer evidence, ADR draft       |
| Layers and scorecard                          | `/layers`: layers, connectors, active handoffs, scorecard; `g` toggles GrokBot                                                                                                                                                                                                                                         | team suggestion, handoff history                    |
| Workflows, runs, questions                    | `/workflows`: workflows, runs and open questions in one list; `s` start, `t` toggle, `d` delete, `u` resume run, `x` cancel run, `Enter` answer a question or open a step thread                                                                                                                                       | workflow step/trigger editor                        |
| Scheduled tasks                               | `/schedules`: list, delivery history; `n` create (name, prompt, when), `r` run now, `t` toggle, `x` delete                                                                                                                                                                                                             | editing an existing schedule                        |
| Timers, history                               | `/timers`: upcoming, needs a look, history; `n` create (message, minutes, target), `c` cancel, `r` retry, `s` send now, `x` cancel all                                                                                                                                                                                 | limit-reset triggers, team/console targets          |
| Settings                                      | `/settings`: providers (`p` probe, `q` quota, `e` enable, `x` remove), backends (`t` test, `u` use everywhere, `v` reveal, `x` remove, `i` import), 12 typed preferences (toggle or cycle), maintenance (`d` dry run, `k` reclaim or stop child, diagnostics), devices (`n` pairing code, `w` file writes, `v` revoke) | keybindings editor, About, auto-settle days, prices |
| Usage page                                    | `/usage`: totals, by tool, by model, day bar chart, `1-5` range, `s` rescan                                                                                                                                                                                                                                            | price override dialog, by-project                   |

Deliberately not terminal-native:

- **Preview iframe**: the proxy exists to sandbox a browser. There is no `/preview` command; the
  preview page stays in the web app.
- **Pairing QR image**: `/settings` prints the pairing code and URLs; the phone scans the QR from
  the web page.
- **Orb widget, component showcase**: browser-only pages.
- **Drag to reorder, drag to drop files**: no drag anywhere; `/attach <path>` uploads a file.

## Phases

### Phase 1 — Workbench core (built)

- `bootstrap/serverProcess.ts`, `config.ts` autostart, `cli.ts` routing: `uriel` starts a server on
  an ephemeral port when none answers, reads its launch line, and stops it on exit;
  `uriel dashboard` keeps the old view; `--no-start`, `--url`, `--token` still attach.
- `ui/frame.ts`, `ui/theme.ts`, `ui/textInput.ts`, `ui/markdown.ts` — pure, tested.
- `app/state.ts`, `app/keymap.ts`, `app/actions.ts`, `app/workbench.ts` — shell and thread streams,
  live command output, history paging, the key state machine and the paint loop.
- `views/layout.ts`, `views/sidebar.ts`, `views/transcript.ts`, `views/composer.ts`,
  `views/dock.ts`, `views/overlays.ts` — every `TurnItem` type has a card; approvals, questions,
  palette, model picker, new-thread wizard, help and the diff pager are drawn.
- Slash commands: `/plan /ask /edits /full /auto /model /new /fork /diff /revert /attach /rename
/pin /settle /archive /delete /terminal /usage-limits /clear /help /exit /quit`.
- Still unbuilt inside Phase 1: the pty terminal tab and the files editor (they are Phase 2), and
  a find-in-transcript bar.

### Phase 2 — Workspace panel (built)

- `/files`: file search, read with a content cache, and edit in `$EDITOR` (or `notepad.exe` on
  Windows) with the mtime guard; the edited text is written back through `files.write`.
- `/pr`: open pull requests with the detail column (checks, comments, changed files), comment,
  merge (squash / merge / rebase), link or unlink the thread, open in the browser.
- `/terminal`: runs a real pty through the server's `terminals.*` RPC and the `terminal` topic.
  It leaves the alternate screen, passes every key through, resizes with the window, detaches on
  `Ctrl+]` and closes the terminal afterwards. With no project or thread it says so instead of
  failing.
- `/diff` scope pager and live command output were already in Phase 1.

### Phase 3 — Orchestration (built)

- `/teams`: one row per run with status and "needs you" badge; the detail column shows goal,
  conductor, plan summary, tasks and recent messages from a live `team` subscription. Keys:
  `Enter` opens the conductor thread, `a` approves the plan, `x` rejects with feedback, `f`
  finishes (merge / pull request / keep branch), `b` sends back feedback, `p` posts to the board,
  `1-9` retries a task, `s` skips a task, `c` cancels the run.
- `/councils`: list from `councils.list`, detail with seats, plan and decision text; `n` starts a
  council (question + format), `f` asks a follow-up, `c` cancels.
- `/layers`: topology (layers, connectors, active handoffs) and scorecard from the orchestration
  RPCs; `g` toggles GrokBot through `preferences.update`.

### Phase 4 — Automation and time (built)

- One shared `automation` subscription feeds `/workflows` and `/schedules`, applying events with
  `applyAutomationEvent`.
- `/workflows`: workflows, runs and open human questions in one list; `s` starts, `t` toggles,
  `d` deletes, `u` resumes a run, `x` cancels a run, `Enter` answers an open question or opens a
  step's thread.
- `/schedules`: scheduled tasks with their delivery history; `n` creates one from a form (name,
  prompt, when), `r` runs now, `t` toggles, `x` deletes.
- `/timers`: upcoming, needs-a-look and history from `timers.list`; `n` creates a timer (message,
  minutes, target), `c` cancels, `r` retries, `s` sends now, `x` cancels all after a confirm.

### Phase 5 — Settings and maintenance (built)

- `/settings`: providers (probe `p`, refresh quota `q`, enable `e`, remove `x`), coding tools and
  backends from `backends.list` (test `t`, use everywhere `u`, reveal token `v`, remove `x`,
  import from Switchboard `i`), typed preferences (`Enter` toggles a boolean or cycles an enum),
  maintenance (diagnostics, dry-run reclaim `d`, reclaim or stop a child `k`), and devices
  (pairing code `n`, toggle file writes `w`, revoke `v`).
- `/usage`: `usage.summary` totals, by-tool and by-model rows, a day bar chart, `1-5` switch the
  range and `s` rescans.

### Sections in the workbench

`Ctrl+G` opens a section switcher; `/section` and `/teams /councils /layers /workflows /schedules
/timers /usage /settings /files /pr /terminal` jump straight to one. `Ctrl+G` lists them, the
palette lists them, and `Esc` returns to the conversation. `Ctrl+F` searches the transcript.
Every section fills exactly its rectangle, takes `j`/`k`, `Enter`, its letter actions and `r` to
reload, and shows a loading line or an error instead of crashing.

### Launching from a folder (built)

- `uriel`, run in any directory, uses that directory as the workspace: the workbench registers it as
  a project (`projects.add`) if no project already contains it, reuses the parent project when run
  in a subfolder, and shows "Working in <project>" on the home screen. The first message starts a
  thread in that project (not scratch).
- `uriel --continue` / `-c` opens the most recently updated thread of the folder's project, or says
  there is none and leaves the composer ready.
- `uriel --resume` / `-r` opens a searchable picker of the folder's threads; `uriel --resume <id>`
  opens one by full id or unique prefix (refusing a thread that belongs to another project).
  `/resume` opens the same picker from inside the workbench.
- The default provider/model for a new thread now prefers a tool that is installed, signed in and
  reports models; an unprobed tool is probed once on demand before falling back. The project's
  default model and mode win when the provider supports them.
- `pnpm run install:cli` (or `node scripts/install-cli.mjs`) writes `uriel` shims (`.cmd`, `.ps1`,
  POSIX `sh`) into the npm global bin folder, which is on PATH, pointing at
  `apps/tui/dist/index.js` by absolute path. Rebuilding updates the command with no reinstall.

### Visual language (Uriel's own, 2026-12-22)

The first version followed OpenCode 2.6.6. The workbench now uses Uriel's identity from the web app:

- **Palette** (`ui/theme.ts`): the web app's night colours, painted edge to edge. Blue means
  interactive, gold means the owner is needed, and each coding tool keeps its own colour.
- **Flame and wordmark** (`ui/flame.ts`): the logo's real path sampled into half-block pixels, two
  square pixels per cell, with blended edges, a glow and embers. The pose depends only on the time
  passed in. Home picks the largest version that leaves the prompt room.
- **Home**: flame, wordmark, folder, prompt (75 cells at most) and one hint line, as one block.
- **Side panel** (wide screens, >= 120, 42 cells, raised): title, **Context** meter, **Tools**,
  **Working**, and a small flame while the thread works. `Ctrl+B` toggles it.
- **Prompt**: the double-line card, with the title in the top edge and mode, model, tool, effort and
  context in the bottom edge. Blue at rest, a light travelling round it during a turn, gold while a
  request waits. The slash menu floats over the rows above, so nothing moves when it opens.
- **Motion** runs during a turn, and on home for 20 seconds after a key. `APP_TUI_MOTION=0` stops it.
- **Fallbacks**: `foldToAscii` swaps every drawing character one for one, and without colour the
  selection is marked with `›`.
- **Paste** (`ui/paste.ts`, `bootstrap/clipboard.ts`): bracketed paste is enabled in the alternate
  screen (`?2004h`). The workbench buffers `paste-start`…`paste-end`, and `Workbench.handlePaste`
  folds anything over 3 lines or 800 characters into `[Pasted text #N +M lines]` (or `+N chars`
  for one long line, numbered per draft). The full text is kept in `AppState.pastes` and expanded
  in `actions.send`; deleting the placeholder from the draft drops the paste on send. A pasted
  lone local image path attaches the image and inserts `[Image #N]`. `Ctrl+V` / `Alt+V` read the
  system clipboard (PowerShell `GetImage`/`GetText` on Windows, `pngpaste`/`osascript` on macOS,
  `wl-paste`/`xclip` on Linux): an image goes to `/api/attachments` as an `[Image #N]` chip, text
  goes through the same fold path.
- **Exit**: `/exit` (alias of `/quit`) leaves the workbench, shown in the help overlay, the slash
  menu, the palette and the home hint.
- **Markdown tables**: box-drawn grid borders (`┌┬┐ │ ├┼┤ └┴┘`), one cell of padding each side,
  alignment from the `:---:` row, columns shrinking and cells truncating to fit the width.
- **Transcript**: the user's message on a raised band; numbered, tinted diffs; highlighted code;
  results such as `exit 1` and `+3 −1` on the right; one summary row at the end of each turn.
- **Folding**: `views/workGroups.ts` joins the steps between two messages into one line
  (`+ 1 command, 5 edits, 3 reads`), opened by a click, `z` or `Z`. Running steps stay in view, failed
  ones are counted, and messages, to-dos, plans, errors and open requests never fold. Inside, output,
  tool results and diffs start short and open in full on a click or a second `Z`. The first row
  stays where it was. `ui/mouse.ts` takes mouse reports out of the input
  before the key parser sees them.
- **Permission prompt**: a raised card with a gold bar. `y`/`a`/`n`, or the arrows and Enter. Once
  the prompt holds words, letters are typed instead, and a request ignores keys for its first half
  second, so a keystroke meant for a message cannot grant a permission.
- **Dialogs**: raised cards floating over the faint conversation, with one selection band, grouped
  rows and the working keys at the foot.
- **Footer**: folder and branch on the left; what needs attention, then `ctrl+k commands` and
  `? help`, on the right. Toasts appear top right, over dialogs too.
- **Keys**: `Ctrl+O` opens the session picker for this folder (OpenCode's open-recent-sessions);
  Tab cycles conversation ↔ prompt, since the right panel is informational. `Ctrl+O` and
  `/resume` replace the old sidebar-as-thread-list.

### Still absent (flagged, not built)

- Editing a team plan's tasks or reassigning a task to another model: the web editors need a
  model picker per task. Approving, rejecting, finishing, retrying and skipping are available.
- Creating or editing a workflow definition itself from the terminal: the web editor has a
  step/trigger builder. Starting, toggling, deleting, resuming and answering runs are available.
- Keybindings editor (the workbench chords are fixed and documented in `?`), preferences not
  listed on the settings screen (auto-settle days, retention days, custom prices), and editing an
  existing schedule's fields (create, run, toggle and delete are available).
- The preview iframe, the pairing QR image and the orb stay browser-only by design (ADR 035).

## Risks

- **Terminal capability drift.** Escape sequences differ across Windows Terminal, conhost and tmux.
  Mitigation: theme detects truecolor/256/16 and `NO_COLOR`; every view falls back to ASCII glyphs
  when `TERM=dumb`.
- **Render cost.** A long transcript is rebuilt from state on each paint. Mitigation: only the rows
  whose content changed are written to the terminal (`diffFrames`), and a repaint with no change
  writes nothing. Settled transcript items are cached by item, and frames are only drawn when something moves.
- **Reconnect during a turn.** The transport already resumes by `seq`; the workbench must re-request
  a thread snapshot when a subscription ends with `overflow`.
- **A server started by the TUI outliving it.** Mitigation: `stop()` on every exit path, `SIGINT`
  and `SIGTERM` handlers, and a detached check — the child is killed on `exit`, not after a timeout.

## Verification

```powershell
pnpm --filter @chorus/tui build
pnpm --filter @chorus/tui lint
pnpm --filter @chorus/tui test
```

Results on 2026-12-22: build, lint and 194 tests in 23 files pass in `apps/tui`; `pnpm run lint`
(which includes `prettier --check .` and every package) and `pnpm run build` pass at the root.

Boxy frame + paste + /exit pass (2026-12-22): `apps/tui` lint, build and 215 tests in 25 files pass
(new `ui/paste.test.ts`, `bootstrap/clipboard.test.ts`, keymap Ctrl+V/Alt+V, workbench paste fold /
expand / image-path / clipboard-image / `/exit` tests). Layout probes at 100x30 home and 140x30
session show the ANSI Shadow marquee, the `╔═ title ═…╗` / `║ draft ║` / `╚═ metadata ═…╝` card,
the paste chip row and the aligned caret. Root `pnpm run lint` and `pnpm run build` pass.

Boxy redesign check (2026-12-22, against OpenCode v2.6.6 source): the views render through a
scratch probe at 150x34 — grid-drawn markdown table (`┌┬┐ ├┼┤ └┴┘`), right panel with the session
title, **Context** (`754,134 tokens` · `72% used` · `99.7% cached`) and **Connected** tools, the
boxed prompt (`╭─╮`‑framed, metadata row `ask · model · provider · max` inside, context `754k/1M`
right), and the footer `path · 754.1K (72%) · 99.7% cache  ctrl+p commands`. The built artifact
over pipes: logo, boxed prompt with `Ask anything…`, `ctrl+p commands` footer, no sidebar on home;
send opened a thread with the toast; `Ctrl+O` opened the session picker; exit 0, empty stderr.

The controller was also driven end to end against the built server with temporary scripts (not
committed): `findServerEntry` + `startServer` spawned `apps/server/dist/index.js` on an ephemeral
port, the client connected (`health {ok:true}`), a scratch Replay thread was created, and
`show me everything` produced `assistant_message, reasoning, todo_list, command, file_change,
tool_call, request`. Two approvals were answered through `threads.respond`. The workbench was then
constructed against that client, `actions.start()` and `openThread()` populated the screen, and
`render({width:120,height:34})` returned 34 rows of 119 cells with the sidebar, transcript, card
stack, approval dock, composer and status bar in place, the connection badge reading `live`.

Sections against the same server: all ten (`teams`, `councils`, `layers`, `workflows`, `schedules`,
`timers`, `usage`, `settings`, `files`, `pullRequests`) opened through the `Ctrl+G` switcher, each
painted 34 rows with its title, loaded its data from real RPCs and returned to the conversation on
`Esc`; `/usage` opened the usage screen; the palette listed the sections; `?` opened help; and the
`terminals.open` / `terminals.input` / `terminals.close` round trip worked on a thread. A second
script ran the pty helper itself with a piped stdin/stdout: `echo pty-marker-123` came back in the
captured output and `Ctrl+]` detached with reason `detached`.

The built artifact was then run over pipes against a fresh data directory: it booted, painted, took
typed text and `Enter`, rendered the Replay agent cards, opened the palette on `Ctrl+K` with its
actions listed, closed on `Esc`, and quit on `Ctrl+C` with exit code 0 and empty stderr. No server
process was left behind (`Win32_Process` found none with `apps\server\dist\index.js`). Pointed at a
port with no server, it stays up showing `disconnected` instead of exiting, and starts its streams
on the first successful connection.

A second pipe run of the built artifact opened the section switcher on `Ctrl+G`, moved to Usage
and painted its screen, then opened help on `?`; the Esc-back and Ctrl+C paths were verified in
process (`workbench-sections.test.ts`) instead, because a single piped `\x1b` followed closely by
another key is read by the terminal layer as an Alt chord, not two key presses.

Not yet verified: a real terminal's raw mode and alternate screen, live resize handling, and the
`$EDITOR` handoff from `/files` (the editor hook is injected in tests). Those need a TTY; the paint,
key, section and shutdown paths are exercised above.

Launch checks (2026-12-21, after the folder launch work): `apps/tui` has 182 tests in 22 files, all
passing; lint and build clean. Against the real server, `uriel` in an empty temp folder registered
the project, showed "Working in", created a non-scratch thread in that project on the first
message, and picked a working provider with models (`agy` / `gemini-4-neon` here) rather than
Replay; `--continue` reopened that thread; `--resume` opened a picker listing it and `Enter` opened
it; `--resume <prefix>` opened it directly; a nested folder reused the parent project without
registering another; `--continue` in an empty folder left the composer ready with a note; and
`--resume <unknown>` opened the picker with a danger toast. The installed `uriel` shims (`.cmd`,
`.ps1`) answered `--help` from an unrelated directory with exit code 0, and a `cmd /c uriel` run in
a temp folder booted the workbench there (`Working in` on screen) and quit cleanly on `Ctrl+C`.
In-process (`workbench-launch.test.ts`) the draft clears, the thread opens with its run and
reasoning item, and the fake server sees `projects.add` then `threads.create` with the launch
project id.

Replay smoke by hand:

```powershell
uriel
# then type a message; /new; "show me everything" in Replay
uriel --continue
uriel --resume
```

## Out of scope

- Shipping `uriel` in the Windows installer. The binary already builds and `install:cli` installs
  the command for a checkout; wiring both into `scripts/package-shell.mjs` is a separate change.
- A Tauri or webview front end for the terminal app.
- Any change to the server protocol.
