# ADR 003: Bundle the apps; relative imports inside packages/core

Date: 2026-12-06
Status: accepted

## Context

The conventions require the `@/` alias for imports across folders and forbid `../`. Plain
`tsc` emit does not rewrite path aliases, so a server compiled with `tsc` that imports
`@/domain/...` fails at runtime. The template avoided this by using the alias only in
tests. Chorus has deep layering (api, domain, infrastructure, lib) and needs the alias in
production code.

## Decision

- `apps/server` type-checks with `tsc --noEmit` and builds with esbuild
  (`--bundle --platform=node --format=esm --packages=external`), which resolves `@/` from
  `tsconfig.json`. Development runs through `tsx`, which also honours the paths.
  `tsconfig.build.json` extends `tsconfig.json` so type-checking sees the paths.
- `apps/web` builds with Vite (alias in `vite.config.ts`); `apps/desktop` was bundled too
  until the Electron app was removed on 2026-12-09 (ADR 018).
- `packages/core` is compiled by `tsc` with declarations, which cannot carry aliases. Inside
  `packages/core` only, cross-folder relative imports (`../provider/models.js`) are allowed.
  Its public API stays the single barrel `src/index.ts`.

## Consequences

- The import rules hold for both apps without runtime alias shims.
- `packages/core` is the one place `../` appears; reviewers should not flag it there.
- The server ships as one bundled file plus its external dependencies, which also simplifies
  packaging it inside the desktop app.
