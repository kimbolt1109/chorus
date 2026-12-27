# Driving OpenAI Codex from Chorus: `codex app-server` protocol

Verified against `codex-cli 0.173.0` (native binary
`C:\Users\user\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe`) on Windows 11,
Node v24.17.0, on 2026-12-05. Every shape below comes from a live capture on this
machine (fixture file named in brackets) or from a cited T3 Code file:line. Anything
else is labelled **unverified**.

T3 references are paths inside the read-only T3 Code clone, written relative to its
root, for example `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts:2374`
is written `CodexAdapterV2.ts:2374`. `Provider.ts` below means
`apps/server/src/provider/CodexProvider.ts`. The effect client package is
`packages/effect-codex-app-server/src` (`client.ts`, `protocol.ts`, `scripts/generate.ts`).

Fixtures live in `docs/research/fixtures/codex/` (see "Fixture index" at the end).

---

## 1. Recommendation

**Drive Codex with `codex app-server` (JSON-RPC over stdio). Do not use `codex exec --json`.**

Why:

| Need | `codex app-server` (stdio) | `codex exec --json` |
|---|---|---|
| Approve or decline a command or file change from Chorus | Server request `item/commandExecution/requestApproval` / `item/fileChange/requestApproval`, answered by the client. Verified live [04, 05]. | No client-visible round trip. Policy is fixed by flags at launch (`-s`, `--dangerously-bypass-approvals-and-sandbox`). |
| Interrupt a running turn | `turn/interrupt`, answered in 14-16 ms, turn ends `interrupted` [06, 07]. | Kill the process. |
| Several turns on one live session, steering a running turn | `turn/start`, `turn/steer` on a long-lived thread. | One process per prompt; `exec resume` re-launches. |
| Per-turn model, reasoning effort, sandbox, approval policy, cwd | Fields on `turn/start`. | Launch flags only. |
| Model catalogue, rate limits, account | `model/list`, `account/rateLimits/read`, `account/read`, plus pushed `account/rateLimits/updated` [01, 02]. | None. |
| Typed schema for the installed version | `codex app-server generate-ts` / `generate-json-schema` (copied to `fixtures/codex/schema/`). | Event shape is not published by a generator. |

`codex app-server --help` labels the whole subcommand `[experimental]`, so the schema can
change between releases. The mitigation is to regenerate the schema per Codex version and
decode permissively (see section 12). T3 Code made the same choice: it spawns
`codex app-server` and talks JSON-RPC over the child's stdio
(`Provider.ts:649-680`, `CodexAdapterV2.ts:2374`). `codex exec` is only used by T3 for
one-shot text generation (`apps/server/src/textGeneration/CodexTextGeneration.ts:344`, which launches `codex exec ...` with MCP servers and plugins disabled; its stdout parsing was not read).

`codex exec --help` (0.173.0) shows `--json` ("Print events to stdout as JSONL"),
`--output-schema <FILE>`, `--ephemeral`, `-s/--sandbox`, and `exec resume` / `exec fork`
subcommands. I did not run `codex exec --json`, so its event shapes are **unverified**.
It is a reasonable fallback only for a fire-and-forget reviewer that never needs approvals.

Other transports exist (`--listen unix://`, `ws://IP:PORT`, `app-server daemon`, `app-server proxy`). They are
listed in `codex app-server --help` and **not exercised**. Use `stdio://` (the default).

---

## 2. Spawn recipe (Windows)

Command line that was used for every capture:

```
C:\Users\user\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe app-server -c notify=[] [--disable hooks --disable apps --disable computer_use --disable browser_use --disable in_app_browser]
```

Node:

```js
import { spawn } from "node:child_process";
const child = spawn(CODEX_EXE, ["app-server", "-c", "notify=[]"], {
  cwd,                         // process cwd only; per-thread cwd is set in thread/start
  env: process.env,            // inherit PATH, CODEX_HOME, proxies
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
});
child.stdout.setEncoding("utf8");   // newline-delimited JSON, one message per line
```

Rules, each verified unless marked:

1. **Resolve the native `.exe`, spawn with `shell: false`.** On this machine `where codex`
   lists the native exe first and an npm shim `C:\Users\user\AppData\Roaming\npm\codex.cmd`
   second. They are different installs: native `codex --version` is `codex-cli 0.173.0`,
   the shim prints `codex-cli 0.172.0`. Spawning the `.cmd` with `shell:false` throws
   `EINVAL` on Node 24; with `shell:true` it runs. Chorus must pick one binary
   deterministically, record its path and `--version`, and show it in the UI. T3 does the
   equivalent with `resolveSpawnCommand` (`packages/shared/src/shell.ts:1325`), which maps
   Windows launchers to a `shell` flag.
2. **Framing is one JSON object per line, LF-terminated** (`\r` tolerated; T3 strips a
   trailing `\r`, `protocol.ts:474`). Server output arrives in arbitrary chunks, so buffer and
   split on `\n`.
3. **There is no `"jsonrpc":"2.0"` field in either direction.** Zero occurrences in all 10
   captures, including server-originated lines. T3 also omits it (`protocol.ts:149`,
   `toProtocolMessage`). Requests are `{"id":N,"method":"...","params":{...}}`, responses
   `{"id":N,"result":{...}}` or `{"id":N,"error":{"code":-32600,"message":"..."}}`,
   notifications have no `id`.
4. **stderr is human tracing output, not protocol.** Lines are ANSI-colored
   (`\u001b[2m2026-...Z\u001b[0m \u001b[31mERROR\u001b[0m codex_core::tools::router: error=patch rejected by user`),
   and expected conditions such as a declined patch log at ERROR [05]. Drain it (an unread
   pipe can block the child) and keep a bounded tail for diagnostics; never treat it as failure.
   T3 keeps 8 KiB (`_internal/stdio.ts`, `STDERR_TAIL_MAX_CHARS`).
5. **Shutdown:** `child.stdin.end()` makes the server exit with code 0 within about 1.5 s [02:
   `exit {"code":0}`]. A kill gives `code:null, signal:"SIGTERM"` and every in-flight request
   must be rejected by the client [09].
6. **Environment.** Codex reads `CODEX_HOME` (default `C:\Users\user\.codex`, reported back as
   `codexHome` in the initialize result). T3 expands `~` itself because "spawn passes a literal
   `~` that Codex rejects" (`Provider.ts:632`). T3 also sets
   `CODEX_INTERNAL_ORIGINATOR_OVERRIDE=<client name>` at spawn (`Provider.ts:611`; reason given
   in its comment: the pre-initialize model refresh would otherwise overwrite the shared model
   cache with plain-CLI models; **unverified here**).
7. **Isolate the user's personal config.** The user's real `config.toml` and `hooks.json` apply
   inside app-server. In capture [02] (default features) the user's hooks fired
   (`hook/started`/`hook/completed`: 5 hook runs, 10 notifications for one turn) and 14 `mcpServer/startupStatus/updated`
   notifications arrived. In the lean runs [03-08] with `--disable hooks --disable apps ...`
   there were no hook events, but 8-20 MCP startup notifications per process still arrived [03-07]. Options:
   `-c notify=[]` (drops the user's `notify` program), `--disable <feature>` (valid names:
   `codex features list`; `hooks`, `apps`, `computer_use`, `browser_use`, `in_app_browser` were
   accepted), and `capabilities.optOutNotificationMethods` (section 4, verified to suppress).
   Using a private `CODEX_HOME` would need a copy of `auth.json`; Chorus must not copy tokens, so
   it should reuse the real home and override per process with `-c`.
