# ADR 034: OpenCode models offer their own effort levels, and a chosen effort is never downgraded

Date: 2026-12-14
Status: accepted.

## Context

The team picker treated every OpenCode model as having no reasoning effort. OpenCode 2.5 keeps
the levels per model as variants: `opencode api model.list` reports them, while `opencode models`
prints only the ids that the catalogue reader used. In a session, the ACP agent advertised the
effort choices only after the model was set, and Uriel's fallback mapping sent `max` as `xhigh`
and then confirmed `xhigh` as the current value. A team that put the same model at two efforts
also collapsed the two seats, because a seat was keyed by profile and model alone.

## Decision

- **Read the variants from the model API.** On OpenCode 2.5 and later the probe runs
  `opencode api model.list` with the data folder as its location, retries a cold CLI that returns
  a partial catalogue, and keeps only variant ids in Uriel's effort set (`none`, `minimal`, `low`,
  `medium`, `high`, `xhigh`, `max`, `thinking`). A failure leaves the models without efforts and
  adds a warning; it does not fail the probe or discard the catalogue. Older OpenCode versions keep
  the choices the ACP handshake reports. The command would start OpenCode's shared service and leave
  it running, about 500 MB, so it asks a private `opencode serve --stdio` that ends with the probe
  (added 2026-12-27; seen on 2.6.6).
- **OpenCode uses an exact effort policy.** A requested effort must be present in the agent's
  effort control. If the control is missing after a model switch, the old effort is cleared; if
  the requested value is unavailable or the agent does not apply it, the session fails with a
  provider error instead of silently using another level. `default` resets the model's own default.
  Other ACP agents keep the existing fallback policy.
- **A team seat is a model and an effort.** Team setup keys seats by profile, model and effort, so
  the same model at Max and at Low stays two members through run creation and reload. The picker
  and the roster show the vendor and the effort, including an explicit Default choice when the
  model has levels.

## Consequences

- Max reaches OpenCode as `max`; an unavailable level is an error, not a downgrade.
- A model with no effort variants shows no effort row, and switching to it drops the previous
  model's effort.
- The effort set is shared with the other adapters, so the new values are accepted even where
  they are not offered.
- OpenCode Go may still refuse a model prompt for its own training policy (Muse Ember 1.1 is
  recorded in `HUMAN_WORK_LIST.md`); the effort control does not change provider access.
