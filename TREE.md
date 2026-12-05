# TREE.md — annotated file tree

Verify order: `setup` → `build` → `lint` → `test` (`apps/server` needs `packages/core/dist`).
Generated artifacts are omitted: `node_modules/` and per-package `dist/` (created by `build`).
`pnpm-lock.yaml` is a generated lockfile, committed per the conventions, listed but not annotated
line-by-line.

```
monorepo/
├── .env.example                                  # every env var the code reads (APP_PORT), one comment per var
├── .gitignore                                    # ignores .env, node_modules/, dist/, tsbuildinfo, coverage
├── .prettierignore                               # keeps prettier off generated files and the exact-copy CLAUDE.md
├── .prettierrc.json                              # the only prettier config; packages discover it upward
├── CLAUDE.md                                     # exact copy of the kit conventions + monorepo template addendum
├── README.md                                     # purpose, quickstart, six-command table, verify order
├── TREE.md                                       # this annotated tree
├── eslint.config.js                              # the only ESLint flat config; packages discover it upward
├── package.json                                  # root: private, all devDependencies, the six standard scripts
├── pnpm-lock.yaml                                # pnpm lockfile (generated, committed)
├── pnpm-workspace.yaml                           # workspace globs (apps/*, packages/*) + allowed build scripts
├── tsconfig.base.json                            # shared strict compiler flags every package tsconfig extends
├── apps/
│   └── api/
│       ├── package.json                          # @chorus/server (private); depends on @chorus/core via workspace:*
│       ├── tsconfig.build.json                   # emit config: outDir dist, rootDir src, excludes *.test.ts
│       ├── tsconfig.json                         # type-check config: extends base, @/ -> src/ paths, includes tests/
│       ├── vitest.config.ts                      # resolves the @/ alias for vitest (matches tsconfig paths)
│       ├── src/
│       │   ├── config.test.ts                    # colocated unit tests for loadConfig (env passed as an argument)
│       │   ├── config.ts                         # loadConfig(): the only module that reads process.env (APP_PORT)
│       │   └── index.ts                          # entrypoint: createApp() node:http factory; listens when run directly
│       └── tests/
│           └── integration/
│               └── api.test.ts                   # boots createApp() on port 0; asserts 200, 400, and 404 paths
├── docs/
│   └── adr/
│       └── 001-record-architecture-decisions.md  # ADR 001: decisions are recorded as ADRs in docs/adr/
└── packages/
    └── core/
        ├── package.json                          # @chorus/core v0.1.0; main/types point at dist/
        ├── tsconfig.build.json                   # emit config: outDir dist, rootDir src, declaration, no tests
        ├── tsconfig.json                         # type-check config extending ../../tsconfig.base.json
        └── src/
            ├── greeting.test.ts                  # colocated unit tests for buildGreeting
            ├── greeting.ts                       # buildGreeting() + InvalidNameError (local Error subclass)
            └── index.ts                          # the package's ONLY barrel — the whole public API surface
```
