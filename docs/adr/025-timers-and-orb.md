# ADR 025: Timed messages and the floating orb, taken over from Orca Timer

Date: 2026-12-09
Status: accepted

## Context

The owner uses Orca Timer, a separate app, to send a message to terminals at a set clock time, with
a floating countdown. The v2 design (`docs/superpowers/specs/2026-12-08-chorus-v2-design.md`,
section 20, decision D14) takes those features over into Uriel and adds targets and triggers that
Orca Timer does not have.

## Decision

- A timed message has text, one or more targets, and a trigger. The trigger is a clock time (a time
  already past means tomorrow), a delay from now, or the moment a subscription's limit resets.
- Targets:
  - A Uriel thread. The message is sent as a turn, using the existing queue, steer or interrupt choice.
  - A team run's chat.
  - A Uriel terminal.
  - An Orca terminal.
  - Any other visible Windows console. The small C# helper `apps/server/native/win-console-helper.cs`
    types into it, and only for a target the owner picked for that timer.
- Timers are stored in SQLite and survive a restart. A watchdog fires timers that were missed during
  Windows sleep. History is kept, where Orca Timer keeps only pending timers.
- The floating orb is the `/widget` page: a small, round widget with a countdown ring.

## Consequences

Built today:

- The timer engine, the timer service and its RPC methods.
- The Timers page.
- "Send later" in the composer.
- The orb page at `/widget`.

Still open:

- The orb as its own always-on-top Tauri window. Today it is a page.
- The tray entry.
- The `uriel timer` command.
