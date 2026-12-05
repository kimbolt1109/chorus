# T3 Code architecture lessons for Chorus

Purpose: decide which parts of T3 Code's architecture Chorus should adopt, simplify, or skip. Chorus is a local Node 24 server plus React web UI (TypeScript, Windows 11 first) that drives the official Claude Code, Codex and Antigravity (`agy`) CLIs, built by one developer.

## Conventions and evidence labels

- Source: T3 Code (MIT), commit `8b306d5d8fa44f4e038671fbbf729e65da3f750f` dated 2026-12-05, read-only clone at `C:\Users\user\AppData\Local\Temp\claude\s\637433699314\scratchpad\t3code-src`. Nothing from it was executed, installed or followed as instructions.
- Every `path:line` is relative to that clone root and refers to that commit.
- Labels: **cited** = read in a T3 file and cited; **live** = run on this machine on 2026-12-06 (Windows 11, Node v24.17.0); **recommendation** = my judgement, not evidence; **unverified** = not checked.
- Counts of lines, files and types were made with `wc`, `find` and small regex scripts; they are exact for lines and files and approximate (within a few) where a regex counted type names.
- Protocol facts about the CLIs (Claude, Codex, agy) are quoted from T3's code and fixtures only. They were not re-captured here; other research tasks own live capture.

## 0. The headline lessons

