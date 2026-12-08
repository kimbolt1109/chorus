# ADR 016: Research-backed adjustments to the Studio UI

Date: 2026-12-08
Status: accepted (amends ADR 006)

## Context

ADR 006 makes the Studio mockups the visual specification "unless a later ADR says
otherwise". A review of the running app against a UI/UX research compendium (Amershi et
al.'s human-AI guidelines, Horvitz's mixed-initiative principles, warning-design studies
from browser security, Hick's law and visual-complexity work, modifier-hold hotkey
overlays) found places where following the mockups literally works against the user:

- Every sidebar row drew its shortcut chip at all times, so the busiest screen also had
  the most glyphs, while the shortcuts were only useful to people who already knew them.
- Every approval looked and behaved the same, so a `git push` got the same one-key
  "Allow" as `git status`. Uniform prompts train people to click through.
- The first screen said "Choose a project and a coding agent" with no way to see what was
  missing, and an empty thread said only "Start the conversation".
- The sidebar listed "No scratch threads", "No projects yet", "No team runs yet" and a
  "No quota data" row per provider, which is mostly noise on a first run.
- Toasts sat bottom-right, on top of the composer's send button.

## Decision

- Sidebar shortcut chips are shown on demand: on the hovered or focused row, and for the
  whole sidebar after Ctrl/Cmd is held alone for 300 ms (`useModifierHold`). Buttons
  outside the sidebar, palette rows and approval cards keep their visible keys, so
  design-system principle 5 ("Keys are visible") still holds there.
- Approvals are graded by a pure classifier (`features/thread/approvalRisk.ts`) into
  Read-only, Changes project and Risky. Risky means an effect a turn revert cannot undo:
  it leaves the machine, discards Git work, needs elevation, or lands outside the
  workspace. A risky card is red, lists its reasons in plain words, makes Deny the primary
  button, turns off the one-key Y/A allows, and puts "always allow" behind More options.
  Other cards keep the fast one-key path.
- The home screen is a three-step checklist (add a project, connect an agent, describe a
  task) until a project and a real agent are ready; then it is a single call to action.
  Both state the default permission mode. An empty thread names the agent, the workspace
  and the mode, and offers example prompts that only fill the composer.
- Empty sidebar sections show only their header and its "+" button; the sidebar usage
  block lists providers that report quota and disappears when none do.
- Toasts appear top-right under the top bar.

## Consequences

- The Studio mockups are out of date for the sidebar chips, the home screen, the empty
  thread and the approval card; this ADR wins where they differ.
- The risk classifier is a heuristic over the command text. It errs towards "Changes
  project" for anything it does not recognise, never towards "Read-only", and its unit
  tests pin the patterns it treats as risky.
- e2e flows that approve with "Allow once" are unchanged, because the replay scenarios
  only ask for project-local commands and writes.
