# ADR 023: Council is a mode of its own, with four formats

Date: 2026-12-09
Status: accepted

## Context

The v2 design (`docs/superpowers/specs/2026-12-08-chorus-v2-design.md`, section 10, decision D7)
adds a council. A team run plans, builds and reviews one task. The owner also wanted a way to put one question to
several models and get one answer with the disagreement still visible. The answers must be formed
without any voice seeing another voice's answer, and the cross-check must not reveal which model
wrote which answer. The v2 design makes this a mode of its own, separate from threads and team
runs.

## Decision

- A council has one of four formats:
  - Quick poll: each voice answers alone, then the chair writes a short summary of agreement.
  - Council: each voice answers alone, the voices cross-check each other anonymously, and the chair
    decides. This is the default.
  - Debate: two voices are given opposite lenses for two rounds, then the chair decides.
  - Fugu: the question is decomposed, parallel voices answer the parts, the voices cross-check
    blind, a verifier loop checks the result, and the chair writes one unified decision. The verifier
    loop is optional.
- Voices are read-only as ADR 021 defines.
- In the cross-check, each voice receives the other answers labelled A, B and C, with no model or
  provider names.
- The chair receives every answer and critique, still anonymous. The decision keeps dissent visible:
  each dissenting point is stored with the label that holds it.
- Council state is stored in SQLite, in the `councils` and `council_events` tables.
- At most `maxConcurrentSessions` council turns run at once per provider profile. The default is 2.
- The same councils can be reached through an OpenAI-compatible gateway, at `/v1/models` and
  `/v1/chat/completions`, with the same authentication as the API.

## Consequences

Built today:

- Everything in the decision above, including the council room page.

Still open:

- Saving a council decision as an ADR.
- Starting a team run from a council decision.

## Amended 2026-12-27: what a council does when something goes wrong

- **Follow-ups.** A question can follow up on any council that has a decision, also when its last
  round failed or was cancelled. If a seat's provider no longer has the old session, the seat opens a
  fresh one, once, and gets the earlier questions in its prompt: the newest decision in full, one
  line for each older one, and "Not answered" for a round that stopped early.
- **Verdicts.** A verifier's reply that fails the round, in its `passed` field or in plain words,
  stays failed: asking it to repair the block can no longer turn it into a pass. It is recorded with
  the score of that first reply, or 0, also when the repair fails, so the loop goes on and such a
  round cannot win over a better one. A pass with a small mistake in its block is still repaired,
  also when it recalls that an earlier round failed. When a reply says neither, or both, a fresh
  session of the same verifier is asked once.
- **Startup.** A council that was running when the server stopped cannot go on, because its sessions
  are gone. At startup it becomes failed, "The server stopped during this council", and its waiting
  seats are marked absent.
- **Lean seats.** With "lean team agents" on (the default), every seat starts without the owner's
  hooks, plugins and MCP servers. With four small stand-in MCP servers and two seats at a time, the
  server and its agents peaked at 289 to 301 MB instead of 517 to 530 MB, and started 0 MCP servers
  instead of 24. A seat still loads the owner's Claude Code settings, unlike a lean team agent:
  without them it read files the owner had denied, and skipped the backend set with "Use everywhere".
- **Hooks that can stop a tool stay (2026-12-28).** With the owner's settings came their allow rules,
  while the hooks that limit those rules were off. In a probe with the real Claude Code, a paired
  device without write access started a council, and a seat ran `git tag` past the owner's
  `PreToolUse` hook. A seat now keeps all hooks as soon as the owner's settings, one of their plugins
  or the project's settings bring a `PreToolUse` hook, and such a plugin stays on. In a round that
  such a device asked for no seat is lean.
- **Ranking.** Voices are ordered by points per ballot, so a lost ballot no longer favours its author.
  Ties are shown as ties, and there is no ranking for fewer than three answers. The server, the
  terminal and the web page use the same function (`voiceRanking.ts` in core).
- **Three voices by default,** not five: 7 turns instead of 11, and models agree with each other too
  much for the last two to change many choices. Named voices (up to eight) and groups are unchanged.