8. **One shared server or one per worker?** T3 runs one app-server serving many threads and
   injects per-thread settings via `thread/start` `config` (`CodexAdapterV2.ts` comment above
   `codexThreadRuntimeParams`, line ~1768, "One app-server serves many threads"). `thread/start`
   took 1.7-4.4 s and `initialize` 0.3-1.4 s on this machine (measured from the captures), MCP servers start per
   process. I did not test concurrent turns on two threads in one process (**unverified**);
   start with one process per Chorus run and treat per-worker processes as the isolation upgrade.
9. T3 passes `-c thread_unload_delay_secs=0` (`codexLaunchArgs.ts:27`) so an unsubscribed thread
   unloads immediately; that key exists in 0.173.0's config (it appears in the `config/read`
   key list [01]); the effect is **unverified**. If used, handle "thread X is closing" on resume
   (section 8).

---

## 3. Wire format and the capture format

Client to server request: `{"id":3,"method":"turn/start","params":{...}}`.
Server to client notification: `{"method":"turn/started","params":{...}}`.
**Server to client request** (needs an answer): `{"id":0,"method":"item/commandExecution/requestApproval","params":{...}}`,
answered with `{"id":0,"result":{"decision":"accept"}}`. Server-request ids are integers that
**start at 0** per connection [04, 05, 07]; never test them with a falsy check. Client request
ids are whatever the client picks (T3 counts from 1, `protocol.ts:173`).

Fixture line format (`fixtures/codex/*.ndjson`): one JSON object per line,

```json
{"seq":30,"t":7437,"dir":"in","msg":{"id":0,"method":"item/commandExecution/requestApproval","params":{...}}}
```

`dir` is `spawn`, `out` (client to server), `in` (server to client), `stderr`, `exit`,
`spawn_error`, `stdin_error`. `t` is milliseconds since spawn. `msg` is the parsed
message re-serialized (key order preserved, not byte-identical). Redacted before saving: account
e-mail, user/account/installation ids, host name, the OS user name in paths (`C:\Users\<user>`),
the reset-credit id, and the whole `config/read` result (only its key names are kept). The
capture library is `lab/codex/lib.mjs` in the session scratchpad
(`C:\Users\user\AppData\Local\Temp\claude\s\637433699314\scratchpad\lab\codex\lib.mjs`);
it is not part of the repo yet; copy `lib.mjs` and the `0N-*.mjs` scenario scripts into the Chorus test tooling to regenerate fixtures.

---

## 4. Handshake

```
-> {"id":1,"method":"initialize","params":{"clientInfo":{"name":"chorus","title":"Chorus","version":"0.1.0"},
     "capabilities":{"experimentalApi":true,"optOutNotificationMethods":["mcpServer/startupStatus/updated"]}}}
<- {"id":1,"result":{"userAgent":"chorus/0.173.0 (Windows 10.0.26300; x86_64) xterm-256color (chorus; 0.1.0)",
     "codexHome":"C:\\Users\\<user>\\.codex","platformFamily":"windows","platformOs":"windows"}}
-> {"method":"initialized"}
```
[01, 08]. Facts:

- `userAgent` is `<clientInfo.name>/<codex version> (...)`. T3 extracts the version with
  `/\/(\S+)/` (`CodexAdapterV2.ts:2405`); the first `/` after the client name precedes the
  Codex version, so a client name containing `/` would break that regex.
- Any request before `initialize` returns error `-32600` `"Not initialized"`. A second
  `initialize` returns `-32600` `"Already initialized"`; T3 treats exactly that as success
  (`CodexAdapterV2.ts:2381-2385`). T3 serializes initialize behind a semaphore (`:2362`) and
  times it out after 30 s (`:354`) because "a hung app-server never answers".
- `clientInfo.name` is user-visible in Codex's analytics and in the thread `originator`
  field; choose a stable name (`chorus`).
- `capabilities.experimentalApi` (stable schema field, default off) gates experimental methods and
  fields. Without it, `thread/settings/update` fails with `-32600`
  `"thread/settings/update requires experimentalApi capability"` [08]. With it, `turn/start` accepts
  `collaborationMode`, `additionalContext`, `permissions`, `environments`; `thread/start` accepts
  `permissions`, `environments`, `dynamicTools`, `historyMode`; and the command approval request
  carries `availableDecisions` (diff of `schema-ts` vs `schema-ts-exp`; `availableDecisions` was present on the wire in [04]).
  T3 always sends `experimentalApi:true` (`CodexAdapterV2.ts:359-361`, `Provider.ts:621-624`).
- `capabilities.optOutNotificationMethods: string[]` silences exact method names for this
  connection. Verified: with `["mcpServer/startupStatus/updated","remoteControl/status/changed"]`
  neither arrived [08]. T3 opts out of `turn/diff/updated` (`CodexAdapterV2.ts:361`).
