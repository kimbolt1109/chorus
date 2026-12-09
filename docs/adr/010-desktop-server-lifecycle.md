# 010. Desktop server readiness and shutdown use Node IPC

Date 2026-12-07

Status superseded by ADR 018 on 2026-12-09: the Electron shell and its Node IPC supervisor were
removed; the Tauri shell starts the server with `APP_SHELL_STDIO=1` and talks over stdin and stdout.

## Context

The desktop launcher originally selected an available port, released it, and checked the health
route while its child was starting. A different process could take that port. On Windows a signal
sent through `ChildProcess.kill()` can terminate the server before it closes its agents and PTYs.

## Decision

- The child binds the configured port directly. Port `0` lets the OS assign it in the same
  operation. Once bound, the child sends `chorus.ready` with its actual port over Node IPC.
  The launcher verifies the health endpoint before loading the workspace.
- The desktop sends `chorus.shutdown` to request orderly teardown. The child closes provider
  sessions, finishes pending turn startup, stops terminals, and closes SQLite before exiting.
  It follows the same sequence if the desktop process disconnects.
- After the desktop grace period, Windows cleanup uses `taskkill /T /F` on the live server
  process. The Windows process tree remains addressable until that fallback runs.

## Verification

`apps/desktop/src/serverSupervisor.test.ts` checks how readiness and shutdown are signaled.
`pnpm --filter @chorus/desktop run test:smoke` opens the built Electron app and checks its
renderer and server lifecycle. `apps/server/tests/integration/threads/threadLifecycle.test.ts`
holds Git checkpoint creation open to exercise shutdown during turn startup.
