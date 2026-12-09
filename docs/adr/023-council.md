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
