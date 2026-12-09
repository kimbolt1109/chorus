# v2 Wave 5: wire the services into the app

> For agentic workers: the plan is pre-approved by the orchestrator. Spec:
> `docs/superpowers/specs/2026-12-08-chorus-v2-design.md`. Global constraints: the master plan
> `docs/superpowers/plans/2026-12-09-chorus-v2.md`. Wave 4 (`wave-4.md`) built the services; this
> wave makes them reachable. Product name in user-visible text: **Uriel**.

## Task 19: server integration (Sonnet)

This one task may edit `apps/server/src/index.ts`, `apps/server/src/api/rpcRouter.ts`,
`apps/server/src/api/httpServer.ts` and their tests. It must not edit `packages/core/**`; the
orchestrator's contract commit `d3cc2af` (branch `v2-contract-wave4`) already registers every
method: `usage.summary`, `usage.rescan`, all of `BackendRpc` (including the new
`backends.signIn`), `TimerRpc`, and the new `CouncilRpc` (`packages/core/src/council/councilRpc.ts`).

Start: `git merge --ff-only feat/v2`, then `git cherry-pick d3cc2af`, then install and build.
Until the router has a handler for every method, `@chorus/server` does not type-check; that is
expected.

1. **Command runner.** Port `C:\Side projects\api\apps\api\src\infrastructure\processRunner.ts`
   (read only) to `apps/server/src/infrastructure/backends/systemCommandRunner.ts` implementing
   `CommandRunner` from `domain/backends/backendPorts.ts`; window and banner text say Uriel. Test it
   with `node --version` and a missing command.
2. **Sign in.** Add `signIn({ cli })` to `BackendService` and its port: calls that tool adapter's
   `launchOfficialAuth()` and returns `{ launched, message }`. Unit test with a fake adapter.
3. **Token safety fix.** `claudeBackendConfig.ts` and `qwenBackendConfig.ts` build a
   `ValidationError` that includes the `JSON.parse` message, which can quote the settings file (and
   so a token). Replace the reason with plain text that names the file only. If an existing test
   asserts the old text, update it (intended behaviour change) and add a test that a settings file
   holding a token never puts the token in the error.
4. **Composition root** (`createChorusApp`): build and pass
   - `ProviderSessionLedger` into `ThreadService` (`providerSessions`), and `UsageSummaryService`
     with an `ExternalUsageScanner` over the Claude Code, Codex and OpenCode readers;
   - `BackendService` with the four tool adapters, `DpapiTokenVault`, `HttpEndpointProber`,
     `StaticEnvConflictDetector(Object.keys(env))`, `FileSwitchboardSource`, `SystemCommandRunner`;
   - `TimerService` with its ports and the composite terminal adapter; call
     `refreshLimitResets()` whenever a provider entry's quota changes (find where the registry
     publishes `provider.upserted`);
   - `CouncilService` with `openSqliteCouncilStore` (same database file as the main store),
     `ProviderCouncilTurnRunner` and a `CouncilModelResolver` built from preferences (groups,
     default group) and the registry's available models. The runner's `resolveCwd(null)` returns
     a folder `council` under the data folder (create it). Its `onProviderSession` hands the
     session to the ledger. Wrap the runner in a per-profile gate so at most
     `profile.maxConcurrentSessions` (or 2 when the profile has none) council turns run at once on
     one profile; test the gate.
   - Add a `homeDir` option to `CreateAppOptions` (default `os.homedir()`), used by every usage
     reader, backend adapter and the Switchboard source, so tests never read the real home folder.
   - Background work (`startBackgroundWork !== false`): `usageSummary.start()`, `timers.start()`.
     Shutdown stops timers and the usage scan, calls `councils.shutdown()` and closes the council
     store, in that order, before the existing shutdown steps.
5. **Router.** One handler per new method. `backends.reveal` from a paired device
   (`caller.deviceId !== null`) throws `ConflictError("Only this computer can reveal a backend token")`.
   `councils.start` maps params to `CreateCouncilInput`; `councils.get` throws `NotFoundError`
   for an unknown id. Update the pinned method count in `rpcRouter.test.ts` and assert every new
   method dispatches.
6. **OpenAI gateway.** Mount `handleOpenAiGatewayRequest` (`api/openaiGatewayRoute.ts`) in
   `httpServer.ts` for `GET /v1/models` and `POST /v1/chat/completions`, with the same auth as the
   rest of the API. Integration test: unauthorised gets 401; `/v1/models` lists the Uriel models.
7. **Integration tests through `createChorusApp`** (temp data folder, temp `homeDir`, replay or
   fake adapters, never real CLIs or real tokens): `usage.summary` returns a schema-valid summary;
   backends save/list/reveal (host only)/remove with no token in any non-reveal result (use a fake
   vault through a test seam if DPAPI is unavailable); timers create/list/cancel; a council run to
   `decided` on the replay or a fake adapter; gateway 401.

Checks: `pnpm --filter @chorus/server run lint`, the server test files you touched plus
`tests/integration/api` and `tests/architecture`, prettier on your files. Then run the full server
suite once at the end (`pnpm --filter @chorus/server run test`) and report its totals.
