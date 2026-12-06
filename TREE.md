# Chorus repository

Build the workspace before lint and tests so the apps can resolve the compiled shared schemas.

```text
chorus/
├── README.md               Run, pair a device, and verify the workspace
├── HUMAN_WORK_LIST.md      Checks that need a signed-in account or a separate phone
├── CLAUDE.md               Repository structure, dependency, and test conventions
├── .env.example            Standalone server and desktop settings
├── apps/
│   ├── server/
│   │   ├── src/index.ts    HTTP, WebSocket, and desktop IPC composition root
│   │   ├── src/api/        HTTP routes, pairing listener, RPC, and team MCP bridge
│   │   ├── src/domain/     Projects, threads, teams, Git ports, auth, and streams
│   │   ├── src/infrastructure/
│   │   │                   CLI adapters, process supervision, Git, SQLite, and PTY
│   │   └── tests/          Integration, architecture, and provider smoke checks
│   ├── web/
│   │   ├── src/features/   Shell, thread composer, team gates, settings, and panels
│   │   ├── src/ui/         Studio design tokens and reusable controls
│   │   ├── public/         PWA manifest, service worker, and icons
│   │   └── tests/e2e/      Chromium checks against the built server
│   └── desktop/
│       ├── src/            Electron window, tray, preload, and server supervisor
│       └── tests/smoke/    Native launch and shutdown check
├── packages/core/
│   └── src/                Shared schemas, event reducers, team prompts, and scheduler
└── docs/
    ├── adr/                Accepted architecture decisions
    ├── design/studio/      Approved tokens, components, and screen references
    ├── research/           CLI protocol captures and T3 feature inventory
    └── superpowers/        Approved design, implementation waves, and open acceptance work
```
