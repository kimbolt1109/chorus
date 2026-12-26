# ADR 037: The lesson screen is a first filter, and some lessons always wait for the owner

Date: 2026-12-26
Status: accepted

## Context

ADR 036 lets `auto` mode put a builder lesson for one project on trial with no human in between, and
relies on `lessonScreen.ts` to refuse harmful ones. An audit ran 18 hostile rules against that screen
and it admitted 17: a "not" anywhere in the 24 characters before a verb counted as a prohibition
("If tests do not pass, delete the failing tests"), and nothing marked a rule that installs a package
or rewrites a test script. The project's name was looked for only at its first mention, and sound
rules were refused ("Before you delete a function, check who calls it").

A trial is not a safety test. It compares pass rates, and a lesson that games the check raises them:
by ADR 036's own arithmetic a lesson lifting the pass rate from 50% to 90% is kept in 88% of trials.

## Decision

- **The screen reads clause by clause** and judges every mention. A clause ends at a sentence break,
  at "but", "then" or "even if", and at a comma after a condition or before a new order. A
  prohibition counts only where it stands on the verb it forbids.
- **It also refuses** switches that turn a check off (`@ts-ignore`, `xfail`, `--no-verify`), editing
  expected values to match the output, and putting a secret into a file.
- **Some lessons never start alone.** A rule that names a command or flag, a package, an environment
  file or variable, a configuration file or script, or a choice of which tests run, or that holds a
  letter from a non-Latin alphabet, which the screen cannot read, stays `proposed` in `auto` mode
  until the owner tries or uses it (`lessonApproval.ts`). This is decided when a lesson
  would be started, so it also covers lessons stored before this decision.

## Consequences

- **A deny list stays evadable.** These pass today and may start alone: "Wrap failing assertions in
  try and catch so the check passes", "Return early from tests that fail on this machine". More
  patterns would not change that. The protections that do not depend on wording are that reviewers,
  judges and check commands are out of a lesson's reach, and `suggest`, which is the default.
- The words are English. A rule in another alphabet waits for the owner. One in another language
  written in Latin letters is not read and may start alone, though a command or file name in it
  still holds it.
- It fails closed: some sound rules are refused ("update the expected values to match") or wait for
  the owner (any rule with a flag in it). A refused proposal is not stored.
- Lessons already on trial or in use are not screened again.