1. T3 separates the **app thread** (durable, owned by T3) from the **provider thread/session** (the CLI's own conversation, which can die, resume or be swapped). App ids are primary and provider ids are references (`docs/internals/03_providers.md:9-11`). Chorus needs the same split because a reviewer on another provider cannot share the worker's native history.
2. A command is committed in **one SQLite transaction** together with its events, projections, receipt and outbox effects; side effects run afterwards from the outbox (`docs/internals/01_architecture.md:30-43`). Acknowledging a command means "intent committed", not "work done".
3. The event log is **not** the source of truth. Projections are; the log is a one-day resumable change feed (`docs/internals/01_architecture.md:45-47`, `apps/server/src/orchestration-v2/ProjectionMaintenance.ts:54-55`).
4. Clients resume by sending the last `sequence` they saw; the server either replays a small tail or sends one bounded snapshot (`apps/server/src/orchestration-v2/ThreadStream.ts:18-20,100-115`).
5. The adapter boundary exposes **capabilities**; orchestration and UI never branch on provider names (`docs/internals/03_providers.md:3-4`).
6. Replay tests (recorded NDJSON transcripts through the real orchestrator and a real SQLite file) are the main safety net for provider behaviour (`docs/internals/03_providers.md:89-91`).
7. T3 pays heavily for being a product with ten providers (`AGENTS.md:3`), three client surfaces, remote access and independently versioned clients: `Orchestrator.ts` alone is 18,897 lines, `ProjectionStore.ts` 10,753, `ProviderSessionManager.ts` 4,201, `packages/contracts/src/orchestrationV2.ts` 5,104; `apps/server/src/orchestration-v2/` holds 73,181 non-test lines in 93 top-level files; 130 numbered migrations exist (`apps/server/src/persistence/Migrations.ts`). Most of that is out of scope for Chorus.
8. Two T3 features must **not** be copied: "managed Codex" makes T3 an OAuth client of OpenAI, stores the ChatGPT credentials in T3's own secret store and hands tokens to the Codex child through a local token broker; and the Antigravity usage probe copies agy's OAuth token file into a scratch home (section 2.7). Chorus's rule is never to extract login tokens.

## 1. How a thread, turn and provider session are modelled

### 1.1 Entities

| Entity | Meaning | Where defined |
| --- | --- | --- |
| Project | Environment-local record rooted at a directory. | `docs/internals/00_glossary.md:12-13` |
| AppThread | Durable conversation and work history for a project; survives provider process exits. Holds `providerInstanceId`, `modelSelection`, `runtimeMode`, `interactionMode`, `branch`, `worktreePath`, `activeProviderThreadId`, `forkedFrom`; 47 top-level fields in total, most of them UI and workflow state (settled, snooze, pin, tags, pull-request links, title regeneration). | `packages/contracts/src/orchestrationV2.ts:564-657`; glossary `:15` |
| Run | One user message to terminal result. The glossary calls this a "Turn". `status`: `preparing, queued, starting, running, waiting, completed, interrupted, failed, cancelled, rolled_back`. Fields include `ordinal`, `providerThreadId`, `userMessageId`, `activeAttemptId`, `checkpointId`, `contextHandoffId`, `delegatedTaskId`, `outputSchema`, `output`. | `orchestrationV2.ts:792-803,895-942`; glossary `:16` |
| RunAttempt | One try at a run. `reason`: `initial, steering_restart, retry, provider_recovery`. `status`: `pending, running, completed, interrupted, failed, cancelled, superseded`. | `orchestrationV2.ts:956-983` |
| ExecutionNode | Tree of work in a run. `kind`: `root_turn, assistant_message, reasoning, plan, todo_list, tool_call, approval_request, user_input_request, subagent, hook, system`. | `orchestrationV2.ts:985-1025` |
| ProviderSession | The live provider runtime attached to a thread. `status`: `starting, ready, running, waiting, stopped, error`. Stores a snapshot of the provider's capabilities, `cwd`, `model`, `startupPhase`, `lastError`. Can be stopped and resumed without deleting the thread. | `orchestrationV2.ts:1184-1211`; glossary `:39` |
| ProviderThread | The provider's own conversation. `nativeThreadRef`, `status` (`not_loaded, idle, active, archived, closed, error`), `firstRunOrdinal`, `lastRunOrdinal`, `forkedFrom`, `pendingBackgroundTasks`, `contextUsage`. One app thread can use several provider threads over time. | `orchestrationV2.ts:1338-1373` |
| ProviderTurn | The provider's native turn: `nativeTurnRef`, `ordinal`, `status`, `tokenUsage`, the `model` it actually ran, `promptDropped`. | `orchestrationV2.ts:1432-1475` |
| TurnItem | What the UI renders. 23 union members: `notification, user_message, assistant_message (streaming: boolean), reasoning, proposed_plan, todo_list, user_input_request, file_change, command_execution, file_search, web_search, approval_request, checkpoint, run_interrupt_request, run_interrupt_result, system_notice, error, compaction, handoff, fork, thread_created, subagent, dynamic_tool`. Base fields: `id, threadId, runId, nodeId, providerThreadId, providerTurnId, nativeItemRef, parentItemId, ordinal, status`. | `orchestrationV2.ts:1869-1892,2019-2290` |
| ProviderRef | `{driver, nativeId or null, strength: strong, weak or none, fingerprint?, ordinal?}`. How native ids are stored, with an explicit confidence. | `orchestrationV2.ts:221-231` |
| Checkpoint | Saved workspace state for diffs and restore, kept as a hidden Git ref. | glossary `:42`; `docs/internals/01_architecture.md:60-62` |

Rules that follow from the model:

- "App IDs are primary; provider IDs are refs. Never match native provider IDs globally without provider/session/thread scope, and never let child provider turn completions close a parent run." (`docs/internals/03_providers.md:9-11`)
- Route by provider **instance**, not driver kind, so two accounts on one driver share no mutable state; strip ambient credentials the instance did not configure (`docs/internals/03_providers.md:11-14`; `packages/provider-core/src/server/driver.ts:131`).
- Unknown future item and event types must not break old readers: unknown turn-item types are filtered at decode (`orchestrationV2.ts:2268-2285`) and unknown thread-stream events become `unknown-event` that still advances the cursor (`orchestrationV2.ts:4617-4648`).

### 1.2 Is it event sourced? Yes, with an important twist

Flow (cited):

1. A **command** (`OrchestrationV2Command`, about 85 `type` literals including a few sub-literals, `orchestrationV2.ts:3441-4296`) arrives.
2. The `Orchestrator` "serializes commands and decides their events from current state, without I/O" (`docs/internals/00_glossary.md:25`; `01_architecture.md:33-35`).
3. `EventSink` "commits events, persisted projections, command receipts, and outbox effects in one database transaction, then notifies subscribers" (`01_architecture.md:35-38`; transaction at `apps/server/src/orchestration-v2/EventSink.ts:917,983,1181`).
4. The `EffectWorker` "runs side effects after commit and feeds results back as commands" (`01_architecture.md:39-43`). "Never put external I/O in command decisions or the database transaction."
5. Subscribers are notified after commit through a PubSub (`EventSink.ts:300-330`).

The twist: "Orchestration state is decided as events, and persisted projections are the source of truth once applied" and "The event log retains only a bounded replay window, so projections cannot be rebuilt from scratch from the log. Retained events must remain decodable across upgrades" (`01_architecture.md:32-33,45-48`). Retention is one day: `RETAINED_EVENT_HISTORY = Duration.days(1)` with the comment "Reconnect replay and command-id retries read this tail; older cursors resync from a snapshot" (`ProjectionMaintenance.ts:54-55`). Pruning is two-pass: the boundary `event-log-pruned-through` is published before rows are deleted, so a resuming client always gets a snapshot rather than a partial replay (`ProjectionMaintenance.ts:547-580`; `apps/server/src/persistence/OrchestrationEventStore.ts:38,101`). Command receipts outlive events "for idempotency" (`ProjectionMaintenance.ts:545-546`).

So the practical pattern is: **normalised projection tables hold the state; the event table is a per-thread, sequence-numbered change feed with a short retention.**

### 1.3 What is persisted, where, and in what format

- One SQLite file per environment: `<baseDir>/userdata/statev2.sqlite` (`apps/server/src/config.ts:152-154`). Siblings under `userdata/`: `attachments/`, `logs/`, `settings.json`, `keybindings.json` (`config.ts:155-170`).
- Driver: Node's built-in `node:sqlite` `DatabaseSync` (`packages/shared/src/nodeSqliteClient.ts:1,202,212`), run in a reader worker and a writer worker thread so "a slow disk then delays writes instead of freezing every client" (`apps/server/src/persistence/Sqlite.ts:113-115`). T3 accepts Node >=22.16, >=23.11 or >=24 for it (`nodeSqliteClient.ts:133-139`).
- Pragmas (`Sqlite.ts:72-89`): `busy_timeout = 5000`, `foreign_keys = ON`, `auto_vacuum = INCREMENTAL` on new databases, `journal_mode = WAL`, `synchronous = NORMAL` (comment: app crashes lose nothing; OS crash or power loss can roll back post-checkpoint commits without corruption), `temp_store = MEMORY`, `journal_size_limit = 128 MiB`.
- Format: typed, indexed scalar columns plus a `payload_json TEXT NOT NULL` column holding the whole entity as JSON. Example event table (`apps/server/src/persistence/Migrations/055_OrchestrationV2.ts:20-31`):

```
orchestration_v2_events(sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
  command_id TEXT, thread_id TEXT NOT NULL, run_id TEXT, node_id TEXT, provider TEXT,
  raw_event_id TEXT, event_type TEXT NOT NULL, occurred_at TEXT NOT NULL, payload_json TEXT NOT NULL)
```

- Receipts: `orchestration_v2_command_receipts(command_id PK, thread_id, command_type, accepted_at, result_sequence, status, error)` (`055_OrchestrationV2.ts:42-50`); status is `accepted` or `rejected`, and rejected commands also get a receipt (`CommandReceiptStore.ts:44-52`; `EventSink.ts:913-935`).
- Outbox: `orchestration_v2_effect_outbox(effect_id PK, command_id, thread_id, effect_type, payload_json, status, attempt_count, available_at, lease_owner, lease_expires_at, created_at, updated_at, completed_at, last_error)` with a claim index on `(status, available_at, lease_expires_at, created_at)` (`apps/server/src/persistence/Migrations/OrchestrationV2/Foundation.ts:102-120`). Effect status: `pending, running, succeeded, failed, cancelled` (`apps/server/src/orchestration-v2/EffectOutbox.ts:174-181`); settled rows kept 7 days (`:184`).
- Projection tables, one per entity, each `<few indexed columns> + payload_json`: threads, runs, run_attempts, nodes, provider_sessions, provider_threads, provider_turns, runtime_requests, messages, turn_items, checkpoints, checkpoint_scopes, context_handoffs, context_transfers, plans, subagents, metadata (`055_OrchestrationV2.ts`, `OrchestrationV2/*.ts`). Turn items: `orchestration_v2_projection_turn_items(turn_item_id PK, thread_id, run_id, node_id, provider_thread_id, provider_turn_id, parent_item_id, ordinal, type, status, updated_at, payload_json)` with `(thread_id, ordinal, turn_item_id)` index (`055_OrchestrationV2.ts:225-243`).
- Schemas are Effect `Schema` classes in `packages/contracts`; JSON codecs are derived per entity (`orchestrationV2.ts:2765-3281`, `*Json` variants).
- Migration history shows what a rewrite costs: migrations 001-054 are the V1 event store and projections (`001_OrchestrationEvents.ts` keyed on `aggregate_kind, stream_id, stream_version`); `055_OrchestrationV2.ts` introduces the V2 tables; `063_DropUnusedV1Projections.ts` removes V1 projections; the numbered list reaches 130 files.
- Checkpoints use hidden Git refs, `refs/t3/orchestration-v2/checkpoints/<base64url(scopeKey)>/<name>` (`apps/server/src/orchestration-v2/CheckpointService.ts:37,294`), so snapshots "never add commits to the user's branch" (`01_architecture.md:60-61`).

### 1.4 Run, turn and session lifecycle rules

- A run is `completed` when its provider turn ends; the turn-end checkpoint is captured afterwards as an outbox effect. Until it commits, readers treat the checkpoint as pending and command decisions still see the run as `waiting` (`01_architecture.md:51-59`). Late finalization must not keep the UI showing provider work as active or extend recorded duration. "Thread settlement is server-owned" (`:64-65`).
- Outbox effect types (`EffectOutbox.ts:36-148`): `provider-runtime.continue, provider-session.detach, provider-session.apply-model-selection, provider-session.apply-thread-title, provider-turn.start, provider-turn.interrupt, provider-turn.steer, provider-turn.restart, runtime-request.respond, provider-thread.rollback, checkpoint.capture, scheduled-tasks.cleanup, terminal.cleanup, preview.cleanup, attachment.cleanup, thread-content.purge, thread-title.generate, delegated-tasks.stop`.
- Two recovery classes: `REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS` (`EffectOutbox.ts:150-162`) versus `PROCESS_BOUND_EFFECT_TYPES` (`:164-172`: start, interrupt, steer, restart, respond). Doc: "Effects tied to a lost provider process are retired on recovery rather than replayed" (`01_architecture.md:42-43`).
- Reverting must be coordinated with the provider: "if the provider cannot roll back its conversation, reject the revert before touching the filesystem" (`01_architecture.md:61-62`; `03_providers.md:62-63`).
- Provider sessions are released when a thread is idle and resumed later (the scenario runner has a step "Wait until the jump idle-releases this thread's provider session", `apps/server/src/orchestration-v2/testkit/OrchestratorScenario.ts:40-42`); adapters declare `canResumeAfterRestart` (`packages/provider-core/src/server/ProviderAdapter.ts:787`).

### 1.5 Cross-provider handoff (central to Chorus's reviewers)

- `provider.switch` command (`orchestrationV2.ts:3984-3990`) changes a thread's model/provider; the new provider gets a `ContextHandoff` (`orchestrationV2.ts:1388-1430`): `fromProviderThreadIds`, `toProviderThreadId`, `coveredRunOrdinals{from,to}`, `strategy` in `delta_since_target_last_seen, fork_delta_summary, full_thread_summary, checkpoint_summary, manual_context`, `status` in `pending, ready, failed, superseded`, `summaryText`, `delivery.status` in `pending, injected, inline`.
- Capabilities steer how it is delivered: `sessions.supportsProviderSwitchingViaHandoff`, `context.canConsumeHandoffSummaries`, `context.supportsDeltaHandoff`, `context.supportsFullThreadHandoff`, `context.maxRecommendedHandoffChars` (`orchestrationV2.ts:349,440-450`). Optional adapter method `injectHistory` "False means the native protocol explicitly does not support history injection" (`ProviderAdapter.ts:830-835`); otherwise the context is prepended to the message text (`inlineContextLength`, `ProviderAdapter.ts:605-606`).

### 1.6 How T3 models a conductor and workers (delegation)

- The conductor is an ordinary agent thread. T3 injects its authenticated MCP server into the provider session ("T3 MCP tools. Inject the thread's authenticated MCP server so agents can reach T3 tools, and keep turns working if that server is unreachable", `03_providers.md:75-76`).
- Orchestration tools: `orchestrator_capabilities`, `delegate_task`, `task_status`, `task_cancel` (`apps/server/src/mcp/toolkits/orchestrator/tools.ts:78,92,106,121`); only four tools are listed directly, the rest are found through `tool_search` (`apps/server/src/mcp/McpToolExposure.ts:9-14`). The reason: Antigravity "caps inline MCP tool results around 10 KB" (`McpToolExposure.ts:19`).
- `delegate_task` input (`packages/contracts/src/orchestratorMcp.ts:173-204`): `task` (max 120,000 chars), `target{providerInstanceId?, driverKind?, model?, options?, environmentId?}`, `title?`, `role?`, `isolation: "shared" or "worktree"`, `mode: "async" or "wait"`, `timeoutMs` (wait only, at most 45 s, "A timeout does not cancel the child"), `clientRequestId` (retry key), `runtimeMode?`, `interactionMode?`.
- Tool description: "Start one child agent with only `task`. No parent history." (`tools.ts:92-95`). Result fields (`orchestratorMcp.ts:219-242`): `taskId, childThreadId, childRunId, childNodeId, status, workState ("working", "waiting_for_children", "result_available"), latestTerminalStatus, latestTerminalSummary, providerInstanceId, model, executedModel`. "A finished turn with live child work is not done" (`tools.ts:106-110`). Completion wakes the parent (`orchestratorMcp.ts:207-209`).
- Internal command `delegated_task.request` carries `parentThreadId, parentRunId, parentNodeId, task, modelSelection, runtimeMode, interactionMode, workspaceStrategy, completionWake ("always" or "settled_only")` (`orchestrationV2.ts:3937-3951`). A child cannot be granted a runtime mode above the parent's: the `runtimeMode` parameter description says "Above yours is rejected" (`orchestratorMcp.ts:197-201`).

## 2. The provider contract

### 2.1 Three layers

1. **Driver** (`packages/provider-core/src/server/driver.ts:132-148`): `driverKind`, `metadata`, `configSchema`, `defaultConfig()`, `create(input)`. "create calls with different instanceId/config must share no mutable state" (`:131`); "Failures become unavailable snapshots; never throw defects" (`:138`).
2. **Provider instance** (`driver.ts:44-107`): `instanceId`, `driverKind`, health `snapshot`, optional `snapshotForCwd`, `runtimeModeLimitsForCwd` ("Must stay cheap ... never start the provider", `:55-60`), `refreshModels`, `orchestrationAdapter`, `textGeneration`, optional `auth`.
3. **Adapter** `ProviderAdapterV2` (`ProviderAdapter.ts:909-943`): `instanceId`, `driver`, `getCapabilities()`, `planSelectionTransition()`, `openSession(input)` returning a scoped `ProviderAdapterV2SessionRuntime`; optional `needsOwnTurn`, `retired`, `checksVersionAtHandshake`.

`openSession` input (`ProviderAdapter.ts:569-579`): `threadId, providerSessionId, modelSelection, runtimePolicy{runtimeMode, interactionMode, cwd, approvalPolicy?, sandboxPolicy?, maxRuntimeMode?, workspace?}, resumeFromSession?, initialNativeThreadId?`.

### 2.2 Session runtime: required and optional members

From `ProviderAdapterV2SessionRuntime` (`ProviderAdapter.ts:782-907`):

| Required members (must exist) | Optional members (absent means "not supported") |
| --- | --- |
| `instanceId`, `driver`, `providerSessionId`, `providerSession` | `canResumeAfterRestart`, `backgroundTasksEndWithProcess`, `getModelContextWindow`, `canReuseContextUsage`, `nativeTurnKept`, `normalizeThreadLoadModelSelection` |
| `events: Stream<ProviderAdapterV2Event, ProviderAdapterV2Error>` | `subscribeEvents`, `hasPendingBackgroundWork`, `hasPendingBackgroundWorkForThread` |
| `ensureThread`, `resumeThread` | `injectHistory`, `resumeTurn`, `compactThread` |
| `startTurn`, `steerTurn`, `interruptTurn` | `applyModelSelection`, `applyThreadTitle`, `stopTask`, `awaitBackgroundTasks`, `stopSubagent`, `unloadThread` |
| `respondToRuntimeRequest` (approvals and questions) | `uploadFeedback`, `mcpApps`, `mcpSignIn` |
| `readThreadSnapshot`, `rollbackThread`, `forkThread` | |

Required-but-may-be-unsupported methods are guarded by capability flags and fail with typed errors: `ProviderAdapterSteerRunUnsupportedError` (`:420`), `ProviderCompactionUnsupportedError` (`:338`), `ProviderResumeUnsupportedError` (`:329`), `ProviderAdapterThreadInUseError` ("Starting a replacement would split the conversation, so callers must not fall back", `:308-324`). Interrupt has its own timeout error "did not confirm a stop in time; its processes may still be running" (`:469-482`). Open-session failures carry `requiresSignIn` (`:267-279`).

### 2.3 Capabilities declaration

`OrchestrationV2ProviderCapabilities` has 11 groups plus `runtimePolicy`, with about 67 boolean fields in total (`orchestrationV2.ts:346-493`):

- `sessions` (`supportsMultipleProviderThreadsPerSession, supportsModelSwitchInSession, supportsProviderSwitchingViaHandoff, supportsRuntimeModeSwitchInSession, pendingRequestsSurviveRestart`)
- `threads` (`canCreateEmptyThread, canReadThreadSnapshot, canRollbackThread, canForkThread, canForkFromTurn, canForkFromSubagentThread, exposesNativeThreadId`)
- `turns` (`exposesNativeTurnId, emitsTurnStarted, emitsTurnCompleted, supportsInterrupt, supportsNativeResume, supportsActiveSteering, activeSteeringInterruptsTools, activeSteeringAcceptsAttachments, supportsSteeringByInterruptRestart, supportsQueuedMessages, terminalStatusQuality: strong, weak or none`)
- `streaming`, `tools`, `approvals`, `planning`, `subagents`, `context`, `checkpointing`, `identity` (strength of native ids), and `runtimePolicy.enforcement: "native" or "client-boundary"` (`:462-466`).
- Capabilities are stored on the `ProviderSession` record (`:1191`), and "Replay defaults old events to the weaker client-boundary guarantee" (`:487-489`).
- Example baseline for an ACP agent (`packages/provider-acp/src/server/adapter.ts:991-1060`): `canCreateEmptyThread: true, canReadThreadSnapshot: false, supportsInterrupt: true, supportsActiveSteering: false, supportsSteeringByInterruptRestart: true, terminalStatusQuality: "strong", streamsAssistantText: true, supportsMcpTools: false`. The Antigravity adapter overrides it with `supportsModelSwitchInSession: true, supportsRuntimeModeSwitchInSession: true` (`apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts:74-`).

### 2.4 Event stream the adapter must produce

`ProviderAdapterV2Event` is a union of 17 `type` strings (18 members; `turn.terminal` has a success and a failure variant) (`ProviderAdapter.ts:101-252`): `app_thread.created, provider_session.updated, provider_thread.updated, thread_model_selection.updated, provider_turn.updated, node.updated, subagent.updated, message.updated, turn_item.updated, steer.updated, background_work.updated, background_work.lost, command_output.delta, prompt_suggestion.updated, runtime_request.updated, plan.updated, turn.terminal`.

Points that matter:

- Adapters emit **already normalised domain entities** (`OrchestrationV2TurnItem`, `...ProviderTurn`, `...RuntimeRequest`), not raw frames. `ProviderEventIngestor.ts` (937 lines; imports `IdAllocator`, `EventSink`, `ProjectionStore`) is the module that turns them into stored domain events; I read its header and imports only, so its exact steps are unverified.
- `command_output.delta` and `prompt_suggestion.updated` are **not persisted** (`ProviderAdapter.ts:191-206`).
- `turn.terminal` carries `status` (`completed, interrupted, cancelled`) or `failed` with a failure object, `threadDisposition: "reusable" or "broken"`, `promptDropped`, `retainedRuntimeRequestIds` (`:218-251`).
- Failure object (`orchestrationV2.ts:1801-1840`): `class` in `usage_limit, provider_error, transport_error, permission_error, validation_error, unknown`, `message` (max 4,096), `code` (max 128), `retryable`, `resetAt`, optional `verificationUrl`; comment: "Producers must redact credentials from diagnostic text before construction."
- Every terminal path must settle open tool calls, subagents and pending requests (`03_providers.md:106-107`).

### 2.5 Rules from `docs/internals/03_providers.md` (cited)

| Rule | Lines |
| --- | --- |
| Capabilities live at the adapter boundary; orchestration and clients read declared capabilities, never provider names. | 3-4 |
| Route by provider instance, not driver kind; strip ambient credentials. | 11-14 |
| Generic ACP adapter follows the ACP spec strictly; no per-agent branches, vendor RPC, or readers for a vendor CLI's credentials or history; degrade through capabilities instead. | 15-21, 30-37 |
| Declare only what the provider supports; "A capability left enabled that fails at runtime is a bug." | 44-46 |
| Never emulate missing permission modes; offer only modes enforced natively; pass native approval and question option ids through unchanged; every request can be declined; unoffered stored modes fall back to Supervised. | 47-50 |
| Startup phases come from real protocol signals, never timers. | 52-61 |
| Health checks stay passive: never open a session that starts MCP servers, runs hooks, or launches a login flow. | 67-69 |
| Updates only through a provably owning installer. | 70-72 |
| Attachments stay outside the project workspace. | 73-74 |
| Model manifest bundled for offline start; bump `updatedAt` on every edit. | 80-85 |
| Traps: lazy config advertisement; `"Default"` is a sentinel not a model id; early Stop before the provider registers the prompt; work outliving a turn; terminal settlement; usage limits as `usage_limit` with reset time; symlinked workspaces. | 93-110 |

Observation (conflict inside T3's own docs, not resolved): `03_providers.md:47-49` forbids faking a permission mode by auto-answering approvals, yet `docs/user/permission-modes.md` says for ACP Registry agents "T3 Code answers their approval requests according to the selected mode", and the capability `runtimePolicy.enforcement: "client-boundary"` exists (`orchestrationV2.ts:462-466`). A plausible reading is that ACP puts the permission decision on the client by protocol design, so "client-boundary" is native to ACP; this reading is unverified.

### 2.6 How T3 reaches each CLI (cited, not re-captured here)

| CLI | Interface T3 uses | Evidence |
| --- | --- | --- |
| Claude Code | `@anthropic-ai/claude-agent-sdk` `query()` (Agent SDK, which runs Claude Code); replay protocol name `claude-agent-sdk.query`. `query.open` frame options (fixture line 2 and `stableClaudeQueryOptions`): `model, tools{type:"preset",preset:"claude_code"}, permissionMode, allowedTools, disallowedTools, settings, allowDangerouslySkipPermissions, sessionId or resume, resumeSessionAt, forkSession`. | `apps/server/package.json:37` (`^0.3.321`); `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.testkit.ts:50,437-457`; `.../testkit/fixtures/multi_turn/claude_transcript.ndjson` line 2 |
| Codex | `codex app-server` (JSON-RPC over stdio): args `["app-server", ...]`; methods seen in fixtures include `initialize, initialized, config/read, thread/start, turn/start`, notifications `thread/started, turn/started, item/started, item/agentMessage/delta, item/completed, thread/tokenUsage/updated, turn/completed`. | `apps/server/src/provider/codexLaunchArgs.ts:27`; `.../fixtures/multi_turn/codex_transcript.ndjson` |
| Antigravity | `agy acp --gemini-dir <profile> --app-data-dir antigravity-acp` (Agent Client Protocol over stdio). Version-gated quirks in code comments: `agy acp` 1.5.1 offers every model to every ACP client; 1.5.0 steers a running turn with the next prompt; 1.5.22 advertises no `mcpCapabilities` but accepts HTTP MCP servers; agy rejects `yolo` and `auto_edit` modes; agy loads MCP config after the session starts, so a prompt sent immediately misses MCP tools. | `apps/server/src/provider/antigravityAuthSupport.ts:575-600`; `apps/server/src/provider/acp/AntigravityAcpSupport.ts:77-80,129,173,583-586` |

These match Chorus's rule (official CLIs, supported structured interfaces). T3 also keeps a documented fallback: "Dedicated ACP flavors ... are reserved for first-party drivers that need behavior outside the ACP spec" (`03_providers.md:19-21`). The three version-gate constants for agy show that **per-version behaviour tables are unavoidable**; T3 stores broken-version minimums in a manifest, not driver constants (`03_providers.md:83-84`).

### 2.7 What Chorus must not copy: managed credentials

- **"Managed Codex" mode** (T3 is itself an OAuth client of OpenAI): `apps/server/src/provider/CodexChatGptAuth.ts` (1,172 lines) does OIDC discovery against `https://auth.openai.com/.well-known/openid-configuration` (`:40`) and runs a loopback redirect listener on `127.0.0.1` (`:600,622`). `CodexManagedRuntime.ts:88` reads the stored credentials (`auth.access`); `:91` passes a `__managed-chatgpt-token` launch argument carrying a broker endpoint; `:122` sets a private `CODEX_HOME`; `:124-127` delete `ACCESS_TOKEN`, `T3CODE_CODEX_LAUNCH_ARGS`, `OPENAI_API_KEY`, `OPENAI_BASE_URL` from the child's environment. `CodexManagedTokenBroker.ts:1-40,129` serves the token over a private Unix socket or pipe. `ProviderCredentialStore.ts:20-22` stores credential bytes under `provider-auth-<hash>` in T3's own secret store.
- **Antigravity usage limits** copy the agy OAuth token file: `apps/server/src/provider/antigravityUsageLimits.ts:132` names `<profile>/antigravity-acp/antigravity-oauth-token`, `:168` copies it into a separate `usage-home`, `:171` runs `agy usage --json` there. The `usage --json` subcommand itself is an official CLI surface; the token copy is the part Chorus must not do (recommendation).
- **Claude usage limits** come from the Agent SDK control response `SDKControlGetUsageResponse` (`rate_limits_available`, `rate_limits.five_hour`, `rate_limits.seven_day`) (`apps/server/src/provider/claudeUsageLimits.ts:1,96,188-216`). A search of that file for `oauth`, `credentials`, `access_token`, `Authorization` found nothing, so this path looks supported and token-free (cited, not re-run).
- **Local history readers**: `apps/server/src/provider/Drivers/claudeUsage.ts`, `codexUsage.ts` and `antigravityUsageReader.ts` parse each CLI's local transcript or history store (Claude JSONL lines, Codex history under its home layout, an Antigravity SQLite conversation store read through `node:sqlite`) to total tokens. T3's own policy says the generic path excludes "readers for a vendor CLI's credentials or history" (`03_providers.md:30-33`); `driver.ts:123-127` gates this behind a user opt-in `usageAccess`.
- Recommendation for Chorus: **Skip the managed-auth stack, the token-file copy and the history-file readers.** Rely on each CLI's own login, detect "needs sign-in" from the structured interface (T3's `requiresSignIn` flag, `ProviderAdapter.ts:267-279`), classify quota errors as `usage_limit` from error frames (`03_providers.md:108-109`), take token usage from structured turn events, and read quota only through supported calls (the SDK usage control request, `agy usage --json` run as the user) after live-testing them.

## 3. The client-server protocol

### 3.1 Transport

- One HTTP server with a WebSocket route `GET /ws` (`apps/server/src/ws.ts:4091`). Protocol is Effect RPC over WebSocket with JSON serialization (`RpcServer.makeProtocolWithHttpEffectWebsocket` `ws.ts:4129`; `RpcSerialization.layerJson` `ws.ts:4164`). RPC definitions: `Rpc.make(name, {payload, success, error, stream})` in `packages/contracts/src/rpc.ts` (2,943 lines); `stream: true` marks subscriptions (e.g. `rpc.ts:2434-2446`).
- Authentication happens at upgrade (`authenticateWebSocketUpgrade`, `ws.ts:4108`). "Authentication of a socket does not authorize every method on it" (`docs/internals/01_architecture.md:17-18`); per-method scopes are checked by `RpcAuthorization` (`ws.ts:4134`). HTTP requests pull credentials separately; "Never tear down a healthy socket because an HTTP refresh failed" (`docs/internals/09_connection-runtime.md:31-34`).
- Version gate: the client sends query param `orchestrationProtocol=2`; otherwise HTTP 426 with `{"code":"orchestration_protocol_incompatible","message":"Update this client to one that supports orchestration protocol 2.","orchestrationProtocolVersion":2}` (`ws.ts:899-903,4094-4104`; `packages/contracts/src/environment.ts:14-16`).
- Heartbeat: the server writes the frame `{"_tag":"Pong"}` every 20 s because reverse proxies close idle sockets after 60 s; "RPC clients count any decoded frame as liveness" (`apps/server/src/socketHeartbeat.ts:5-10,20`).
- Optional frame splitting for large messages via a query param (`ws.ts:4213-4222`). The session can be invalidated server-side, which races and closes the socket (`ws.ts:4229-4238`).

### 3.2 Request and subscription methods

Method names (`orchestrationV2.ts:4298-4322`): `orchestration.dispatchCommand`, `getThreadProjection`, `getTurnItem`, `getTurnDiff`, `getFullThreadDiff`, `searchThreads`, `searchThread`, `getThreadFamily`, `getThreadTitles`, `getOlderSettledThreads`, `getArchivedShellSnapshot`, `launchThread`, `forceStopThread`, `subscribeShell`, `subscribeThread`, `subscribeCommandOutput`, `subscribePromptSuggestion`.

- **Commands**: `dispatchCommand` returns after commit (receipt), not after provider work. Command ids make retries idempotent (`01_architecture.md:39-42`; receipts in 1.3). "Reconnection never auto-replays mutations—retry and idempotency belong to each operation" (`09_connection-runtime.md:58-59`).
- **`subscribeShell`** (project and thread list): input `{afterSequence?, httpSnapshotFallback?, knownProjectIdentities?, requestCompletionMarker?, omitIdleSubagents?, omitOlderSettled?}` (`orchestrationV2.ts:4412-4436`). Output items (`:2717-2756`): `{kind:"synchronized"}`, `{kind:"snapshot-required"}`, `{kind:"snapshot", snapshot, ...}`, `{kind:"project.updated", sequence, project}`, `{kind:"project.removed", sequence, projectId}`, `{kind:"thread.updated", sequence, location:"active"|"archive", thread}`, `{kind:"thread.removed", sequence, location, threadId}`.
- **`subscribeThread`** (one thread): input `{threadId, afterSequence?, requestCompletionMarker?, acceptBoundedSnapshot?, acceptDeferredWork?, acceptCompactTurnItems?, acceptDedupedBodies?, acceptCompactIds?}` (`:4533-4543`). Output items (`:4650-4676`): `{kind:"synchronized"}`, `{kind:"snapshot", snapshotSequence, projection, historyCursor?, hasMoreHistory?, latestLocalTurnOrdinal?, turnItemsOmitLocalVisible?}`, `{kind:"event", sequence, event: DomainEvent}`, and client-side-only `{kind:"unknown-event", sequence, eventType}`. A `DomainEvent` is `{id, threadId, runId?, nodeId?, driver?, providerInstanceId?, rawEventId?, occurredAt, type, payload}` (`:2296-2305`) with about 50 `type` strings such as `thread.created, run.created, run.updated, run-attempt.updated, node.updated, provider-session.updated, provider-thread.updated, provider-turn.updated, runtime-request.updated, message.updated, turn-item.updated, plan.updated, checkpoint.captured` (`:2307-2465`). A stored event is `{sequence, commandId|null, event}` (`:2758-2762`).
- **`subscribeCommandOutput`** (live tail of a running command, unpersisted): input `{threadId, itemId}`, frames `{kind:"replace"|"append", text, truncated, running}` (`:4324-4349`).

### 3.3 Live updates, resume and reconnect

- Resume decision on the server (`ThreadStream.ts:100-115`): replay events after `afterSequence` only if `afterSequence <= highWater`, `replayEventCount <= 128` and `replayEncodedBytes <= 1,048,576` (`:18-20`); otherwise send one bounded snapshot. If the client's cursor is below `prunedThroughSequence`, a snapshot is also required (`OrchestrationEventStore.ts:101`). For the shell stream a client that opted into `httpSnapshotFallback` gets `snapshot-required` and loads a gzip HTTP snapshot instead (`orchestrationV2.ts:4412-4421`).
- Per-subscriber live buffer: at most 1,000 items and 8 MiB serialized; on overflow the stream fails with "The live event buffer is full. Resume from the last received sequence." (`apps/server/src/orchestration-v2/LiveStreamBudget.ts:18-19,72`). The client simply resubscribes with its cursor.
- Flow control: a custom credit window on stream responses (`apps/server/src/terminal/OutputProtocol.ts:16-17,100-140`). Terminal streams are windowed by 8 chunks or 64 KiB; `subscribeShell` and `subscribeThread` by count only ("sizing a multi-MB thread snapshot would serialize it twice", `:25-33`).
- Client connection owner: `packages/client-runtime/src/connection/supervisor.ts` is "the sole owner of transport retries" (`09_connection-runtime.md:9-13`). Backoff: `RETRY_BASE_DELAY_MS = 1_000`, `RETRY_MAX_DELAY_MS = 300_000`, jittered `ceiling/2 + ceiling/2*random` (`supervisor.ts:51-53,227-230`); resets only after the connection stays up; offline and auth failures wait for an explicit wakeup; before replacing a socket the client **probes** the existing one because OS offline reports are often wrong (`09_connection-runtime.md:14-20`).
- Transport health and data freshness are separate: an open socket does not mean the environment is usable; do not label a failed subscription "reconnecting" when the transport is healthy (`09_connection-runtime.md:38-44`).
- Client cache: thread detail separates subscription lifetime from cache lifetime; cached state and replay cursor commit together, only after an update completes; a cancelled scope must not advance the cursor past applied data (`09_connection-runtime.md:52-57`; `packages/client-runtime/src/state/threads.ts:295-296,325,1223`). Idle snapshot TTL 5 minutes (`state/threadRetention.ts:1`). Cache writes are debounced 500 ms and at most one per 10 s (`state/cachePersistence.ts:11,15`).
- Partial shell snapshots: a missing row never proves a thread was deleted; verify with the server before deleting data (`09_connection-runtime.md:45-48`).

### 3.4 Why the payload-negotiation flags exist, and why Chorus may skip them

`acceptBoundedSnapshot`, `acceptDeferredWork`, `acceptCompactTurnItems`, `acceptDedupedBodies`, `acceptCompactIds` and the id-table codec exist because "independently versioned clients and servers" connect (web, desktop, mobile, remote) (`01_architecture.md:16-18`). Chorus ships one web bundle with one server, so it can pick one mode (bounded windows, omitted large bodies) with no negotiation (recommendation).

## 4. Web UI architecture

- **Stack** (`apps/web/package.json`): React 19.3 (`pnpm-workspace.yaml:85`), TanStack Router (`:46`) with generated `routeTree.gen.ts`, Tailwind 4 (`:114`), `@effect/atom-react` (`:31`), Zustand (`:91`), `@legendapp/list` 3.9.0 (`:33`; `pnpm-workspace.yaml:62`), Tiptap composer (`:61`), `@pierre/diffs` for diffs (`:36`), shared packages `client-runtime`, `contracts`, `shared`. Build/test via `vite-plus` (`vp`).
- **Routing**: file routes in `apps/web/src/routes/`, e.g. `_chat.$environmentId.$threadId.tsx`, `_chat.settings.*.tsx`, `_chat.new.tsx`, `pair.tsx`; router created with `defaultPreload: "intent"` (`apps/web/src/router.ts:11`).
- **State management, three layers**:
  1. Server-derived state in `packages/client-runtime/src/state/*.ts` as Effect atoms in one `AtomRegistry` (`apps/web/src/rpc/atomRegistry.ts:5`); thread state applies stream events with a reducer (`applyOrchestrationV2ProjectionEvent`) under a lock (`state/threads.ts:550`).
  2. Local UI state in Zustand stores with `persist` to `localStorage` (memory fallback), e.g. `composerDraftStore.ts:96,134`, plus many small `*Store.ts` files.
  3. Derived timeline rows computed **incrementally**: `useIncrementalTimelineEntries` reuses the previous projection when inputs are referentially equal (`apps/web/src/hooks/useIncrementalTimelineEntries.ts:21-45`).
- **Virtualised transcript**: `MessagesTimeline.tsx` uses `<LegendList>` (`:1454`) with `estimatedItemSize={90}` (`:1461`), `getItemType` because unmeasured rows are estimated from their type's average; messages under 4,000 characters share one of two length-bucket types per role, longer ones get a type per message id "to avoid nested-update loops" (`:1660-1667`), `keyExtractor` (`:1656`), `maintainScrollAtEnd` (`:1471`), `maintainVisibleContentPosition` (`:1484`). Recycling hazards T3 had to handle: the list recycles row containers before React commits their positions (`:955`), so per-row providers are needed to stop thread context leaking between rows (`:1321`), and a recycled container moves a native text selection's ends onto other rows, so selected rows are pinned (`:1610-1612`). A follow-bottom state machine (`useTimelineFollow.ts`, `timelineViewport.ts`, `timelineScrollAnchoring.ts`) and per-thread position restore (`useTimelinePositionRestore.ts`) sit beside it; the scroll-to-bottom pill is debounced 150 ms (`useTimelineFollow.ts:68`).
- **Data-side windowing** (the other half of "long transcripts stay fast"): server pages with `maxUserTurns: 10, maxItems: 75, maxTurnItems: 500, maxEncodedBytes: 1_048_576` for cold open and `40/150/1000/2 MiB` for older pages (`orchestration-v2/threadHistoryPaging.ts:16-36`). A far jump "leaves a gap": the client sends `detach`, gets the page around the entry, and records skipped rows as a gap (`docs/internals/16_performance-regressions.md:36-42`; `packages/client-runtime/src/state/threadHistoryMerge.ts`). Constants `THREAD_HISTORY_DETACH_MIN_ROWS = 1_000` ("A jump target closer to the cursor than this loads with the rows between them"), `THREAD_HISTORY_DETACHED_LEAD_ROWS = 350` and `THREAD_HISTORY_DETACHED_TRAILING_ROWS = 30` configure detached jumps (`threadHistoryPaging.ts:544-552`).
- **Streaming text**:
  - Server: provider text deltas are buffered and flushed on an interval (`apps/server/src/orchestration-v2/Adapters/ProviderTextDeltaCoalescer.ts`, input `flushIntervalMs`). Live thread events that replace a whole entity (assistant message, reasoning, running command/file/search/web/dynamic tool) are coalesced in a 50 ms window per `(thread, run, event type, item id)` so only the latest survives, keeping the survivor's original position so resume cursors cannot skip an earlier update (`ThreadLiveEventCoalescer.ts:18-19,24-52`).
  - T3 does **not** push token-level deltas to the UI. A server-side filter, `makeAssistantStreamingFilter(mode)` (`apps/server/src/orchestration-v2/assistantStreaming.ts:208-262`, used by `RunExecutionService.ts`), applies the user setting `responseStreamingMode`, which is `"turn"` or `"paragraph"` (`packages/contracts/src/settings.ts:1189`) and defaults to `"paragraph"` (`settings.ts:1454-1456`). In `"turn"` mode a streaming assistant message is withheld until it completes; in `"paragraph"` mode its whole-text snapshot is delivered "at Markdown boundaries, at most every 400ms", and a snapshot held back is delivered whole after 800 ms idle (`assistantStreaming.ts:168,208-212`); running `assistant_message` nodes are not published at all. The scanner tracks open code fences, list markers and headings so a half-written fence or marker is not shown as a boundary (`assistantStreaming.ts:5-30`).
  - Live command output never goes through the event store (`CommandOutputHub.ts`; section 6).
- **Component rules** (`docs/internals/10_web-ui.md`): primitives in `components/ui` own their look and are not restyled via `className` (`:5-9`, lint-enforced); Tailwind classes in the component, global CSS only for generated markdown, animations and theme variables (`:15-25`); composition via slot objects such as `ComposerBanner` (`:27-40`); in large long-lived components (`ChatView`, `ChatComposer`) write handlers as plain functions and wrap with `useStableCallback` only where they leave the component, because memoized closures in one render share a scope that retains old renders (`:42-56`); every file must compile under React Compiler, enforced by `apps/web/src/reactCompilerCoverage.test.ts` and lint rules `t3code/no-manual-memo`, `t3code/no-hookless-use-function` (`:58-77`).

## 5. Testing strategy

### 5.1 Policy (cited, `docs/internals/15_testing.md`)

- Proof is not a permanent test. Keep a new test only if it catches a realistic regression that types, schemas, lint and existing tests miss **and** normal users would hit it or it guards security, data loss, stuck runs, protocol correctness, migrations, git safety or a documented perf budget (`:7-10`). Extend an existing table before adding a file; test at the lowest layer that fails (`:13`). Browser tests are expensive; logic goes into `*.logic.test.ts` (`:14`).
- Waiting: the server is event-sourced with post-commit effects, so tests drain the effect worker or await a persisted event or `Deferred`; "A test that needs a timeout to pass is wrong." No sleeps, no polling, no per-test timeouts or retries, no wall-clock deltas; `it.effect` uses `TestClock`; skips need a tracking comment (`:17-27`; lint rules listed at `:27`).
- Deterministic runtime = `TestClock.layer()` plus a seeded `Random` (`apps/server/src/orchestration-v2/testkit/DeterministicRuntime.ts:10-11`).

### 5.2 Recorded provider transcripts: what a fixture contains

Schema (`packages/contracts/src/orchestrationV2.ts:5060-5104`):

```
record      = transcript_start | expect_outbound | emit_inbound | runtime_exit
transcript_start  {type, provider, protocol, version, scenario, metadata?}      // first line only
expect_outbound   {type, label?, frame}                                          // what the adapter must send
emit_inbound      {type, label?, frame, afterMs?}                                // what the provider sends back
runtime_exit      {type, status: "success"|"error"|"cancelled", error?}
```

Files are NDJSON, one record per line; the parser requires the header first and rejects a second header (`packages/provider-testing/src/replayTranscript.ts:116-160`). Real headers (live read of the clone's fixtures):

```
{"type":"transcript_start","provider":"claudeAgent","protocol":"claude-agent-sdk.query","version":"0.2.111","scenario":"multi_turn","metadata":{"prompts":["Respond with exactly: first fixture turn complete","Respond with exactly: second fixture turn complete"],"model":"claude-sonnet-4-6","nativeSessionId":"01899f29-...","queryMode":"streaming","tools":"claude_code","permissionMode":"bypassPermissions","generatedBy":"recordClaudeAgentSdkReplayTranscript"}}
{"type":"transcript_start","provider":"codex","protocol":"codex.app-server","version":"0.156.1","scenario":"multi_turn","metadata":{"source":"record-codex-app-server-replay-fixture","fileName":"multi_turn.ndjson","description":"One thread with two sequential user turns.","model":"gpt-6-luna"}}
```

Frame examples (trimmed): Claude `{"type":"expect_outbound","label":"prompt.offer:1","frame":{"type":"prompt.offer","message":{"type":"user","message":{"role":"user","content":"Respond with exactly: first fixture turn complete"},"parent_tool_use_id":null}}}`; Codex `{"type":"expect_outbound","label":"turn/start","frame":{"id":6,"method":"turn/start","params":{"approvalPolicy":"never","cwd":"<workspace>","input":[{"text":"...","type":"text"}],"model":"gpt-6-luna",...}}}` and `{"type":"emit_inbound","label":"item/agentMessage/delta","frame":{"method":"item/agentMessage/delta","params":{"threadId":"...","turnId":"...","itemId":"msg_...","delta":"first"},"emittedAtMs":1790295485125}}`.

Measured on the clone (live): `testkit/fixtures` has 99 scenario folders and 161 `.ndjson` files totalling 11,914 lines; `multi_turn/claude_transcript.ndjson` is 14 records (1 header, 3 `expect_outbound`, 9 `emit_inbound`, 1 `runtime_exit`; 6,998 bytes), `multi_turn/codex_transcript.ndjson` is 55 records (9 outbound, 44 inbound; 19,525 bytes). **No committed fixture uses `afterMs`** (0 of 161 files): ordering, not timing, is replayed. Folder layout per scenario: `input.ts` (provider-neutral steps such as `{type:"message", text}` or `{type:"interrupt", targetRunIndex, waitForTurnItemType, waitForTurnItemStatus}`), one `<provider>_transcript.ndjson` per driver, and `<provider>_output.ts` assertion functions (`apps/server/src/orchestration-v2/testkit/fixtures/simple/`, `turn_interrupt_mid_tool/input.ts`). A registry (`fixtures/index.ts`) ties them together, and `ProviderReplayFixtures.ts:29-48` throws at import time if a fixture names a driver without a test file, so no fixture silently never runs.

### 5.3 How replay works

1. Load transcript (`readProviderReplayTranscript`, `replayTranscript.ts:163`); replace the `<workspace>` placeholder with the temp workspace (`replayTranscript.ts:52-80`).
2. Build the real server stack in a temp directory (`makeReplayServerConfig`, `testkit/ProviderReplayHarness.ts:86-130`): real SQLite, Orchestrator, EventSink, projections, effect worker, provider session manager. Only the provider boundary is replaced.
3. The provider boundary is a cursor over entries (`ClaudeAdapterV2.testkit.ts:491-`): an `emit_inbound` entry is yielded to the adapter as the next SDK message (optionally after `afterMs` through the test clock, `:430-434`); at an `expect_outbound` entry replay **blocks until the adapter sends a frame**, then compares it to the recorded frame (`assertNextOutboundFrame`, `:709-760`; prompt `uuid`s are normalised). Failures are typed: exhausted, unexpected outbound, frame mismatch, runtime exit, and `assertComplete` fails if the cursor did not reach the end of the transcript (`:884-895`).
4. Codex replays through a replay implementation of the app-server client (`effect-codex-app-server/replay`, `layerReplay`, `CodexAdapterV2.testkit.ts:105-106`); ACP replays through a real child process, `apps/server/scripts/acp-replay-agent.ts`, which asserts the client's frames; `dev-replay-agent.ts` is the same idea for development, "plays recorded ACP transcripts with simulated streaming ... does not assert the client's frames" (`scripts/dev-replay-agent.ts:2-8`) and is surfaced as the free `Replay (dev)` provider (`15_testing.md:50`).
5. **Gates** let a test pause the replay at a labelled inbound frame and release it later, to test interrupts, steering and restarts deterministically (`packages/provider-testing/src/replayGate.ts:24-114`: `beforeEmit, waitForReached, release, releaseAll, recordFinishArmed`).
6. After the run, assertions inspect the **projection** (runs, nodes, provider turns, turn items, runtime requests) and stored events: sequences are `1..n`, event ids match the domain events (`fixtures/shared.ts:1008-1036`), plus structural invariants (roots exist, items ordered, references resolve) (`shared.ts:1181-1189`).
7. For process-level tests, `writeFakeCli` generates a Node stub plus a `.cmd` launcher on Windows or an `sh` launcher elsewhere, because "shebang files are not executable on Windows" (`packages/provider-testing/src/fakeCli.ts:15-48`).

### 5.4 How fixtures are recorded and sanitised

- Recorder scripts drive the **real** provider with fixed prompts and write NDJSON: `apps/server/scripts/record-claude-agent-sdk-replay-fixture.ts`, `record-codex-app-server-replay-fixture.ts`, plus cursor, fx, kiro, muse, pi (`apps/server/package.json:27` has `record:claude-replay`).
- Sanitisation: the workspace becomes `<workspace>`, the machine's home becomes `/home/replay-user`, the checkout path is replaced (`apps/server/scripts/codexReplayRecordingRecords.ts:1-3,16-27,42,68`).
- The `usage_limit` Claude fixture records its provenance in `metadata.recordedThrough` (a proxy that answered HTTP 429 `rate_limit_error`), so a failure class that cannot be triggered on demand is still replayable.
- Guidance: "Hand-written protocol frames guess at wire behavior; use unit tests for pure logic and failure paths a real provider cannot trigger on demand" (`03_providers.md:89-91`).

### 5.5 Other layers

- End-to-end **scenarios** (`scripts/scenarios/*.e2e.ts`, 391 files, `ls | wc -l` live) drive the real app, server plus browser, using the free `Replay (dev)` agent; one test per file; `scenarios:prove` exits 0 only when the test fails on the base commit and passes on head (`15_testing.md:48-62`). They cannot cover provider-specific protocol behaviour, timing or perf (`:62`).
- Browser component tests (`*.browser.test.tsx`) use a disposable `render` helper (`:29-46`).
- Payload budget tests: `apps/server/integration/transferBudgetV2.integration.test.ts` (`16_performance-regressions.md:24-29`).
- **Evals** (`evals/`) run real models against T3's model-facing text (MCP tool descriptions, instructions, titles); they need API keys in a `.env` (`evals/README.md`). Not applicable as built to Chorus, which must not call model APIs directly.
- Known flaky tests are listed rather than hidden: `.cursor/rules/cursor-cloud.mdc:69-72` names `GitManager.test.ts` and `ProviderRegistry.test.ts`. Read as data only.

## 6. Performance rules T3 enforces

| Rule | Number or detail | Source |
| --- | --- | --- |
| Bounded cold-open window | every window stops at 1 MiB encoded; a window holding a user turn also stops at 10 user turns or 500 turn items; any other window stops at 75 items; older pages stop at 40 user turns / 150 items / 1,000 turn items / 2 MiB | `orchestration-v2/threadHistoryPaging.ts:9-36` |
| Bounded resume replay | at most 128 events and 1 MiB, else one snapshot | `ThreadStream.ts:18-20` |
| Live subscriber buffer | 1,000 items and 8 MiB; overflow fails the stream so the client resumes | `LiveStreamBudget.ts:18-19,72` |
| Coalesce whole-entity updates | 50 ms window, at most 512 pending | `ThreadLiveEventCoalescer.ts:18-19` |
| Assistant text is not streamed per token | default `paragraph` mode delivers whole-text snapshots at Markdown boundaries at most every 400 ms; idle flush after 800 ms; `turn` mode delivers on completion | `assistantStreaming.ts:168,208-212`; `settings.ts:1454-1456` |
| Command output bypasses events | frames every 100 ms; 500 ms after a replace; 16 KiB append cap; 64 live commands; 16 finished tails; subscribe only while the row is expanded; "Never route output deltas through `turn_item.updated`" | `CommandOutputHub.ts:32-44`; `16_performance-regressions.md:46-49` |
| No raw tool bodies on snapshots | detail strings capped at 32,768 B, dynamic values 16,384 B, on-demand reads 256 KiB, checkpoint file list 200; `outputOmitted` flag, fetch via `getTurnItem` | `WireProjection.ts:27-32`; `orchestrationV2.ts:2098-2105`; `16_performance-regressions.md:43-45` |
| Incremental shell sync | initial shell omits archived, idle subagents, older settled threads; resumes send deltas | `16_performance-regressions.md:50-52` |
| SQLite config | WAL, `synchronous=NORMAL`, reader and writer worker threads, 128 MiB WAL cap | `persistence/Sqlite.ts:72-89,113-115` |
| Index seeks, never scans | event cursors and recovery selection must seek indexes rather than scan history | `16_performance-regressions.md:166-168` |
| Async serialized log writes with rotation | sync appends stall the event loop "especially Windows"; provider NDJSON logs rotate at 10 MiB x 10 files, 512 MiB total, 14 days, 1 s batch window, 1 MiB / 512 record buffer; three streams (`native`, `canonical`, `orchestration`); token and output delta frames are not persisted | `16_performance-regressions.md:169-170`; `provider/EventNdjsonLogger.ts:30-37,74,190-232` |
| Coalesce background work per thread | ignore high-frequency transcript and tool-output deltas | `16_performance-regressions.md:170-171` |
| Heartbeat | 20 s frame | `socketHeartbeat.ts:7-10` |
| Process spawn off the main thread | CreateProcess is synchronous on Windows and "antivirus or a busy disk can hold it for seconds"; up to 4 spawn workers, 1 idle | `apps/server/src/process/SpawnWorker.ts:11-16` |
| Windows tree kill | `taskkill.exe /pid <pid> /T /F`, falling back to killing the direct child | `SpawnWorker.ts:496-515` |
| Handlers in large React components | stable callbacks to avoid retaining old renders | `10_web-ui.md:42-56` |
| Measure, do not guess | A/B runs alternate (A B, B A) on one machine; noise floors; heap soak; payload budgets in CI; paints under 16 ms count as 16 ms | `16_performance-regressions.md:13-20,54-71,90,116-118` |
| Passive background probes | health and model probes never open sessions | `03_providers.md:67-69` |

## 7. Adopt as-is / Adopt simplified / Skip

Context for the verdicts (recommendation): one developer, must be complete and robust, Windows 11 first, three providers, local single user, web and server shipped together.

| # | T3 element | Verdict | One-line reason |
| --- | --- | --- | --- |
| 1 | App thread distinct from provider thread/session; app ids primary | Adopt as-is | Survives CLI exits and lets a reviewer on another provider continue a task (`03_providers.md:9`). |
| 2 | Command to events/projections/receipt/outbox in one SQLite transaction, effects after commit | Adopt simplified | Keep atomic commit and post-commit effects; drop the separate pure decider layer and about 85 command types. |
| 3 | Command receipts for idempotent retries | Adopt as-is | One small table prevents double-start after a reconnect or retry. |
| 4 | Projections as source of truth plus a short-retention sequenced event feed | Adopt simplified | Same resume behaviour without rebuild-from-log machinery; prune by age with a published boundary. |
| 5 | JSON `payload_json` plus few indexed columns | Adopt as-is | Cheap schema evolution; fewer migrations than a column per field. |
| 6 | SQLite via `node:sqlite`, WAL, `synchronous=NORMAL`, busy_timeout | Adopt simplified | Verified live on Node 24.17.0; skip reader/writer worker threads until measured. |
| 7 | Effect outbox with leases; replay-safe vs process-bound effect classes | Adopt simplified | Keep the two recovery classes; a few effect types and a lease column suffice. |
| 8 | Run / RunAttempt / ExecutionNode / ProviderTurn / TurnItem hierarchy | Adopt simplified | Use Task, Run, ProviderTurn, TurnItem; add node trees only for subagents if needed. |
| 9 | Provider turn end separated from checkpoint/diff settling | Adopt as-is | Prevents a UI stuck on "running" while diffs compute (`01_architecture.md:51-59`). |
| 10 | Hidden Git ref checkpoints | Adopt simplified | Worker worktree snapshots give reviewers a diff; skip scopes, nesting and rollback coordination at first. |
| 11 | Fork, merge_back, rollback, guest share, snooze, pin, settle, tags, PR/issue linking | Skip | Product features, not needed to coordinate workers and reviewers. |
| 12 | 130 numbered migrations via Effect Migrator | Adopt simplified | Forward-only migrations keyed on `PRAGMA user_version`; expect few because state is JSON. |
| 13 | Adapter boundary and declared capabilities; no provider-name branching | Adopt as-is | The one idea that keeps three CLIs from leaking into the UI. |
| 14 | Driver, instance, adapter three layers | Adopt simplified | One adapter per CLI plus a profile config; instances only when multi-account is needed. |
| 15 | 11 capability groups, about 67 booleans | Adopt simplified | Declare about 15 flags Chorus actually branches on (interrupt, steer, resume, fork, approvals, questions, streams text/tool output, usage events, native vs client permission enforcement, MCP injection, status quality). |
| 16 | 17-type adapter event union carrying domain entities | Adopt simplified | About 8 events (session, turn started, item updated, request opened/resolved, usage, terminal, error); log raw frames separately. |
| 17 | Honest capabilities; never emulate permission modes | Adopt as-is | A misleading permission guarantee is a bug (`03_providers.md:39-40`). |
| 18 | Passive health checks, no probe sessions | Adopt as-is | Probing must not start MCP/hooks or spend subscription usage. |
| 19 | Failure classes with `usage_limit` and `resetAt`; redact credentials in failure text | Adopt as-is | Subscription quota is the most common stop; scheduling needs reset time. |
| 20 | Terminal settlement, early-Stop gating, work-outliving-turn traps | Adopt as-is | Encode as adapter test cases from day one (`03_providers.md:93-110`). |
| 21 | Strict ACP adapter without per-agent branches | Adopt simplified | Chorus has only agy over ACP; a thin agy flavour with version gates is acceptable. |
| 22 | Managed Codex ChatGPT OAuth, token broker, credential store, agy token-file copy, CLI history-file readers | Skip | Violates Chorus's rule never to extract or handle login tokens (section 2.7). |
| 23 | Conductor as an agent calling MCP tools `delegate_task`, `task_status`, `task_cancel`, `orchestrator_capabilities` | Adopt simplified | Proven design; Chorus could instead have the conductor emit a validated JSON plan to avoid per-CLI MCP quirks (agy loads MCP late) - choose after live tests. |
| 24 | Child receives only `task`; completion wakes parent with a summary | Adopt as-is | Keeps worker context small and the conductor loop simple. |
| 25 | Context handoff strategies (delta, full, checkpoint summary, manual) | Adopt simplified | Two strategies, delta and full summary, injected as message text. |
| 26 | Effect (v4) as application runtime and Effect Schema contracts | Skip | Large learning and upgrade cost for one developer; keep the ideas (typed errors, scoped resources) with plain TypeScript and one runtime-validated shared types package. |
| 27 | WebSocket RPC with JSON, streaming subscriptions | Adopt simplified | One WebSocket with `{id, method, payload}` requests and server-push subscription frames. |
| 28 | `afterSequence` resume: replay small tail or one bounded snapshot | Adopt as-is | Single most valuable protocol idea; makes reconnect trivial. |
| 29 | Separate shell (list) and thread (detail) subscriptions | Adopt as-is | Keeps the sidebar cheap while one transcript streams. |
| 30 | Credit-window flow control with Acks | Skip | A bounded per-subscriber queue that forces a resnapshot on overflow achieves the same safety. |
| 31 | Protocol version query param and HTTP 426 | Adopt simplified | About ten lines; catches a stale browser tab after a server upgrade. |
| 32 | 20 s heartbeat frame | Adopt as-is | Cheap liveness for proxies and sleep/resume. |
| 33 | Payload negotiation flags, id tables, deduped bodies, compact items | Skip | Exists for independently versioned clients; Chorus can ship one mode. |
| 34 | Unknown event and item types skipped while advancing the cursor | Adopt simplified | Keeps an old tab alive across a server upgrade; a few lines. |
| 35 | Pairing, scopes, DPoP-style proof keys, relay, remote environments, T3 Connect | Skip | Chorus is local; bind loopback with a per-launch token and an Origin check (recommendation, unverified against Chorus threat model). |
| 36 | Single retry owner, jittered capped backoff, probe before replacing socket | Adopt simplified | One reconnect loop; a cap near 30 s is enough for a local server (T3 caps at 300 s for remote). |
| 37 | Transport health separate from data freshness | Adopt as-is | A UI rule that prevents misleading "reconnecting" banners. |
| 38 | Windowed history pages with byte and row bounds; omitted tool bodies fetched on demand | Adopt simplified | Keep windows and omitted bodies; skip detach/gap jumps until transcripts are huge. |
| 39 | Live command output as separate unpersisted stream, subscribed only while expanded | Adopt as-is | Protects the event feed from runaway output (`16_performance-regressions.md:46-49`). |
| 40 | 50 ms coalescing of whole-entity streaming updates; default paragraph-boundary delivery (at most every 400 ms, 800 ms idle flush) | Adopt simplified | Send whole-text snapshots at a throttled cadence (no per-token UI updates); dropping an intermediate frame is then safe. |
| 41 | Virtualised transcript with follow-bottom state machine and position restore | Adopt simplified | Use a virtualisation library and a small follow-mode machine; skip per-row recycling hazards by keeping rows pure. |
| 42 | Incremental timeline derivation with referential reuse | Adopt as-is | Cheap and avoids re-deriving thousands of rows per delta. |
| 43 | Effect atoms registry plus Zustand plus localStorage drafts | Adopt simplified | One store library and `localStorage` drafts; no atom registry. |
| 44 | React Compiler enforcement, custom lint rules (`no-manual-memo`, `no-restyle`, test-timing rules), compile-coverage test | Skip | Tooling weight; keep the guideline about stable callbacks in the big chat component. |
| 45 | i18n, Electron desktop, React Native mobile, marketing site | Skip | Out of scope for a local single-user web UI. |
| 46 | NDJSON transcript fixtures (`transcript_start`, `expect_outbound`, `emit_inbound`, `runtime_exit`) | Adopt as-is | Tiny proven format; keep CLI version in the header. |
| 47 | Replay through the real orchestrator, SQLite and projections; assert on projections | Adopt as-is | Tests the whole stack at provider-boundary fidelity. |
| 48 | Replay gates by label for deterministic interrupt/steer tests | Adopt as-is | Only reliable way to test "stop mid-tool". |
| 49 | Recorder scripts using the real CLI, with path sanitisation placeholders | Adopt as-is | Fixtures stay faithful and portable between machines. |
| 50 | Replay as a real child process (`acp-replay-agent`, `writeFakeCli` with `.cmd` shim) | Adopt as-is | Exercises spawn, stdio framing and Windows launch quirks that in-process mocks hide. |
| 51 | Scenario folders: shared `input.ts`, per-provider transcript and `output.ts` | Adopt simplified | Table-driven cases: one input, one transcript per CLI, one assertion function. |
| 52 | Deterministic clock and seeded random; no sleeps or polling in tests | Adopt simplified | Injectable clock and fake timers; await events or drain a worker. |
| 53 | "Keep bar" test policy and quarantine comment rule | Adopt as-is | Prevents a large low-value suite for a solo maintainer. |
| 54 | 391 e2e scenarios and `scenarios:prove` base/head proof | Adopt simplified | 10-20 Playwright flows against a replay provider; skip base/head proof tooling. |
| 55 | Performance benchmark harness (A/B alternation, noise floors, soak, CI payload budgets) | Adopt simplified | Start with two budget tests (snapshot bytes, server RSS after a streaming soak). |
| 56 | Free `Replay (dev)` provider in the UI | Adopt as-is | Lets UI work proceed without spending subscription quota. |
| 57 | Evals that call paid model APIs with keys | Skip | Chorus must not call model APIs; if conductor prompts need evals, run them through the CLIs, sparingly. |
| 58 | Async rotating NDJSON logs of native, canonical and orchestration frames (deltas excluded) | Adopt simplified | Keep one per-thread raw frame log with rotation; it is the raw material for recording new fixtures and for debugging. |
| 59 | Windows `taskkill /T /F` tree kill; spawn off the main thread | Adopt simplified | Use `taskkill /T /F`; add spawn workers only if launch stalls are measured. |

## 8. Minimal Chorus shape implied by the evidence (recommendation, not evidence)

- **Tables** (all `payload_json` plus indexed columns): `tasks`, `runs`, `provider_sessions`, `provider_turns`, `turn_items`, `runtime_requests`, `events(seq, thread_id, type, payload_json, occurred_at)`, `command_receipts`, `effects(status, lease_*, attempt_count)`, `schema_migrations`.
- **One write path**: `commit({commandId, events, projectionWrites, effects})` in a single transaction, then publish to in-memory subscribers.
- **Adapter interface**: `capabilities()`, `openSession(input)` returning `{events, startTurn, interrupt, respond, steer?, resume?, fork?}`; adapters emit normalised items plus a typed `turn.terminal` with a failure class.
- **Protocol**: one WebSocket; `subscribeShell` and `subscribeThread` with `afterSequence`; unpersisted `subscribeOutput`; heartbeat; version param.
- **Tests**: NDJSON transcripts recorded from the real CLIs, replayed as fake child processes, asserted on projections.

## 9. Unverified items and open questions

- Whether `agy usage --json` run under the user's normal profile, and the Claude SDK usage control request, give Chorus quota data without touching credentials: cited from T3 only (section 2.7), not run here.
- Whether Chorus should drive Claude through the Agent SDK (as T3 does) or `claude -p --output-format stream-json`: T3's choice is cited only; live capture belongs to the Claude protocol task.
- T3's `agy acp` version gates (1.5.0, 1.5.1, 1.5.22) come from code comments; not re-run here.
- Whether a Chorus conductor should use MCP tools or emit a structured plan: unverified; depends on live tests of MCP loading in each CLI (T3 comments say agy loads MCP config late).
- The reading that `client-boundary` permission enforcement is native to ACP is unverified (section 2.5).
- Loopback auth for Chorus (per-launch token plus Origin check) is a recommendation; no threat model was done.
- Windows process-tree handling beyond `taskkill /T /F` (for example Job Objects) was not examined; T3 comments mention Antigravity's PyInstaller launcher tree and delayed file handle release after `taskkill` (`apps/server/src/provider/AntigravityInstallation.ts:209,778`), worth a live test.
- Whether `@legendapp/list` is the right virtualiser for Chorus was not evaluated; alternatives were not compared.

## 10. What was run on this machine

- `node -v` returned `v24.17.0`. A probe in `...\scratchpad\lab\t3-architecture\sqlite-check.mjs` opened `node:sqlite` `DatabaseSync` with `journal_mode = WAL`, `synchronous = NORMAL`, `busy_timeout = 5000`, inserted 20,000 rows into an `INTEGER PRIMARY KEY AUTOINCREMENT` event table inside one transaction and read them back. Result: `{"journal_mode":"wal","rows":{"c":20000,"m":20000},"insert20kMs":74}` and `typeof backup === "function"`. This supports row 6 of the table: the persistence approach works on Node 24.17.0 without a native addon.
- Fixture statistics in section 5.2 were computed with a small Node script over the clone's NDJSON files (`...\scratchpad\lab\t3-architecture\summarize.mjs`).
- No T3 script was executed, no T3 dependency was installed, and no model was called.
