# ADR 002: ES modules (NodeNext) instead of the template's CommonJS

Date: 2026-12-06
Status: accepted

## Context

The monorepo template compiles to CommonJS (`"module": "commonjs"`). Chorus depends on
packages that ship as ES modules only (agent protocol SDKs, the web toolchain, modern
React tooling), runs on Node 24, and shares `@chorus/core` between a Node server and a
Vite web app, which both consume ESM natively.

## Decision

All packages use `"type": "module"` and TypeScript `module`/`moduleResolution`
`NodeNext` (target ES2023). Relative imports carry the `.js` extension. The server
entrypoint detects direct execution with `import.meta.url` instead of
`require.main === module`. `eslint.config.js` is written as an ES module.
`@chorus/core` exposes its single barrel through `exports`.

Every other convention (layout, import arrows, `@/` alias, config, tests, six commands)
is unchanged.

## Consequences

- ESM-only dependencies import without wrappers or dynamic `import()`.
- Forgetting a `.js` extension on a relative import is a compile error (`tsc`), so the
  mistake cannot ship.
- The conventions kit still defaults to CommonJS. Whether the kit itself should move to
  ESM is flagged for the user; this ADR does not change the kit.
