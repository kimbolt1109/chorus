# ADR 004: `@tests/` alias for shared test support

Date: 2026-12-06
Status: accepted

## Context

The conventions forbid `../` imports, and ADR 003 allows them only inside `packages/core`.
Integration tests under `apps/server/tests/integration/<area>/` need the shared builders and
fixtures in `apps/server/tests/support/`, which sits two folders up. The `@/` alias only
reaches `src/`, so those tests had to use `../../support/...`.

## Decision

`apps/server` gets a second alias, `@tests/` -> `tests/`, configured in `tsconfig.json`
(`paths`) and `vitest.config.ts` (`resolve.alias`). Tests import support code as
`@tests/support/entities.js`. Files inside `tests/support/` still import each other with
`./`. Production code never imports `@tests/`; the esbuild bundle only follows `src/`.

## Consequences

- Test files obey the same no-`../` rule as production code.
- Any other app that adds integration tests with shared support code repeats the same two
  config lines.