- Startup noise that arrives right after `initialized` even before any thread: `remoteControl/status/changed`
  `{"status":"disabled",...}` and `account/updated`
  `{"authMode":"chatgpt","planType":"plus","reason":"workspaceRoutingReady"}` [02]. Both are safe to ignore;
  `account/updated` tells Chorus the auth mode (`chatgpt` means the user's subscription is in use).
- **Malformed input is not answered.** A non-JSON line or a JSON line that is not a JSON-RPC
  message produces only a stderr line (`Failed to deserialize JSONRPCMessage: ...`) and no response
  on stdout [08]. A client must therefore time out requests (T3: 2 minutes per request,
  `CodexAdapterV2.ts:643`; after a timeout T3 retires the whole app-server because "the outcome of an
  unanswered request is unknown").
- Error responses use standard JSON-RPC codes but practically always `-32600` for client mistakes
  [01, 06, 08]. Examples seen: `"Invalid request: missing field `threadId`"`,
  `"no active turn to interrupt"`, `"thread not loaded: <uuid>"`, `"no rollout found for thread id <uuid>"`,
  `"thread not found: <uuid>"`. An unknown method returns `-32600` with a ~6 KB message
  listing every valid method (`unknown variant `does/notExist`, expected one of ...`); truncate
  error messages before logging them.

---

## 5. Request catalogue

`[live]` = exercised in a capture. `[schema]` = present in the generated 0.173.0 schema and
used by T3, not exercised here. Parameter and result types are in `fixtures/codex/schema/`.
The stable `ClientRequest` union has 110 methods, the experimental one 189
(`schema/json/ClientRequest*.json`).

### 5.1 Discovery and account (no model usage)

`model/list` [live, 01]. Params `{"includeHidden":true,"cursor":null,"limit":null,"modelProvider":null}`
(all optional). Result `{"data":[Model],"nextCursor":null}`; page until `nextCursor` is null
(T3: `Provider.ts:521-534`). Trimmed model on this account:

```json
{"id":"gpt-6-luna","model":"gpt-6-luna","displayName":"GPT-6-Luna","description":"Fast and affordable model for easier tasks.",
 "hidden":false,"isDefault":false,"upgrade":null,"upgradeInfo":null,"availabilityNux":null,"modelSpecialty":null,
 "supportedReasoningEfforts":[{"reasoningEffort":"low","description":"..."},{"reasoningEffort":"medium",...},{"reasoningEffort":"high",...},{"reasoningEffort":"xhigh",...},{"reasoningEffort":"max",...}],
 "defaultReasoningEffort":"medium","inputModalities":["text","image"],"supportsPersonality":false,"multiAgentVersion":"v2",
 "additionalSpeedTiers":["fast"],"serviceTiers":[{"id":"priority","name":"Fast","description":"1.5x speed"}],"defaultServiceTier":null,
 "availableAccessPrograms":{"cyber":["standard"],"daybreakAvailability":"enrollmentRequired"}}
```

Models listed (visible unless marked hidden; `*` = `isDefault`): `gpt-6.2-sol*` ("Fast, go-to model for coding
and everyday work"), `gpt-6.2-astra` ("most capable"), `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`,
`gpt-6-sol`, `gpt-6-luna` ("Fast and affordable model for easier tasks"), `gpt-5.6-luna`; hidden:
`gpt-reserve`, `gpt-5.6-sol`, `gpt-5.6-terra`, `codex-auto-review` (the auto-review model).
Reasoning efforts offered: sol/astra/terra: `low medium high xhigh max ultra`; luna and `gpt-reserve`:
`low medium high xhigh max` (no `ultra`). **"Cheapest" is my reading of the descriptions, not a price
list**: `gpt-6-luna` was used for every live turn with effort `low`. The effort string is open
(`ReasoningEffort = string` in the TS types), so do not hard-code the list; read it from `model/list`.

`account/read` [live, 01]. Params `{}`. Result keys: `account` (`{"type":"chatgpt","email":...,"planType":"plus","workspaceName":null}`),
`userId`, `requiresOpenaiAuth`, `workspaceRouting`. Treat the e-mail and ids as private; do not log them.
`account.type` `"chatgpt"` = subscription login; if it is anything else Chorus should warn that usage is not
subscription-billed. (Other values **unverified**.)

`account/rateLimits/read` [live, 01]. Params `null` (T3 sends `null`, `CodexAdapterV2.ts:5652`) or omitted.
See section 11.

`config/read` [live, 01; result withheld from fixture]. Params `{"includeLayers":false,"cwd":"..."}`. Returns the
effective config (`model`, `model_reasoning_effort`, `approval_policy`, `sandbox_mode`, `mcp_servers`, ...). It can
contain MCP server env values, so never persist it. T3 reads it per turn to learn `model_reasoning_summary` and
stdio MCP server names (`CodexAdapterV2.ts:8420-8430`).

`permissionProfile/list` [live, 10]: `{"data":[{"id":":read-only","allowed":true},{"id":":workspace","allowed":true},{"id":":danger-full-access","allowed":true}]}`.
`collaborationMode/list` [live, 10, experimental]: modes `plan` (default effort `medium`) and `default`.
`windowsSandbox/readiness` [live, 10]: `{"status":"ready"}`; other values `notConfigured`, `updateRequired`
(`WindowsSandboxReadiness.ts`). Call it at startup and surface a non-`ready` status; `windowsSandbox/setupStart` [schema]
exists to fix it.

### 5.2 Threads

`thread/start` [live, 02, 04-07]:

```json
{"id":2,"method":"thread/start","params":{
  "model":"gpt-6-luna","cwd":"C:/.../ws","approvalPolicy":"never","sandbox":"read-only",
  "ephemeral":true,"serviceName":"chorus","config":{"model_reasoning_effort":"low"}}}
```
Result (trimmed): `{"thread":{"id":"01a246ed-42cf-7901-ac90-6d12094f73f0","cwd":...,"ephemeral":false,"status":{"type":"idle"},"preview":"","turns":[],"forkedFromId":null,"model":"gpt-6-luna","modelProvider":"openai","path":"...rollout...jsonl","cliVersion":"0.173.0","originator":"...","source":"...","name":null,"gitInfo":null},
"model":"gpt-6-luna","modelProvider":"openai","serviceTier":"default","cwd":"...","approvalPolicy":"never","approvalsReviewer":"user",
"sandbox":{"type":"readOnly","networkAccess":false},"activePermissionProfile":null,"reasoningEffort":"low","multiAgentMode":"explicitRequestOnly",
"instructionSources":[...],"runtimeWorkspaceRoots":[...],"disabledPluginIds":[]}`.
Notes: ids are UUIDv7 strings. `sandbox` in the request is the **string** `SandboxMode` (`read-only`, `workspace-write`,
`danger-full-access`); the response echoes the **object** form `SandboxPolicy`. `ephemeral:true` threads are not written
to disk; I did not test resuming one (**unverified**, expect failure). `serviceName` is a free label.
`config` is a free-form override map in config.toml key syntax (dotted keys work, e.g. T3 sets
`shell_environment_policy.set.<VAR>`, `CodexAdapterV2.ts:1768-1820`). `thread/started` is also pushed as a notification.
Timing: 1.7-4.4 s.

`thread/resume` [live, 03]: `{"threadId":"...","excludeTurns":true,"cwd":"...","model":"gpt-6-luna","approvalPolicy":"never","sandbox":"read-only","config":{...}}`.
Result has the thread-start keys plus `collaborationMode`, `initialTurnsPage`, `turnsBackwardsCursor`, `itemsBackwardsCursor`.
With `excludeTurns:true`, `thread.turns` is `[]`; page history with `thread/turns/list`. Section 8.

`thread/fork` [live, 03]: `{"threadId":"...","excludeTurns":true,"lastTurnId":"...optional"}` -> new thread with `forkedFromId` set. Section 8.

`thread/read` [live, 02, 08]: `{"threadId","includeTurns":false}`. `includeTurns:true` works but pushes
`deprecationNotice` `{"summary":"Full-history hydration is deprecated for paginated threads; omit `includeTurns` ...; page with `thread/turns/list` and `thread/items/list`."}` [02].
Reading an id that does not exist: `-32600 "thread not loaded: <uuid>"` [08]. Reading a persisted-but-unloaded thread is **unverified**.

`thread/turns/list` [live, 03]: `{"threadId","itemsView":"full","limit":null,"cursor":null,"sortDirection":null}` -> `{"data":[Turn],"nextCursor":null}`;
default `itemsView` is `summary`; default order is descending.

`thread/list` [live, 03]: `{"limit":3,"cwd":"...","sortKey":"created_at"}` -> `{"data":[Thread],"nextCursor":null}` with `preview` = first user text.
`thread/loaded/list` [live, 03]: `{"data":["<id>",...],"nextCursor":null}` (ids of threads loaded in this process; empty after a fresh spawn).
`thread/unsubscribe` [live, 02]: -> `{"status":"unsubscribed"}`; other values `notLoaded`, `notSubscribed`.
`thread/delete` [live, 08]: -> `{}` and a `thread/deleted` notification; deletes the saved rollout. Used to clean up the lab threads.
`thread/archive`, `thread/unarchive`, `thread/name/set`, `thread/revert` (`{"threadId","beforeTurnId"}`, "does not revert local file changes"),
`thread/compact/start`, `thread/inject_items`, `thread/goal/*` [schema; T3 uses all of them, lines in section 13].

### 5.3 Turns

`turn/start` [live]:

```json
{"id":3,"method":"turn/start","params":{"threadId":"01a246ed-...",
  "input":[{"type":"text","text":"Reply with exactly the single word: pong","text_elements":[]}],
  "effort":"low","summary":"none"}}
```
Result: `{"turn":{"id":"01a246ed-4d69-...","rootTurnId":"...","items":[],"itemsView":"notLoaded","status":"inProgress","error":null,"startedAt":null,"completedAt":null,"durationMs":null}}`.
The response is **not** the start of work. `turn/started` follows (in [02] it arrived after the response, in T3 either order is handled,
`CodexAdapterV2.ts:8504`); the real work begins later (first `item/started` 2.7-9 s after the request across [02, 04], with the user's hooks and MCP servers loading; `turn/start` response latency ranged 0.1-7.8 s).
`text_elements` is required by the stable TS type (use `[]`). `input` item types: `text`, `image` (`url`/`fileId`), `localImage` (`path`),
`audio`, `localAudio`, `skill`, `mention` (`UserInput.ts`). Optional turn overrides (all "for this turn and subsequent turns"): `cwd`,
`approvalPolicy`, `approvalsReviewer`, `sandboxPolicy`, `model`, `serviceTier`, `effort`, `summary`, `outputSchema` (JSON Schema
constraining the final assistant message), `clientUserMessageId`. Experimental-only: `collaborationMode`, `additionalContext`, `permissions`.
Starting a turn on a thread that is already running a turn is **unverified** (use `turn/steer`).

`turn/steer` [schema]: `{"threadId","expectedTurnId","input":[...]}` -> `{"turnId"}`; adds input to the running turn (T3: `CodexAdapterV2.ts:9180`).
`turn/interrupt` [live, 06, 07]: `{"threadId","turnId"}` -> `{}` (section 7).
`review/start` [schema]: starts Codex's built-in code review; **unverified** here. Chorus should do reviews with a normal read-only thread
and its own review prompt so the review output is controllable and portable across providers.

---

## 6. Notification catalogue (server to client)

Stable 0.173.0 has 87 server notification methods (`schema/json/ServerNotification.json`). The ones a
turn actually produced in the captures, in the order seen for a plain turn [02, lean variant 03]:

```
thread/started            {"thread":{...}}
thread/status/changed     {"threadId","status":{"type":"active","activeFlags":[]}}        (idle | active | notLoaded | systemError)
thread/settings/updated   {"threadId","threadSettings":{"cwd","approvalPolicy","approvalsReviewer","sandboxPolicy","model","modelProvider","serviceTier","effort","summary","collaborationMode":{"mode":"default","settings":{"model","reasoning_effort","developer_instructions":null}},...}}
turn/started              {"threadId","turn":{"id","rootTurnId","items":[],"itemsView":"notLoaded","status":"inProgress","startedAt":1796486292,...}}
hook/started|completed    {"threadId","turnId","run":{"id","eventName":"sessionStart|userPromptSubmit|stop","handlerType":"command","status","sourcePath","durationMs","entries"}}   (only with user hooks)
item/started              {"item":{...},"threadId","turnId","startedAtMs"}
item/completed            {"item":{...},"threadId","turnId","completedAtMs","contentTokenCount"}
item/agentMessage/delta   {"threadId","turnId","itemId","delta":"pong"}
turn/moderationMetadata   {"threadId","turnId","metadata":{...}}                      (large, safe to ignore)
thread/tokenUsage/updated {"threadId","turnId","tokenUsage":{"total":{...},"last":{...},"modelContextWindow":258400}}
account/rateLimits/updated{"rateLimits":{...}}
thread/readState/changed  {...}   (ignore)
turn/completed            {"threadId","turn":{"id","status":"completed","items":[agentMessage...],"itemsView":"summary","error":null,"startedAt","completedAt","durationMs"}}
```

Item shapes seen (`ThreadItem` has 19 variants: `userMessage hookPrompt agentMessage functionCallOutput plan reasoning commandExecution
fileChange mcpToolCall dynamicToolCall collabAgentToolCall subAgentActivity webSearch imageView sleep imageGeneration
enteredReviewMode exitedReviewMode contextCompaction`):

```json
{"type":"userMessage","id":"01a246ed-717c-...","content":[{"type":"text","text":"...","text_elements":[]}]}
{"type":"agentMessage","id":"msg_02d48e...","text":"pong","phase":"final_answer","memoryCitation":null}
{"type":"commandExecution","id":"exec-daf9d16f-...","command":"\"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe\" -Command 'echo hello > approved.txt'",
 "cwd":"...","status":"inProgress|completed|declined","commandActions":[{"type":"unknown","command":"echo hello > approved.txt"}],
 "exitCode":0,"durationMs":1659,"aggregatedOutput":null,"source":"agent|unifiedExecStartup"}
{"type":"fileChange","id":"exec-e81c95a0-...","changes":[{"path":"C:\\...\\hello.txt","kind":{"type":"add"},"diff":"hi\n"}],"status":"inProgress|declined|completed"}
```

Rules that matter for the adapter:

- **Stream by `item/*`, not by `turn/completed.items`.** `turn/completed.turn.items` held only the
  `agentMessage` (`itemsView:"summary"`), not the user message or the command item [02, 04]. After an interrupt it
  held `[]` with `itemsView:"notLoaded"` and no `item/completed` was sent for the half-written agent message [06, 07]. Keep per-item
  state from `item/started`, `item/*/delta`, `item/completed`, or re-read with `thread/turns/list`.
- `agentMessage.phase` is `"final_answer"` for the closing answer; T3's schema also admits `commentary` and `partial_answer`
  (`scripts/generate.ts:171-190`). Treat the last `final_answer` item of the turn as the result.
- Other deltas (schema, not captured): `item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`,
  `item/commandExecution/outputDelta` `{"threadId","turnId","itemId","delta"}`, `item/fileChange/outputDelta`,
  `item/fileChange/patchUpdated`, `item/plan/delta`, `turn/plan/updated`, `turn/diff/updated`
  (T3 opts out of the last, `CodexAdapterV2.ts:361`). Reasoning summaries only appear when `summary` is not `"none"` (I used `"none"`).
- `thread/tokenUsage/updated` carries cumulative `total` and per-request `last`; a turn with one tool call emitted it twice
  [04: total 21541 then 43114 tokens]. A trivial "pong" turn cost ~22 000 input tokens, about 11 800 of them cached
  [02]; Chorus should budget for ~20k tokens of fixed context per Codex turn on this configuration.
- Notifications that this install pushes unprompted: `mcpServer/startupStatus/updated`
  `{"threadId","name":"<server>","status":"starting|...","error":null,"failureReason":null}` (8-20 per process in these captures),
  `remoteControl/status/changed`, `account/updated`, `thread/goal/cleared`, `deprecationNotice`, `warning`,
  `configWarning`, `model/rerouted`. Handle unknown methods by ignoring them (T3: `handleUnknownServerNotification`, `client.ts`).
- **Error notification** `error` (schema `ErrorNotification`, T3 `CodexAdapterV2.ts:5879`): `{"threadId","turnId","willRetry":bool,"error":{"message","codexErrorInfo","additionalDetails"}}`.
  `willRetry:true` is a transient provider retry; `willRetry:false` is followed by `turn/completed` with `status:"failed"` and the same
  error in `turn.error`. Not captured live (no failing turn occurred), **unverified** for 0.173.0.
- `CodexErrorInfo` values (schema): `contextWindowExceeded sessionBudgetExceeded usageLimitExceeded apiKeySpendLimitExceeded
  projectSpendLimitExceeded organizationSpendLimitExceeded rateLimitExceeded flexUnavailable serverOverloaded modelNotFound
  policyCapacityUnavailable inferenceHookDenied cyberPolicy bioPolicy misalignmentPolicyViolation tooManyDenials`, plus objects
  `{"httpConnectionFailed":{"httpStatusCode"}}`, `{"responseStreamConnectionFailed":{...}}`, and more. T3 notes Codex sends codes
  newer than its schema (`modelNotFound`), so the enum must be open (`generate.ts:197`).

---

## 7. Server requests, approvals, and interrupt

### 7.1 Server request methods (10 in 0.173.0, `schema/json/ServerRequest.json`)

`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`,
`item/tool/requestUserInput`, `mcpServer/elicitation/request`, `item/tool/call` (dynamic tools),
`account/chatgptAuthTokens/refresh`, `attestation/generate`, and the legacy `execCommandApproval`, `applyPatchApproval`.
**Chorus must answer every server request**, including ones it does not support; an unanswered request blocks the turn
(`thread/status/changed` shows `activeFlags:["waitingOnApproval"]` [07]). Unsupported ones get a JSON-RPC error response
`{"id":N,"error":{"code":-32601,"message":"..."}}` (T3 returns method-not-found via `CodexAppServerRequestError.methodNotFound`,
`client.ts` `dispatchRequest`). Do not answer `account/chatgptAuthTokens/refresh` with tokens: it exists for hosts that
supply ChatGPT tokens to Codex, which Chorus must never do. (Reason in section 14.)

### 7.2 Command approval round trip [04]

Trigger: `approvalPolicy:"untrusted"`, `sandbox:"workspace-write"`, prompt "Run exactly this shell command ...".

```
<- {"method":"item/started","params":{"item":{"type":"commandExecution","id":"exec-daf9d16f-...","command":"...powershell.exe\" -Command 'echo hello > approved.txt'","status":"inProgress",...}}}
<- {"id":0,"method":"item/commandExecution/requestApproval","params":{
     "kind":"command","threadId":"01a246ee-ae8b-...","turnId":"01a246ee-b52e-...","itemId":"exec-daf9d16f-...",
     "startedAtMs":1796486383779,"environmentId":"local",
     "command":"\"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe\" -Command 'echo hello > approved.txt'",
     "cwd":"C:\\...\\ws","commandActions":[{"type":"unknown","command":"echo hello > approved.txt"}],
     "proposedExecpolicyAmendment":["C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe","-Command","echo hello > approved.txt"],
     "availableDecisions":["accept",{"acceptWithExecpolicyAmendment":{"execpolicy_amendment":[...]}},"cancel"]}}
-> {"id":0,"result":{"decision":"accept"}}
<- {"method":"serverRequest/resolved","params":{"threadId":"...","requestId":0}}
<- {"method":"item/completed","params":{"item":{"type":"commandExecution",...,"status":"completed","exitCode":0,"durationMs":1659}}}
<- ... agentMessage "done" ... turn/completed {"status":"completed"}
```
Facts:

- Response shape: `{"decision": D}` with `D` one of `"accept"`, `"acceptForSession"`,
  `{"acceptWithExecpolicyAmendment":{"execpolicy_amendment":[argv...]}}` (remember this exact command prefix across sessions),
  `{"applyNetworkPolicyAmendment":{"network_policy_amendment":...}}`, `"decline"`, `"cancel"`
  (`CommandExecutionApprovalDecision.ts`). `params.availableDecisions` (experimental field) is the ordered list Codex wants shown:
  here `accept`, `acceptWithExecpolicyAmendment`, `cancel` - **`decline` was not listed** and I did not send `decline` for a command, so whether
  it is honored for commands is **unverified**; use only values from `availableDecisions` when present.
- `serverRequest/resolved` `{"threadId","requestId"}` follows the answer within 1 ms, and is also what releases the request when Codex
  settles it itself (turn ended, interrupted). T3 keys its pending-handler map on it (`protocol.ts:395`).
- `reason` holds the model's justification when it asks to run a command outside the sandbox. It may leave that out, and the request
  then has the same fields as an ordinary one [live, 0.180]. So a request without a `reason` does not say that the command stays inside.
- Approval requests carry **no diff**. For a file change the request is only
  `{"threadId","turnId","itemId","startedAtMs","reason":null,"grantRoot":null}` [05]; the paths and diff are in the preceding
  `item/started` `fileChange` item (`changes[].path`, `kind.type`, `diff`). Correlate by `itemId`. T3 does exactly this
  (`fileChangeKindsByItem`, handler at `CodexAdapterV2.ts:6705`).
- The `command` string is the already-wrapped Windows invocation (`powershell.exe -Command '...'`), and `commandActions[].command` is the
  inner command. Show the inner one to the user. The file `echo hello > approved.txt` was written as UTF-16LE with a BOM (bytes
  `FF FE 68 00 65 00 ...`), a Windows PowerShell quirk, not a Codex bug; agents that write files through shell redirection on Windows
  will produce UTF-16.
- T3's approval-decision mapping: Chorus-level `acceptAlways` becomes Codex `acceptForSession`; it keeps its own per-thread allowance set
  and answers repeat prompts of the same kind itself (`CodexAdapterV2.ts:6644-6700`).
- Approval ids: for commands T3 uses `approvalId ?? itemId` (`:6651`); the JSON-RPC request id is what you must echo in the response.

### 7.3 File change approval, decline [05]

Trigger: `approvalPolicy:"untrusted"`, `sandbox:"read-only"`, prompt "Use the apply_patch tool to create hello.txt".
```
<- item/started {"item":{"type":"fileChange","id":"exec-e81c95a0-...","changes":[{"path":".../ws/hello.txt","kind":{"type":"add"},"diff":"hi\n"}],"status":"inProgress"}}
<- {"id":0,"method":"item/fileChange/requestApproval","params":{"threadId","turnId","itemId":"exec-e81c95a0-...","startedAtMs":...,"reason":null,"grantRoot":null}}
-> {"id":0,"result":{"decision":"decline"}}
<- serverRequest/resolved {"requestId":0}
<- item/completed {"item":{"type":"fileChange",...,"status":"declined"}}
<- agentMessage "refused" ; turn/completed {"status":"completed","error":null}
```
`FileChangeApprovalDecision` is `accept | acceptForSession | decline | cancel`. A decline does **not** fail or stop the turn: the model sees
the refusal and continues (the stderr line `patch rejected by user` is expected). The file was not created. `cancel` (not exercised live, my
script would have switched to it after two declines) is documented in the schema type only; the exact stop semantics are **unverified**; T3
treats a Chorus-level "cancel the turn" as `turn/interrupt`, not as a `cancel` decision.

### 7.4 Interrupt [06, 07]

```
-> {"id":4,"method":"turn/interrupt","params":{"threadId":"01a246f0-36e6-...","turnId":"01a246f0-4039-..."}}
<- {"id":4,"result":{}}                                              (+14 ms)
<- {"method":"thread/status/changed","params":{"threadId":"...","status":{"type":"idle"}}}
<- {"method":"turn/completed","params":{"threadId":"...","turn":{"id":"01a246f0-4039-...","status":"interrupted","error":null,"items":[],"itemsView":"notLoaded","durationMs":3147}}}   (+18 ms)
```
- Interrupt during streaming [06]: no `item/completed` for the half-written message; keep the partial text from the deltas.
  What `thread/read` returns for that turn afterwards was not checked (**unverified**).
- Interrupt while an approval is **pending** [07]: the interrupt answers `{}`, `turn/completed` has `status:"interrupted"`, and **then**
  `serverRequest/resolved` arrives for the pending request id (the order was `turn/completed` then `serverRequest/resolved`). A late
  `{"id":0,"result":{"decision":"accept"}}` sent afterwards produced no error, no notification, and the command did not run.
  Chorus should drop its pending-approval UI on `serverRequest/resolved` or `turn/completed`, whichever comes first, and tolerate a response race.
- `turn/interrupt` for a finished or unknown turn id: error `-32600 "no active turn to interrupt"` (both cases give the same message) [06]. Treat it as
  "already stopped", not as a failure.
- T3 maps `turn/completed` `completed` to Chorus `interrupted` if it had asked for an interrupt (`CodexAdapterV2.ts:8150-8156`); in 0.173.0 the server
  already says `interrupted` in both cases tested, so that mapping may be for older builds (**unverified**). T3 also interrupts after exhausted provider
  retries (`:7967-7980`) and bounds each interrupt with a 10 s timeout.
- `thread/status/changed` goes `active` -> `idle` on interrupt; `active.activeFlags` is `["waitingOnApproval"]` or `["waitingOnUserInput"]`
  while blocked on the client (`ThreadActiveFlag.ts`).

### 7.5 Other server requests (schema only, not triggered)

- `item/tool/requestUserInput` `{questions:[{id,options?:[{label}]...}]}` -> `{"answers":{"<questionId>":{"answers":["label"]}}}`.
  T3's probe answers the first option or `"ok"` (`test/examples/codex-app-server-probe.ts`). Chorus has no human in the loop for worker agents:
  answer with the first option and log it, or fail the turn visibly.
- `item/permissions/requestApproval`: asks to widen the granted permission profile (T3: `CodexAdapterV2.ts:6778`).
- `mcpServer/elicitation/request`: an MCP server asks the user something (T3: `CodexAdapterV2.ts:6840`, `CodexMcpElicitation.ts`).
- Legacy `execCommandApproval` and `applyPatchApproval` (T3 handles them, `:6947`, `:7021`). A current server uses the `item/*` methods.

---

## 8. Resume and fork [03]

Process 1 ran a thread and exited (`thread/unsubscribe` -> `unsubscribed`, then stdin closed). Process 2 [03]:

```
-> thread/loaded/list {}                        <- {"data":[],"nextCursor":null}              (fresh process: nothing loaded)
-> thread/resume {"threadId":"01a246ed-42cf-...","excludeTurns":true,"cwd":...,"model":"gpt-6-luna","approvalPolicy":"never","sandbox":"read-only","config":{"model_reasoning_effort":"low"}}
<- {thread:{...,"turns":[],"status":{"type":"idle"}}, model, approvalPolicy, sandbox, reasoningEffort, collaborationMode, initialTurnsPage, turnsBackwardsCursor, itemsBackwardsCursor}
-> thread/turns/list {"threadId":...,"itemsView":"full"}   <- 1 turn: userMessage + agentMessage "pong"
-> turn/start "Which single word did I ask you to reply with before? ..."   <- agentMessage "pong"   (context really carried over)
-> thread/fork {"threadId":"01a246ed-...","excludeTurns":true}   <- {"thread":{"id":"01a246ee-627f-...","forkedFromId":"01a246ed-..."}}
-> thread/loaded/list  <- both ids
```
Rules:

- Persistence is by thread id on disk under `CODEX_HOME` (the thread object has a `path` to the rollout file). Chorus only needs to store the
  thread id (UUIDv7) and the cwd/model it used. Start a new app-server process, `initialize`, then `thread/resume`; no re-send of history is needed.
- Resume accepts per-thread overrides (`model`, `cwd`, `approvalPolicy`, `approvalsReviewer`, `sandbox`, `config`, `baseInstructions`,
  `developerInstructions`). Pass them again on every resume; a resumed thread otherwise keeps the stored settings.
- Resume of an id with no rollout: `-32600 "no rollout found for thread id <uuid>"` [08]. T3 additionally handles messages matching
  `session \S+ is archived` (call `thread/unarchive`, retry) and `thread \S+ is closing` (wait for `thread/closed`, up to 10 s, retry)
  (`CodexAdapterV2.ts:8357-8378`); these two messages were not produced in my runs (**unverified**).
- Fork: `thread/fork {threadId, lastTurnId?, excludeTurns?}` creates a new thread id with the source's history up to and including `lastTurnId`
  ("The referenced turn cannot be in progress", `ThreadForkParams.ts`). `forkedFromId` records lineage. For a turn-level fork T3 forks the whole thread
  and then reverts the extra turns when the history is paginated (`CodexAdapterV2.ts:10178-10240`, `CodexThreadRevert.ts`).
  `thread/revert {threadId, beforeTurnId}` rewrites persisted conversation history only, not files.
- Both threads were loaded in the process after the fork (`thread/loaded/list`). `thread/started` is pushed for the fork.
- Chorus mapping: **"continue this worker"** = `thread/resume` + `turn/start`; **"try an alternative"** = `thread/fork`; **"hand a plan to a reviewer
  on another provider"** is not a Codex feature, build it by passing text into the other provider's session.
- Cleanup: `thread/delete {threadId}` -> `{}` + `thread/deleted` [08]. Use `ephemeral:true` for throwaway threads (reviews, probes) so nothing is
  left in `~/.codex/sessions`.

---

## 9. Model, reasoning effort, sandbox and approval settings

| Setting | Where | Values | Verified |
|---|---|---|---|
| Model | `thread/start`/`thread/resume` `model`; `turn/start` `model` (persists for the thread) | ids from `model/list` | live (`gpt-6-luna`) |
| Reasoning effort | `turn/start` `effort`; or thread `config.model_reasoning_effort` | per-model list, `low`...`ultra` | live: both set to `low`, thread echoed `"reasoningEffort":"low"` and `thread/settings/updated.effort:"low"` |
| Reasoning summary | `turn/start` `summary` | `auto concise detailed none` | live: `none` |
| Approval policy | `thread/start`/`resume`/`turn/start` `approvalPolicy` | `"untrusted"`, `"on-request"`, `"never"`, `{"granular":{sandbox_approval,rules,skill_approval,request_permissions,mcp_elicitations}}` | live: `never`, `untrusted` |
| Approval reviewer | `approvalsReviewer` | `user`, `auto_review`, `guardian_subagent` | live: echoed `user`; others unverified |
| Sandbox (thread) | `thread/start` `sandbox` | `read-only`, `workspace-write`, `danger-full-access` | live: all three except `danger-full-access` |
| Sandbox (turn) | `turn/start` `sandboxPolicy` | `{"type":"dangerFullAccess"}`, `{"type":"readOnly","networkAccess":bool}`, `{"type":"externalSandbox","networkAccess":...}`, `{"type":"workspaceWrite","writableRoots":[abs paths],"networkAccess":bool,"excludeTmpdirEnvVar":bool,"excludeSlashTmp":bool}` | shape from schema; the thread-level echo was seen live |
| Working dir | `cwd` | absolute path (forward slashes accepted on Windows; echoed back as `C:\...`) | live |
| Service tier | `serviceTier` / `serviceTierForTurn` | `model/list.serviceTiers[].id` (here `priority`), `"default"` | unverified; T3 omits it under ChatGPT subscription sharing (`CodexAdapterV2.ts:986`) |
| Structured final answer | `turn/start` `outputSchema` | JSON Schema | unverified |
| Permission profile | experimental `permissions` on thread/turn | `:read-only`, `:workspace`, `:danger-full-access` (from `permissionProfile/list`) | list live, selection unverified |
| Collaboration mode | experimental `collaborationMode` on `turn/start` | `{"mode":"plan"|"default","settings":{"model","reasoning_effort","developer_instructions"}}` | read live in `thread/settings/updated`; sending it unverified |

Notes:

- In the JSON schema every field of `SandboxPolicy.workspaceWrite` except `type` has a default (`required:["type"]`), while the generated TS
  type marks them required. T3 sends `{"type":"workspaceWrite"}` alone (`CodexAdapterV2.ts:885-897`). I did not send a turn-level `sandboxPolicy`
  (**unverified**); the thread-level string form is what I verified, and the server echoed
  `{"type":"workspaceWrite","writableRoots":[],"networkAccess":false,"excludeTmpdirEnvVar":false,"excludeSlashTmp":false}` [04].
- Approval policy semantics observed: `never` produced no requests [02, 03, 06]; `untrusted` + `workspace-write` asked before running even
  an `echo` [04]; `untrusted` + `read-only` asked before an `apply_patch` write [05].
- Windows: `workspace-write` ran the approved command with `exitCode:0` while `windowsSandbox/readiness` was `ready` [04, 10].
  Behavior with a not-ready sandbox is **unverified**.
- T3's four runtime modes, usable as Chorus presets (`CodexAdapterV2.ts:870-915`):
  `approval-required` = `untrusted` + `readOnly`; `auto-accept-edits` = `on-request` + `workspaceWrite`;
  `auto` = `on-request` + `workspaceWrite` + `approvalsReviewer:"auto_review"`; `full-access` =
  `{"granular":{"mcp_elicitations":true,"request_permissions":false,"rules":false,"sandbox_approval":false,"skill_approval":false}}` +
  `dangerFullAccess`. T3's comment: plain `never` "also rejects browser and app access prompts before the client sees them", which is why it uses
  `granular`; under granular Codex still asks for commands it deems dangerous, so T3 auto-accepts those (`:6633-6643`).
- Effort caveat from T3 (`CodexAdapterV2.ts:8956`): "A loaded thread runs at its load effort; a higher turn/start effort is ignored." and
  `:931`: without an explicit effort Codex falls back to `config.toml`, which may name an effort the chosen model rejects. **Always send the effort
  explicitly, both in the thread `config.model_reasoning_effort` and on `turn/start`** (what I did). The user's own `config.toml` has
  `model_reasoning_effort = "max"` and `model = "gpt-6.2-astra"`, so omitting these would silently run an expensive model.
- `turn/start` overrides persist ("for this turn and subsequent turns"). T3 therefore resends model, effort, approval policy and sandbox on every turn
  (`CodexAdapterV2.ts:1033-1052`) and says "Codex keeps no per-thread choice for this" for `cyberAccessProgram`. Do the same so a resumed thread
  never inherits stale settings.
- Suggested Chorus role presets (my recommendation, built on the verified combinations): **conductor/planner** and **reviewer** = `never` +
  `read-only`; **supervised worker** = `untrusted` or `on-request` + `workspace-write` with Chorus answering approvals; **autonomous worker** =
  `on-request` + `workspace-write` + approvalsReviewer `auto_review` (unverified) or T3's `granular` + `dangerFullAccess` only when the user opts in.

---

## 10. Models and "cheapest" selection

`model/list` rows have `isDefault`, `hidden`, `supportedReasoningEfforts`, `defaultReasoningEffort`, `serviceTiers`, `upgrade`. The default on this
account is `gpt-6.2-sol` (default effort `low`). The user's `config.toml` overrides it to `gpt-6.2-astra` with effort `max`. Chorus should
always pass `model` and `effort` itself. For probes use a `luna` model with `low` effort. Mapping to the user's stated tiers: hardest tasks ->
`gpt-6.2-sol` at `max` or `xhigh` (both are listed for sol); that is a model-routing choice for Chorus, not something the protocol enforces.

---

## 11. Rate limits and usage

Pull: `account/rateLimits/read` [01]:

```json
{"ordinaryUsageAllowed":true,
 "rateLimits":{"limitId":"codex","limitName":null,"normalModelSlug":null,
   "primary":{"usedPercent":98,"windowDurationMins":300,"resetsAt":1796491727},
   "secondary":{"usedPercent":49,"windowDurationMins":10080,"resetsAt":1796901532},
   "credits":{"hasCredits":false,"unlimited":false,"balance":"0"},"individualLimit":null,
   "spendControlReached":false,"planType":"plus","rateLimitReachedType":null},
 "rateLimitsByLimitId":{"codex":{...same...}},
 "rateLimitResetCredits":{"availableCount":1,"credits":[{"id":"...","resetType":"codexRateLimits","status":"available","grantedAt":...,"expiresAt":...,"title":"Full reset (Weekly + 5 hr)"}]},
 "accountId":"...","rateLimitUpsell":...}
```
Push: `account/rateLimits/updated {"rateLimits":{...}}` arrived after each model request: once per `thread/tokenUsage/updated` in [02-05] (twice in the tool-call turns [04, 05]), and once even for the interrupted turns [06, 07], where `thread/tokenUsage/updated` came 0 and 1 times. In this lab the 5-hour
window moved 98 -> 99 `usedPercent` during the interrupt capture [06]. Times are epoch **seconds** (`resetsAt: 1796491727` = 2026-12-05T17:28:47Z).

Rules (T3: `codexUsageLimits.ts`):

- `primary` is the short window (here 300 min = 5 h), `secondary` the weekly (10080 min). Without `windowDurationMins` T3 assumes 5 h/weekly on paid plans and
  monthly on `free`/`go` (`codexUsageLimits.ts:65-67`). Use `windowDurationMins` when present.
- Only `limitId:"codex"` is the main allowance; snapshots with another `limitId` are model-specific and must not overwrite it (`codexUsageLimits.ts:64`, `:174`).
- Notifications are **partial**: omitted fields keep earlier values, so merge (`mergeCodexRateLimits`, `codexUsageLimits.ts:169-188`).
- Window exhausted = `usedPercent >= 100`; the continuation time is the latest `resetsAt` of all exhausted windows (`codexUsageLimitResetAt`, `codexUsageLimits.ts:190`).
  Fallback when no snapshot: parse the English text "Try again at 3:37 PM." from the error message (`codexMessageResetAt`).
- A run's first 429 can arrive before any snapshot, so T3 calls `account/rateLimits/read` after a usage-limit failure (`CodexAdapterV2.ts:5649-5665`).
- `rateLimitReachedType` and `spendControlReached` flag a hit limit; `ordinaryUsageAllowed:false` is the gate (the `false` case was not observed).
- `rateLimitResetCredits` is a free "reset" credit the account can burn with `account/rateLimitResetCredit/consume` [schema]. **Chorus must never call that
  automatically**; it spends something the user owns. T3 surfaces the count only (`codexResetCreditsToContract`).
- For scheduling, expose `usedPercent` per window per provider and refuse to start new Codex workers above a user-set threshold (e.g. 95%). At the time of
  this research the 5 h window was already at 98-99%, so live runs were kept to 6 short turns.

Per-turn usage: `thread/tokenUsage/updated.tokenUsage` = `{"total":{"totalTokens","inputTokens","cachedInputTokens","cacheWriteInputTokens","outputTokens","reasoningOutputTokens"},"last":{...},"modelContextWindow":258400}` [02].
`total` is cumulative for the thread, `last` is the most recent model request. T3 sums per turn (`CodexTurnTokenUsage.ts`).

---

## 12. Errors, exit behaviour and decoding policy

- **Process exit**: stdout EOF precedes the exit event in Node, so wait ~250 ms for the exit code before classifying a crash (T3: `protocol.ts:232`,
  `EXIT_STATUS_GRACE`). On exit reject all pending requests and mark all running turns failed with the stderr tail [09].
- **Request failure** returns `{"error":{"code":-32600,"message":"..."}}`; there is no structured error data in the cases seen.
- **Turn failure** is `turn/completed` with `status:"failed"` and `turn.error = {"message","codexErrorInfo","additionalDetails","misalignment"}` (schema
  `TurnError.ts`; no live failing turn, **unverified** on the wire). T3 retries `serverOverloaded` by continuing the thread with empty input
  (`CodexAdapterV2.ts:7986`) and fails turns that end on repeated HTTP 429 as `usage_limit`.
- **Hung server**: no answer within a deadline -> retire the process and start a new one; resume threads by id (T3: `CodexAdapterV2.ts:2429-2460`, `withAppServerDeadline` at `:2450`).
- **Decode permissively.** T3 generates Effect schemas from Codex's JSON schema and then hand-patches because the closed enums drop messages
  (`scripts/generate.ts:167-197`): `PlanType` -> any string, `HookEventName` -> any string, `MessagePhase` gains `partial_answer`,
  `CodexErrorInfo` -> open string enum. It also logs one warning per distinct decode failure and **drops** the offending notification
  (`client.ts` `warnUndecodableNotification`), and its generated `turn/start` params miss fields that the wire accepts
  (`client.ts:89`). The T3 clone pins schema ref `687a119f0fcaace47e1f1abcc77cec6c813fd6da` (`scripts/generate.ts:16`), generated from GitHub, not from the
  installed binary. Chorus should generate from the installed binary (`app-server generate-json-schema`) at build time and also check
  `codex --version` at runtime; on a version mismatch keep working but log it.
- T3 bounds incoming lines at 128 MiB (`protocol.ts:22`) and buffers at most 32 unread notifications and 32 requests in a **sliding** queue
  (`protocol.ts:20,169-171`): older ones are silently dropped when the consumer is slow. Chorus should not drop; use an unbounded or
  back-pressured queue and persist the event log.

---

## 13. T3 method index (where each call lives)

All in `CodexAdapterV2.ts` unless noted. `initialize` 2374; `initialized` notify 2423; `config/read` 2466, 8423; `thread/start` 8896;
`thread/resume` 8364, 4152; `thread/fork` 10178; `thread/read` 1296, 4135, 9955; `thread/unsubscribe` 8395; `thread/archive` 9252;
`thread/name/set` 2583; `thread/compact/start` 9028; `thread/inject_items` 2324, 9056; `thread/goal/set|get|clear` 5838, 8552-8644;
`thread/settings/update` 8808 (experimental, missing from the published schema, `scripts/generate.ts:70`); `turn/start` 8489; `turn/steer` 9180;
`turn/interrupt` 3687, 5844, 7972, 9444, 9503, 9673, 10047; `mcpServerStatus/list` 8734, 9847; `mcpServer/oauth/login` 9865;
`account/rateLimits/read` 5652; `model/list` `Provider.ts:526`; `account/read` `Provider.ts:760`; `skills/list` `Provider.ts:774`.
Server requests: command approval 6622, file change 6705, permissions 6778, MCP elicitation 6840, legacy exec 6947, legacy patch 7021, user input 7090.
Notifications: `account/rateLimits/updated` 5617, `thread/tokenUsage/updated` 5668, `error` 5879, `turn/completed` 8134, `item/started` 6085, `item/completed` 6244.

---

## 14. Pitfalls checklist (T3 history plus this lab)

From T3 code (cited above): generated schema lacks fields the wire accepts; closed enums break on newer Codex values; second `initialize` errors;
hung server needs deadlines and process retirement; archived/closing thread resume races; effort on a loaded thread is ignored; `never` policy hides
browser/app prompts; resuming without the reviewer resets Auto reviewer; sliding notification queues lose events; `~` in `CODEX_HOME` not expanded.

From this lab (all live):

1. Server request ids start at `0` (falsy).
2. Malformed stdin lines get no response, only stderr.
3. No `jsonrpc` field anywhere; do not require it on input or send it (sending it is **unverified**; the server ignored its absence).
4. `turn/start` returns `inProgress` immediately; real start is `turn/started`; delays of 2-9 s were seen before the first model token with the user's hooks/MCP servers.
5. `turn/completed` is lossy (`itemsView:"summary"` or `"notLoaded"`); build state from `item/*`.
6. Interrupt leaves no `item/completed` for the partial message and resolves a pending approval *after* `turn/completed`.
7. File-change approvals contain no diff; join with the earlier `fileChange` item.
8. Command text is already wrapped in `powershell.exe -Command`; show `commandActions[].command`.
9. stderr contains ERROR lines for normal outcomes (declined patch).
10. Two `codex` installs (0.172.0 npm shim, 0.173.0 native) and `.cmd` needs `shell:true` on Node 24.
11. User `config.toml`, hooks, plugins and MCP servers load inside app-server: 8-20 MCP startup notifications, hook events, ~22 000 input tokens for a one-word reply.
12. `thread/read includeTurns:true` is deprecated (`deprecationNotice`); use `thread/turns/list`.
13. Do not call `account/rateLimitResetCredit/consume` or answer `account/chatgptAuthTokens/refresh`; the first spends a user asset, the second would mean Chorus handles login tokens.
14. Do not persist `config/read`, `account/read` or `account/rateLimits/read` results in logs: they contain e-mail, account ids, MCP env.
15. Windows output encoding: files written by `echo > file` in Windows PowerShell are UTF-16LE.

---

## 15. Fixture index (`docs/research/fixtures/codex/`)

| File | Scenario | Live model turns |
|---|---|---|
| `01-meta.ndjson` | pre-init error, initialize, double initialize, unknown method, bad params, `model/list`, `account/read`, `account/rateLimits/read`, `config/read` (keys only) | 0 |
| `02-plain-question.ndjson` | (a) `thread/start`, one `turn/start` ("pong"), `thread/read`, `thread/unsubscribe`, exit 0; default features (hooks and MCP noise) | 1 |
| `03-resume-and-fork.ndjson` | (d) second process: `thread/loaded/list`, `thread/resume`, `thread/turns/list`, a turn proving context, `thread/fork`, `thread/list` | 1 |
| `04-approval-command-accept.ndjson` | (b) command approval answered `accept`; `serverRequest/resolved` | 1 |
| `05-approval-filechange-decline.ndjson` | (b) file change approval answered `decline`; stderr line | 1 |
| `06-interrupt-streaming.ndjson` | (c) interrupt after the first delta; repeat and bogus interrupts | 1 |
| `07-interrupt-pending-approval.ndjson` | (c) interrupt while approval is pending; late response | 1 |
| `08-edge-optout-garbage-cleanup.ndjson` | `experimentalApi:false`, opt-out, garbage lines, gated method, missing-thread errors, `thread/delete` | 0 |
| `09-process-killed-midflight.ndjson` | kill with a request in flight | 0 |
| `10-permission-profiles-and-modes.ndjson` | `permissionProfile/list`, `collaborationMode/list`, `windowsSandbox/readiness` | 0 |
| `schema/ts/` | 273 generated TS files: the type closure of every method used above (`codex app-server generate-ts`) | - |
| `schema/ts-experimental/` | 74 files that differ with `--experimental` (turn/thread params, `availableDecisions`, collaboration modes, permission profiles) | - |
| `schema/json/` | method unions (`ClientRequest`, `ServerRequest`, `ServerNotification`, `ClientNotification`), the v2 definitions bundle, experimental `ClientRequest` | - |

Total live model turns: 6, all `gpt-6-luna`, effort `low`, `summary:"none"`. Lab threads from 02/03 were deleted with `thread/delete` (08);
scenarios 04-07 used `ephemeral:true`.

## 16. Unverified list (collected)

`codex exec --json` event shapes; concurrent threads in one app-server; turn-level `sandboxPolicy` objects; `approvalsReviewer:"auto_review"`;
`decline`/`cancel` decisions on a command approval; the `error` notification and failed-turn shape; usage-limit (429) behavior and
`ordinaryUsageAllowed:false`; `turn/steer`; `thread/archive`/`unarchive` and the "archived"/"closing" resume errors; `thread/revert`; `review/start`;
`outputSchema`; resuming an `ephemeral` thread; `thread/read` of a persisted-but-unloaded thread; what is persisted for an interrupted turn;
`thread_unload_delay_secs=0`; `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`; behavior with a `notConfigured` Windows sandbox; `item/tool/requestUserInput`,
`item/permissions/requestApproval`, MCP elicitation; transports other than stdio.
