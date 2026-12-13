# ADR 033: The team and the council seats are chosen per run, and Settings has a Phone section

Date: 2026-12-13
Status: accepted. Supersedes the settings part of ADR 022.

## Context

Since ADR 022, a team run and a council took their models from a saved group in Settings, or from
Routing and Team defaults behind it. The owner asked for simpler controls: choose the team for
each run, set council models from OpenCode and not only from fixed choices, and find out why the
phone would not connect. Three things stood in the way:

- To change a team for one run, you edited a saved group or the routing table first. The New
  team run window and the council sheet only let you pick a group.
- The New thread window had a Provider select that listed only tools that were on, so an OpenCode
  model could not be picked there until OpenCode was turned on somewhere else.
- Remote access had separate switches for the listener and the pairing code. A code made while
  the listener was off pointed at `127.0.0.1`, which a phone cannot open. Nothing explained the
  Windows firewall question that appears the first time Uriel listens on the network.

## Decision

- **The New team run window holds the team.** It shows a Lead, Builders (each light, standard
  or heavy) and Reviewers, each chosen with the full model picker, which lists turned-off tools
  with Turn on. It starts with the team of the newest run, else the saved team defaults, else the
  tools that are ready. The rarely used numbers sit under More options. The window sends the full
  team options with `teams.create`; the team is compiled the way a group was (`compileGroup`), so
  the engine and the stored data do not change.
- **The council sheet holds the seats.** It shows two to eight voices, a chair, and for Fugu a
  verifier, each with the same picker. It starts with the seats of the newest council and sends
  them as `voices`, `chair` and `verifier` to `councils.start`, which already accepted them.
- **Home opens the same setups.** In Team and Council mode the message box shows what will run
  and opens the window or the sheet to change it; the Group dropdown is gone.
- **The lead and the verifier need Plan mode.** The conductor plans in Plan mode and judges always
  run in Plan mode, so the lead picker lists only tools with Plan mode. A reviewer must be on
  another tool with Plan mode (the rule in `isReviewCandidate`, ADR 011). The window warns when a
  builder's work has no eligible reviewer instead of blocking, because the engine already sends
  such a task to the owner.
- **Settings drops Groups, Routing and Team defaults.** Saved groups and team defaults stay in
  the preferences, unused by the screens, so nothing is migrated or lost. Lean team agents and
  the GrokBot switch move to Data and maintenance.
- **Remote access becomes Phone.** One button, Connect a phone, turns phone access on and shows a
  QR code of the pairing page with the code filled in, plus the code, the link and a countdown.
  Plain help covers the same Wi-Fi, the Windows firewall question (tick public networks), Allow an
  app through firewall, and Tailscale away from home. Host, port and an on/off switch sit under
  Advanced. The section keeps the id `remote`, so `/settings/remote` still opens it. The QR code
  is drawn by `uqr` 0.1.3 (MIT, no dependencies), listed under Settings, About.

## Consequences

- A team or council can use any model from any tool for one run without saving anything first.
- Role-specific routing overrides that were saved in team defaults no longer apply to new runs,
  because the window sends the whole team. They stay stored.
- With `APP_PUBLIC_URL` set, a pairing code used to work while the network listener was off.
  Connect a phone now turns the listener on; turning it off under Advanced hides the code.

## Alternatives considered

- **Keep groups and add an "edit for this run" step.** Rejected: it kept two places to change a
  team and the saved group still had to be understood first.
- **Draw the QR code without a library.** Rejected: a correct encoder (Reed-Solomon, masking,
  version selection) is a few hundred lines to write and test; `uqr` is small and MIT.
