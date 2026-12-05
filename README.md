# chorus

A pnpm-workspaces TypeScript monorepo template: one shared package (`@chorus/core`, exposing its
public API through a single barrel) and one deployable app (`@chorus/server`, a zero-dependency
`node:http` server answering `GET /greet?name=X`). Apps depend on packages by name via
`workspace:*` — cross-package imports are always by package name, never by relative path, and apps
never import other apps.

## Quickstart

```sh
pnpm run setup   # install workspace dependencies
pnpm run build   # compile packages/core (and apps/server) to dist/
pnpm run lint    # eslint + tsc --noEmit per package, prettier --check at root
pnpm run test    # vitest per package
pnpm run dev     # start @chorus/server with reload on APP_PORT (default 3001)
```

Verify order matters: run `setup` → `build` → `lint` → `test`. `apps/server` resolves
`@chorus/core` from `packages/core/dist`, so `lint` and `test` fail until `build` has run.

## Commands

| Verb     | What it runs                                     |
| -------- | ------------------------------------------------ |
| `setup`  | `pnpm install`                                   |
| `dev`    | `pnpm --filter @chorus/server dev` (`tsx watch`) |
| `test`   | `pnpm -r test` (Vitest)                          |
| `lint`   | `pnpm -r lint && prettier --check .`             |
| `format` | `prettier --write .`                             |
| `build`  | `pnpm -r build` (`tsc`, dependency order first)  |

Decisions live in `docs/adr/`; the annotated file tree is in `TREE.md`.
