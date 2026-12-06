# Driving Google Antigravity CLI (`agy`) from Chorus

Status: research result, written 2026-12-06. Every protocol shape below comes from a live capture on this
machine or from a cited T3 Code file and line. Anything else is labelled `UNVERIFIED`.

Evidence tags used throughout:

- `[live: <fixture>]` captured on this machine; the raw lines are in `docs/research/fixtures/agy/<fixture>`.
- `[T3 <path>:<line>]` read in the T3 Code clone (path relative to its repo root). T3 was only read, never run.
- `[changelog <version>]` the release notes embedded in `agy.EXE` (read with `agy changelog` and by reading strings out of the binary).
- `UNVERIFIED` no live capture and no source citation.

Short T3 file names in citations stand for these paths (all inside the T3 clone):

| Short name | Path |
| --- | --- |
| `AntigravityAcpSupport.ts`, `AntigravityProtocol.ts`, `AntigravityTurnOutcome.ts`, `AntigravityChildWork.ts`, `AntigravityEditLocation.ts` | `apps/server/src/provider/acp/` |
| `AntigravityAdapterV2.ts` | `apps/server/src/orchestration-v2/Adapters/` |
| `antigravityAuthSupport.ts`, `antigravityUsageLimits.ts` | `apps/server/src/provider/` |
| `registry adapter.ts` | `packages/provider-acp-registry/src/server/adapter.ts` |
| `provider-acp/src/server/adapter.ts`, `AcpSessionRuntime.ts`, `runtimeModel.ts` | `packages/provider-acp/src/server/` |
| `client.ts` | `packages/effect-acp/src/client.ts` |
| `McpProviderSessions.ts` | `packages/provider-core/src/server/` |
| `toolOutput.ts`, `usageLimits.ts`, `model.ts` | `packages/shared/src/` (`model.ts` is in `packages/contracts/src/`) |

Machine and versions under test:

| Item | Value |
| --- | --- |
| agy | 1.5.25 (the brief said 1.5.24; `agy.EXE` was replaced on disk at 00:07 on 2026-12-06, before my first call; `agy --version` printed 1.5.25) |
| agy path | `C:\Users\user\AppData\Local\agy\bin\agy.EXE` (281 MB Go binary, directly spawnable) |
| Sign-in | Google AI Pro tier, reported in `session/new` `_meta.antigravity.tier` `[live: init-session-new]` |
| ACP protocol version | sending `protocolVersion: 1` returned `1` `[live: init-session-new]`; T3, which asked for the v2 preview, got `2` with v1-shaped payloads `[T3 client.ts:1113-1116]` |
| Official TS SDK | `@agentclientprotocol/sdk` 2.12.1 (stable surface is protocol v1). The old name `@zed-industries/agent-client-protocol` is deprecated at 0.4.5: "renamed to @agentclientprotocol/sdk" (`npm view`) |
| opencode | 2.4.5 at `C:\Users\user\AppData\Roaming\npm\node_modules\@opencode\cli\bin\opencode.exe` (the brief said 2.4.4) |
| Node | v24.17.0 |

---

## 1. Recommendation

**Drive agy through `agy acp` (Agent Client Protocol over stdio). Keep print mode only as a fallback and for one-shot probes.**

Reasons, each backed by a capture:

1. Permission round trip exists only in ACP. In print mode the run starts with `permission_mode: always-proceed`
   and tools that need confirmation are soft-denied `[live: print-mode-stream-json]`, `[changelog 1.1.3: "headless (-p) runs ... soft-deny such tools and print a stderr notice naming the allow-rule needed"]`.
   In ACP, `session/request_permission` reaches the client and rejecting it makes the tool call fail without side effects `[live: permission-reject-strict]`.
2. Cancel is a protocol message in ACP: `session/cancel` returned `stopReason: "cancelled"` in 111 ms mid-stream and 313 ms with a permission request pending, and the session stayed usable `[live: cancel-midturn]`.
   Print mode can only be killed.
3. One process serves many sessions. Two sessions ran prompts concurrently in one `agy acp` process (both done in about 5.1 s) `[live: concurrent-sessions-and-system-prompt-append]`.
   Print mode pays the 13+ second startup per process (19.2 s wall for a one-word answer) `[live: print-mode-stream-json]`.
4. Sessions can be listed, resumed, loaded, forked and closed, and model, effort and mode can be changed between turns `[live: load-replay-list-fork-close, plain-prompt-and-config]`.
5. Structured tool calls: `kind` (`edit`, `execute`), `locations`, diffs, `rawInput`, `rawOutput`, and `usage_update` `[live: permission-roundtrip]`.

What print mode is still good for:

- `agy usage --json` (quota, no model call) `[live: usage.json]`.
- Health probes: `agy --version`, `agy models`.
- `--json-schema` forces a structured final result (flag text in `agy --help`; `UNVERIFIED` live). It could replace "ask the model for JSON and validate it" for reviewer verdicts.
- Multi-turn without ACP: `-p= --input-format stream-json --output-format stream-json` keeps one conversation open across lines on stdin `[live: print-mode-stream-json-input]`. See section 12.

Official SDK: `@agentclientprotocol/sdk` 2.12.1 completed `initialize`, `session/new` and `session/set_config_option` against agy 1.5.25
without complaint `[live: lab script s-sdk.mjs, output "SDK OK"; no fixture file]`. It was not tried for prompts or permissions.
The hand-written client in the lab (about 150 lines, `acpclient.mjs`) handled every agy behaviour documented here.
Recommendation: use the SDK for types and `ndJsonStream`, but keep the request/response loop in Chorus code so agy quirks
(string request ids, duplicated snake_case keys, extra `name`/`args` fields on tool calls, in-band quota errors) stay under our control.

---

## 2. Spawn recipe

### 2.1 Command line

```text
C:\Users\user\AppData\Local\agy\bin\agy.EXE acp [flags]
```

Flags of `agy acp` (from `agy acp --help` `[live]`): `--add-dir`, `--agent`, `--app-data-dir` (default `antigravity-cli`),
`--gemini-dir` (default `.gemini`), `--dangerously-skip-permissions`, `--sandbox`, `--process-per-session`, `--login`,
`--log-file`, `--disable-telemetry`, `--ide-mcp-port`, `--include-default-customizations`, `--stdio` (default), `--worker` (internal).

### 2.2 Process options

| Setting | Value | Why |
| --- | --- | --- |
| `spawn` | `spawn(agyExe, ["acp", ...], { stdio: ["pipe","pipe","pipe"], windowsHide: true, cwd })`, `shell: false` | works directly, `agy.EXE` is a real executable `[live]` |
| env `AGY_CLI_DISABLE_AUTO_UPDATE` | `"true"` | T3 sets it: "agy's troubleshooting docs specify "true"; the interactive CLI keeps self-updating with "1"" `[T3 apps/server/src/provider/antigravityAuthSupport.ts:233-234]`. Used in every run in this research |
| stdin | pipe, JSON-RPC lines, UTF-8, `\n` terminated | `[live]` |
| stdout | one JSON object per line. Tolerate non-JSON lines | with sign-in pending agy prints `Open the following link to authenticate the ACP server: <url>` on stdout `[T3 antigravityAuthSupport.ts:27-28, 673-737]` (`UNVERIFIED` live: already signed in) |
| stderr | capture, do not parse. A single line can hold a 16 KiB authorization URL | `[T3 packages/provider-acp/src/server/AcpSessionRuntime.ts:94-95]` |
| cwd | any directory. The session working directory is the `cwd` in `session/new` | since 1.5.13 shell commands run in the session cwd `[changelog 1.5.13]` |
| shutdown | `stdin.end()`; the process exited with code 0 on every run `[live]`. Fall back to `taskkill /PID <pid> /T /F` after 4 s | `[live: acpclient.mjs close()]` |
| startup timeout | at least 90 s | `initialize` took 0.3-33 s and `session/new` 2-6 s in my runs (see 14, quirk 1). T3 uses 90 s `[T3 AcpSessionRuntime.ts:89-90]` |

Do not run `agy <anything>` without a timeout. My very first `agy --version` call hung for more than four minutes and had to be killed;
the next calls returned in about 1 s. Cause not determined (`UNVERIFIED`).

### 2.3 Which profile (settings) agy uses

agy reads `settings.json` from `<gemini-dir>/<app-data-dir>/`. Defaults give `~/.gemini/antigravity-cli/settings.json` `[live: file exists there]`.
The keys `toolPermission`, `permissions.allow`, `agentMode` and `allowNonWorkspaceAccess` there decide whether the agent asks for permission at all (section 7).
On this machine the user's file has `toolPermission: "always-proceed"`, so **with the default profile agy never sends `session/request_permission`**.

For a Chorus-controlled permission policy, spawn with a private profile:

```text
agy acp --gemini-dir <chorus-profile-dir> --app-data-dir antigravity-acp
```

with `<chorus-profile-dir>\antigravity-acp\settings.json` containing, for example:

```json
{ "toolPermission": "request-review", "agentMode": "default" }
```

This is the same layout T3 uses (`--gemini-dir <profile> --app-data-dir antigravity-acp` and `<profile>/antigravity-acp/settings.json`) `[T3 antigravityAuthSupport.ts:561-591]`.

Verified on this machine: a private profile with no sign-in of its own still ran authenticated prompts,
because the Google sign-in lives in one OS keyring entry shared by every profile `[live: permission-roundtrip]`;
T3 documents the same: "keeps Google sign-ins in one OS keyring entry for every profile, unless it believes it runs over SSH" `[T3 antigravityAuthSupport.ts:226-229]`.
Do not set `GEMINI_HOME`, `AGY_ACP_FORCE_FILE_STORAGE` or `SSH_CONNECTION` for a user-signed-in install; T3 sets them only to run its own managed sign-in.

A private profile has a second benefit: it does not load the owner's global skills, so `available_commands_update` listed 13 commands instead of 211 and the first reply of a session used about 14.5k context tokens instead of about 26.6k `[live: permission-roundtrip vs plain-prompt-and-config]`.

The agy docs embedded in the binary list the valid `toolPermission` values: `always-proceed`, `request-review`, `strict`, `proceed-in-sandbox`
(`request-review` is the default) `[binary strings, agy.EXE offset 89462646]`.

### 2.4 One process per session or one process for many

- One `agy acp` process served two sessions concurrently `[live: concurrent-sessions-and-system-prompt-append]`.
- `agy acp --process-per-session` starts a front process plus one `agy.exe acp --worker ...` child per session. Closing the sessions with `session/close`
  ended the children; the front process stayed `[live: process-per-session-and-mcp-servers]`. Isolation under load is `UNVERIFIED`.
- T3 builds one runtime (one process) per session `[T3 apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts:166-181]` (read from the structure, not run).

Suggested default for Chorus: one `agy acp` process per worker run, because it gives crash isolation and an obvious kill target.
Use a shared process only if startup cost (up to 33 s cold) dominates.

---

## 3. Wire format

- Transport: newline-delimited JSON-RPC 2.0 on stdio.
- Client request ids: numbers (`1`, `2`, ...).
- **Agent request ids are strings**, for example `"id":"1"`. The response must echo the id with the same type `[live: permission-roundtrip]`.
- Notifications have no `id`.
- Unknown client-side methods: answer `{"error":{"code":-32601,"message":"..."}}`. agy never needed `fs/*` or `terminal/*` when the client advertised both as false `[live]`.
- Error codes seen `[live: plain-prompt-and-config, load-replay-list-fork-close]`:

| Situation | Code | Message |
| --- | --- | --- |
| unknown model id in `session/set_config_option` | -32602 | `Unknown model ID: no-such-model` |
| unknown mode in `session/set_mode` | -32602 | `Unknown mode: yolo` |
| `session/load` of an unknown session | -32002 | `Session not found: <id>` |
| `session/resume` of an unknown session | -32603 | `Failed to read session <id>; retry, or load it with session/load` (1.5.15 changed `session/load` from -32603 to -32002; resume still returns -32603 on 1.5.25) |

---

## 4. Handshake: `initialize` and `session/new`

### 4.1 `initialize` `[live: init-session-new]`

Request:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{
  "protocolVersion":1,
  "clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false},
  "clientInfo":{"name":"chorus","title":"Chorus","version":"0.1.0"}}}
```

Response, trimmed:

```json
{"jsonrpc":"2.0","id":1,"result":{
  "protocolVersion":1,
  "agentCapabilities":{
    "loadSession":true,"load_session":true,
    "promptCapabilities":{"image":true,"audio":false,"embeddedContext":true},
    "sessionCapabilities":{"resume":{},"close":{},"load":{},"list":{},"additionalDirectories":{},"fork":{}},
    "session_capabilities":{"resume":{},"close":{},"load":{},"list":{},"additionalDirectories":{},"fork":{}},
    "auth":{"logout":{}},
    "_meta":{"antigravity":{"tier":true,"systemPrompt":{"append":true},"autoReview":true}}},
  "agentInfo":{"name":"Antigravity ACP Server","version":"1.5.25"},
  "authMethods":[
    {"id":"oauth-personal","name":"Log in with Google","description":"Log in with your Google account"},
    {"id":"oauth-business","name":"Log in with Gemini Enterprise"},
    {"id":"gemini-api-key","name":"Gemini API key"},
    {"id":"agent-platform","name":"Gemini Enterprise Agent Platform"}]}}
```

Notes:

- Capabilities appear twice, camelCase and snake_case (`loadSession`/`load_session`, `sessionCapabilities`/`session_capabilities`). Read the camelCase form.
- `mcpCapabilities` is absent although agy accepts `mcpServers` in `session/new` (section 10). T3 sets `acceptsUnadvertisedHttpMcp: true` for this reason `[T3 AntigravityAcpSupport.ts:129-130]`.
- `agentInfo` differs between versions. T3's captured fixture has `name: "antigravity-acp"`, `version: "agy_acp_server_1.1.1"`, `protocolVersion: 2` with v1 payload shapes
  `[T3 packages/effect-acp/test/fixtures/antigravity-initialize.json:2,44-48]`, `[T3 packages/effect-acp/src/client.ts:1113-1116]`.
  1.5.25 returns `name: "Antigravity ACP Server"`, `version: "1.5.25"`. Parse versions with `/^(?:v|agy_acp_server_)?(\d+)\.(\d+)\.(\d+)/` `[T3 AntigravityAcpSupport.ts:64-67]`.
- `_meta.antigravity.systemPrompt.append: true` means `session/new` accepts a system-prompt addition (section 10).
- Version gates T3 uses: 1.5.1 or newer offers every model to every ACP client (older versions allowlist editors) `[T3 AntigravityAcpSupport.ts:77-78, 89-93]`;
  1.5.0 or newer steers a running turn with a second prompt `[T3 AntigravityAcpSupport.ts:79-87]`; 1.5.22 or newer has `agy usage` `[T3 antigravityUsageLimits.ts:31-32]`.
  The T3 docs say 1.5.1+ is required and 1.5.22+ recommended `[T3 docs/user/providers-antigravity.md:13]`.

### 4.2 Authentication

I was already signed in, so `authenticate` was never needed: `session/new` succeeded right after `initialize` `[live]`.
T3 calls `authenticate` before `session/new` (`authenticateEagerly: true`, default method `oauth-personal`) `[T3 AntigravityAcpSupport.ts:125-126; AcpSessionRuntime.ts:2530-2541]`.
Not signed in is signalled by JSON-RPC code -32000, or -32603 with a message starting `No browser is available here` `[T3 antigravityAuthSupport.ts:166-176]` (`UNVERIFIED` live).
`agy acp --login` runs the Google sign-in interactively and exits (flag text from `--help`; changelog 1.5.0).

### 4.3 `session/new` `[live: init-session-new]`

Request: `{"method":"session/new","params":{"cwd":"C:\\work\\repo","mcpServers":[]}}`. `cwd` must be absolute. Optional: `additionalDirectories` (capability advertised), `_meta`.

Response, trimmed (the model list has 20 entries):

```json
{"sessionId":"d5e07d6e-76cc-4f22-9126-c4e558ca95ba",
 "models":{"currentModelId":"gemini-4-neon-high","availableModels":[
   {"modelId":"gemini-4-neon-high","name":"Gemini 4 Neon (High)"}, {"modelId":"gemini-4-hydrogen-low","name":"Gemini 4 Hydrogen (Low)"},
   {"modelId":"claude-sonnet-5-5-low","name":"Claude Sonnet 5.5 (Low)"}, "..."]},
 "modes":{"currentModeId":"default","availableModes":[
   {"id":"default","name":"Default","description":"Ask before edits and commands, per your permission settings."},
   {"id":"accept-edits","name":"Accept edits"},{"id":"auto","name":"Auto"},{"id":"plan","name":"Plan"}]},
 "configOptions":[
   {"id":"model","category":"model","type":"select","currentValue":"gemini-4-neon",
    "options":[{"value":"gemini-4-neon","name":"Gemini 4 Neon"},{"value":"gemini-4-carbon"},{"value":"gemini-4-hydrogen"},
               {"value":"gemini-pro-orchestrator-neon"},{"value":"gemini-pro-orchestrator"},{"value":"gemini-pro-orchestrator-argon"},
               {"value":"claude-opus-5-5"},{"value":"claude-sonnet-5-5"}]},
   {"id":"thought_level","category":"thought_level","type":"select","currentValue":"high",
    "options":[{"value":"low"},{"value":"medium"},{"value":"high"},{"value":"xhigh","name":"Extra"}]},
   {"id":"mode","category":"mode","type":"select","currentValue":"default","options":["default","accept-edits","auto","plan"]}],
 "_meta":{"antigravity":{"tier":{"name":"Google AI Pro","id":"g1-pro-tier","upgradeUri":"https://antigravity.google/g1-upgrade"}}}}
```

Right after the response agy sends two notifications: `available_commands_update` and `usage_update` (`{"used":0,"size":1048576}`).

---

## 5. Method catalogue

Client to agent requests, with the result observed on 1.5.25:

| Method | Params | Result / behaviour | Evidence |
| --- | --- | --- | --- |
| `initialize` | see 4.1 | capabilities, `authMethods`, `agentInfo` | `[live: init-session-new]` |
| `authenticate` | `{methodId}` | `UNVERIFIED` live | `[T3 AcpSessionRuntime.ts:2533-2540]` |
| `session/new` | `{cwd, mcpServers, additionalDirectories?, _meta?}` | `{sessionId, models, modes, configOptions, _meta}` | `[live]` |
| `session/prompt` | `{sessionId, prompt:[ContentBlock]}` | `{stopReason, usage}` after the turn; updates stream before it | `[live: plain-prompt-and-config]` |
| `session/set_config_option` | `{sessionId, configId, value}` | `{configOptions:[...full list with new currentValue]}` | `[live: plain-prompt-and-config]` |
| `session/set_mode` | `{sessionId, modeId}` | `{}`; then `current_mode_update` and `config_option_update` notifications | `[live]` |
| `session/set_model` | `{sessionId, modelId}` | `{}`; legacy ids with effort suffix are accepted (`gemini-4-carbon-low` ended as `model=gemini-4-carbon`, `thought_level=low`; the level was already `low` so this does not prove the suffix sets it) | `[live]` |
| `session/list` | `{cwd?, cursor?}` | `{sessions:[{sessionId, cwd, title, updatedAt}]}`, no `nextCursor` seen | `[live: init-session-new, load-replay-list-fork-close]` |
| `session/resume` | `{sessionId, cwd, mcpServers}` | full setup result like `session/new`; no history replay | `[live: resume-and-prompt]` |
| `session/load` | same | full setup result; history replayed as updates | `[live: load-replay-list-fork-close]` |
| `session/fork` | `{sessionId, cwd, mcpServers}` | new `sessionId` with the same setup result | `[live]`, added in 1.5.23 `[changelog 1.5.23]` |
| `session/close` | `{sessionId}` | `{}`; cancels running work for that session | `[live]`, `[changelog 1.5.10]` |
| `session/delete` | | not advertised by agy (`sessionCapabilities` has no `delete`); opencode advertises it | `[live: opencode-handshake]` |

Client to agent notification:

| Method | Params | Notes |
| --- | --- | --- |
| `session/cancel` | `{sessionId}` | the pending `session/prompt` then resolves with `stopReason: "cancelled"` `[live: cancel-midturn]` |

Agent to client notifications, all as `session/update` with `params.update.sessionUpdate` set to:

| Value | Shape (trimmed) | Seen |
| --- | --- | --- |
| `available_commands_update` | `{"availableCommands":[{"name":"plan","description":"..."}]}` | 13 entries with a private profile, 211 with the user's default profile (agy's built-ins first, then the owner's installed skills); sent 7 times during one 10-second prompt `[live: plain-prompt-and-config, permission-roundtrip]` |
| `usage_update` | `{"used":26615,"size":1048576}` | at session start (`used:0`) and after each model reply; `used` is the total tokens of the last reply, `size` the context window |
| `session_info_update` | `{"title":"Testing Bot Command Response"}` | agent-generated session title |
| `agent_message_chunk` | `{"content":{"type":"text","text":"PONG"}}` | the assistant's text; a counting answer streamed as chunks of about 4 lines each; 46 chunks had arrived when I cancelled `[live: cancel-midturn]` |
| `agent_thought_chunk` | | not seen with `thought_level: low` (`thoughtTokens` was 0). `UNVERIFIED` |
| `user_message_chunk` | `{"content":{"type":"text","text":"..."}}` | only during `session/load` replay |
| `tool_call` | see section 6 | |
| `tool_call_update` | see section 6 | |
| `config_option_update` | `{"configOptions":[...full list...]}` | after each `session/set_*`, also before an error response; arrives after the matching response, so treat the config as eventually consistent |
| `current_mode_update` | `{"currentModeId":"plan"}` | after `session/set_mode` |
| `plan` | | agy never sends it; its checklist (`update_steps`) comes only as tool calls `[T3 AntigravityProtocol.ts:650-652]` |

Agent to client requests:

| Method | When | Evidence |
| --- | --- | --- |
| `session/request_permission` | a tool call needs approval under the active `toolPermission` | `[live: permission-roundtrip, permission-reject-strict]` |
| `elicitation/create` (form) | agy's `ask_question` tool: each question is a choice field `qN` plus an "Other" text field `qN_other`, keys in lexical order (`q1`, `q10`, `q2`) | `[T3 AntigravityProtocol.ts:183-251]` `UNVERIFIED` live |
| `session/request_permission` with a `toolCallId` starting `interaction_` | native questions that reuse the permission method; the options are answers, not approvals | `[T3 AntigravityProtocol.ts:85-90]` `UNVERIFIED` live |
| `fs/read_text_file` | only if the client advertises `fs.readTextFile: true` | `[T3 AntigravityAcpSupport.ts:134-142]` |

Advertising `fs.writeTextFile: true` swaps agy's diff edits for whole-file `client_edit_file` calls, so T3 advertises writes as false `[T3 AntigravityAcpSupport.ts:136-140]`. Chorus should do the same and advertise `terminal: false`.

---

## 6. A turn, end to end

### 6.1 Plain question `[live: plain-prompt-and-config]`

```json
→ {"jsonrpc":"2.0","id":13,"method":"session/prompt","params":{"sessionId":"26bd2e79-...","prompt":[{"type":"text","text":"Reply with exactly the single word PONG and nothing else."}]}}
← {"method":"session/update","params":{"sessionId":"26bd2e79-...","update":{"sessionUpdate":"available_commands_update","availableCommands":[...]}}}
← {"method":"session/update","params":{"update":{"sessionUpdate":"usage_update","used":0,"size":1048576}}}
← {"method":"session/update","params":{"update":{"sessionUpdate":"session_info_update","title":"Testing Bot Command Response"}}}
← {"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"PONG"}}}}
← {"method":"session/update","params":{"update":{"sessionUpdate":"usage_update","used":26615,"size":1048576}}}
← {"jsonrpc":"2.0","id":13,"result":{"stopReason":"end_turn","usage":{"inputTokens":26612,"outputTokens":3,"cachedReadTokens":0,"cachedWriteTokens":0,"thoughtTokens":0,"totalTokens":26615}}}
```

- Wall time 9.9 s for one word; the first `agent_message_chunk` came 8.6 s after the prompt (the first `available_commands_update` after 1.3 s).
- Base context is large. With the user's default profile (211 commands, skills and rules loaded) the first reply of a session reported `usage_update.used = 26615` on a Gemini model and `inputTokens` 26,612-31,829 `[live: plain-prompt-and-config; Claude run in this session, no fixture kept]`. With a private profile (13 commands) the first reply of a Claude session reported `used = 14558` `[live: permission-roundtrip]`. A "hello" is not cheap; prefer a private profile for workers. (Different models, so the two figures are not a controlled comparison.)
- `usage_update.size` is the model's context window: 1,048,576 on Gemini, 1,000,000 on Claude Sonnet `[live]`.
- ACP `usage.totalTokens = inputTokens + cachedReadTokens + outputTokens` (private profile: 6,050 + 22,965 + 121 = 29,136 `[live: permission-roundtrip]`). `thoughtTokens` is a part of `outputTokens` `[T3 provider-acp/src/server/adapter.ts:812]`.
- Print mode counts differently: `total_tokens = input_tokens + output_tokens` and `cache_read_tokens` is reported beside it (31,326 + 5 = 31,331 with 9,246 cached) `[live: print-mode-stream-json]`. Do not mix the two when adding up quota.
- `usage_update` marks the end of every model reply, including replies that start without an open prompt `[T3 provider-acp/src/server/adapter.ts:785, AntigravityProtocol.ts:1145-1148]`.

### 6.2 Tool calls `[live: permission-roundtrip, permission-reject-strict]`

File write (no permission asked under `request-review`):

```json
{"sessionUpdate":"tool_call","toolCallId":"toolu_vrtx_01PAmJpsTz4LZe6wjBwDUqem","name":"write_file",
 "args":{"Content":"hi","Path":"C:\\lab\\agy\\hello.txt"},
 "status":"in_progress","kind":"edit","title":"File hello.txt",
 "locations":[{"path":"C:\\lab\\agy\\hello.txt"}],
 "rawInput":{"Content":"hi","Path":"C:\\lab\\agy\\hello.txt"}}
{"sessionUpdate":"tool_call_update","toolCallId":"toolu_vrtx_01PAmJpsTz4LZe6wjBwDUqem","status":"completed","kind":"edit",
 "title":"File /C:/lab/agy/hello.txt","locations":[{"path":"/C:/lab/agy/hello.txt"}],"rawOutput":{},
 "content":[{"type":"diff","path":"/C:/lab/agy/hello.txt","newText":"hi"}]}
```

Shell command:

```json
{"sessionUpdate":"tool_call","toolCallId":"toolu_vrtx_01D7...","name":"run_command",
 "args":{"CommandLine":"node --version","WaitMsBeforeAsync":5000,"toolSummary":"Node version check"},
 "status":"in_progress","kind":"execute","title":"node --version","rawInput":{"CommandLine":"node --version","WaitMsBeforeAsync":5000,"toolSummary":"..."}}
{"sessionUpdate":"tool_call_update","toolCallId":"toolu_vrtx_01D7...","status":"completed","kind":"execute",
 "rawOutput":{"output":"Command exited with code 0.\n\nCommand output:\nv24.17.0\r\n","exit_code":0},
 "content":[{"type":"content","content":{"type":"text","text":"Command exited with code 0.\n\nCommand output:\nv24.17.0\r\n"}}]}
```

Observations:

- Tool calls carry two non-standard fields, `name` and `args`, next to the standard `rawInput`.
- Statuses seen: `in_progress`, `pending` (waiting for permission), `completed`, `failed`.
- Paths change shape between updates of the same call: `C:\...` on the first update, `/C:/...` on the completed update. Normalise both.
- Titles are the file name (`File hello.txt`) or the command line. T3 also handles older title forms `Running <tool>`, `Run <tool>?` and, from 1.5.8, `Run mcp_<server>_<tool>` `[T3 packages/provider-acp/src/server/runtimeModel.ts:1147-1148]`.
- agy reports `run_command` as `completed` even when the shell exits non-zero; T3 derives `failed` from `exit_code` `[T3 AntigravityProtocol.ts:816-823]` (`UNVERIFIED` live: my commands exited 0). Chorus should do the same.
- agy adds `toolSummary` to MCP call arguments `[T3 AntigravityProtocol.ts:522-525]`; and replaces MCP results with summaries `[T3 provider-acp/src/server/adapter.ts:6646]` (both `UNVERIFIED` live).
- `session/load` replays the same tool calls with their final status `[live: load-replay-list-fork-close]`.

### 6.3 Stop reasons

`end_turn`, `cancelled` seen live. `refusal` and the rest are standard ACP values. agy maps only the SDK's `QUOTA_EXHAUSTED` stop reason to `refusal` `[T3 apps/server/src/provider/acp/AntigravityTurnOutcome.ts:226]` (`UNVERIFIED` live).
**Upstream failures can arrive as an assistant message plus `end_turn`**, see section 11.

### 6.4 Turns that outlive the prompt

Since 1.5.15 a turn stays open while non-daemon background tasks or subagents run, then reports the combined usage `[changelog 1.5.15]`.
Since 1.5.10 replies, tool calls and permission requests caused by a finished background task or subagent are sent immediately, even when no `session/prompt` is open `[changelog 1.5.10]`.
T3 therefore keeps listening after the prompt result and treats a request that arrives on a non-active session as one to cancel
(`wakeOnDetachedRequest`, `enablePostSettleContinuation`, `deferFinalizeForBackgroundWork`) `[T3 packages/provider-acp-registry/src/server/adapter.ts:279-281, 316-323; provider-acp/src/server/adapter.ts:9140-9146]`.
`UNVERIFIED` live (my prompts did not start background work). Chorus must not unsubscribe from a session after `stopReason`.
T3 also finalises a command-held turn after 30 minutes of silence and fails a prompt with no update for 15 minutes `[T3 AntigravityAdapterV2.ts:304-309, 359-360]`.

---

## 7. Permission round trip

### 7.1 When agy asks

The decision comes from the agent's `settings.json` (`toolPermission`, `permissions.allow`/`deny` rules) combined with the session mode. Measured on 1.5.25, session mode `default`:

| Profile `toolPermission` | File write in workspace | Shell command | Evidence |
| --- | --- | --- | --- |
| `always-proceed` (the user's global profile) | not asked | not asked | `[live: first permission run, no fixture kept: DECISIONS [], both files created]` |
| `request-review` | not asked, file created | asked | `[live: permission-roundtrip]` |
| `strict` | asked (with diff) | asked | `[live: permission-reject-strict]` |

(`proceed-in-sandbox`: `UNVERIFIED`.) Also `agy acp --dangerously-skip-permissions` auto-approves everything (flag text only, `UNVERIFIED` live), and
`--sandbox` runs commands in a terminal sandbox (`UNVERIFIED`).

Session modes on 1.5.25: `default`, `accept-edits`, `auto`, `plan`. `yolo` and `auto_edit` are rejected with -32602 `Unknown mode: yolo` `[live]`;
T3 maps its runtime modes onto these for that reason `[T3 AntigravityAcpSupport.ts:159-187]`.

### 7.2 The request `[live: permission-reject-strict]`

```json
← {"jsonrpc":"2.0","id":"1","method":"session/request_permission","params":{
     "sessionId":"f8fac740-...",
     "toolCall":{"sessionUpdate":"tool_call","toolCallId":"toolu_vrtx_01UHnv...","name":"write_file",
                 "args":{"Content":"x","Path":"C:\\lab\\agy\\strict.txt"},"status":"pending","kind":"edit","title":"File strict.txt",
                 "locations":[{"path":"C:/lab/agy/strict.txt"}],"rawInput":{...},
                 "content":[{"type":"diff","path":"C:\\lab\\agy\\strict.txt","newText":"x"}]},
     "options":[{"optionId":"allow","name":"Allow","kind":"allow_once"},
                {"optionId":"deny","name":"Deny","kind":"reject_once"}]}}
→ {"jsonrpc":"2.0","id":"1","result":{"outcome":{"outcome":"selected","optionId":"deny"}}}
← tool_call_update status "failed", rawOutput "permission check failed for write_file \"C:/lab/agy/strict.txt\": user denied permission for write_file(...)\nDo not attempt to circumvent this denial by rephrasing the command, ..."
← {"id":N,"result":{"stopReason":"end_turn", ...}}
```

- Choose by `kind` (`allow_once`, `reject_once`), not by `optionId`. Both ids seen are `allow` and `deny`.
- Only `allow_once`/`reject_once` appeared for edits and plain commands. Some prompts also offer `allow_always`, whose `_meta["agy.security.warning"]` holds `{title,message}` `[T3 AntigravityProtocol.ts:93-139]` (`UNVERIFIED` live).
- A command rejected under `strict`: file not created, tool call `failed`, turn ended with `end_turn` and no assistant text `[live: permission-reject-strict]`.
- After a rejection the agent is told not to retry by another route; Chorus should still enforce it by policy (a read-only reviewer uses a `strict` profile and a handler that rejects everything but reads).
- A second approval inside one tool call produces a new `session/request_permission`; 1.5.4 fixed a hang there `[changelog 1.5.4]`. Subagent requests are forwarded to the client since 1.5.16 `[changelog 1.5.16]`.
- Allow once: `{"outcome":{"outcome":"selected","optionId":"allow"}}`; the tool call then goes `in_progress` then `completed` `[live: permission-roundtrip]`.

### 7.3 Policy mapping suggested for Chorus

| Chorus role | Profile | Session mode | Handler |
| --- | --- | --- | --- |
| conductor / planner | `strict` | `plan` | reject everything except reads; or no tools needed |
| worker, supervised | `request-review` or `strict` | `default` | surface the request to the UI, answer with the chosen option |
| worker, unattended | `request-review` + `accept-edits` | `accept-edits` | allow edits in the worktree, reject outside |
| reviewer | `strict` | `default` | reject every write and every command |

`plan` mode's description is "Plan carefully before executing a task." Whether it blocks writes is `UNVERIFIED`; do not rely on it for read-only.

---

## 8. Cancel `[live: cancel-midturn]`

```json
→ {"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"d2f7bfb4-..."}}
← {"jsonrpc":"2.0","id":5,"result":{"stopReason":"cancelled","usage":{"inputTokens":5627,"outputTokens":8,...}}}
```

Measured:

- Mid-stream (46 chunks received): `stopReason: "cancelled"` 111 ms after the notification; no more `agent_message_chunk` after it.
- With a `session/request_permission` pending: send `session/cancel`, then answer the request with `{"outcome":{"outcome":"cancelled"}}` (what the ACP spec requires); the prompt resolved `cancelled` 313 ms after the cancel. The in-flight tool call ended `failed`, not stuck.
- The same session accepted the next prompt and answered `OK`.
- `usage` on a cancelled turn undercounts (`outputTokens: 8` after 46 chunks); treat it as partial.
- Cancelling or closing now also stops subagents and background tasks (dev servers included) `[changelog 1.5.10]`, and in-progress tool calls are closed `[changelog 1.5.15]`.

T3 sets `cancelBehavior: "wait-for-prompt"`: send the notification, then wait for the prompt response, do not kill the process `[T3 AntigravityAcpSupport.ts:128]`.
It also keeps the runtime alive when cancelling a settled turn, because `session/cancel` ends running background commands `[T3 AntigravityAdapterV2.ts:310-312]`.

---

## 9. Resume, load, list, fork, close

### 9.1 Resume `[live: resume-and-prompt]`

New process, `initialize`, then:

```json
→ {"method":"session/resume","params":{"sessionId":"d2f7bfb4-...","cwd":"C:\\lab\\agy","mcpServers":[]}}
← {"result":{"sessionId":"d2f7bfb4-...","models":{...},"modes":{...},"configOptions":[...],"_meta":{...}}}   (2.7 s, no history replay)
```

A follow-up prompt asked for the first user message of the conversation and agy answered correctly ("write the numbers from 1 to 400"), so context is restored.

**Resume does not restore the session's model or effort.** The session had run on `claude-sonnet-5-5` at `low`; the resumed session reported `currentModelId: "gemini-4-neon-high"`, `model=gemini-4-neon`, `thought_level=high`.
Chorus must store model, effort and mode per session and re-apply them with `session/set_config_option` after every resume or load.
T3 reaches the same conclusion: "Never replace a saved selection with the default returned by a cold resume" `[T3 AntigravityAcpSupport.ts:308]`.
1.5.4 fixed the mode being lost on reload `[changelog 1.5.4]`; I did not test the mode.

### 9.2 Load `[live: load-replay-list-fork-close]`

`session/load` replays history as updates before the response: 4 `user_message_chunk`, 3 `agent_message_chunk`, 1 `tool_call` for a 4-turn session (agent text is coalesced per turn).
T3 uses resume, not load, because "Loading history replays tool calls; resume avoids replay" `[T3 AntigravityAdapterV2.ts:295-296]`. Use resume for Chorus, load only to render a transcript.

### 9.3 List

- `session/list {}` with no `cwd` returned 108 sessions from every directory, including sessions started in the interactive CLI; `cwd` values come in two formats (`C:\...` and `/C:/Side%20projects/...`);
  no `nextCursor` key `[live: init-session-new]`. Since 1.5.20 sessions created by other apps (the desktop app) are hidden `[changelog 1.5.20]`.
- `session/list {"cwd":"C:\\lab\\agy"}` filtered correctly and returned the `cwd` as `/C:/lab/agy` `[live]`.
  Always pass `cwd` and compare after normalising (`/C:/a%20b` to `C:\a b`).
- Fixtures redact other projects' titles and paths.

### 9.4 Fork and close `[live]`

`session/fork {sessionId, cwd, mcpServers}` returned a new `sessionId` with the usual setup result and no replay (1.5.23). `session/close {sessionId}` returned `{}`.
Closing while a prompt runs ends that prompt as `cancelled` `[changelog 1.5.1]`.

### 9.5 Errors `[live]`

Unknown id: `session/load` gives -32002 `Session not found: <id>`; `session/resume` gives -32603 `Failed to read session <id>; retry, or load it with session/load`.
Since 1.5.23 `session/prompt`, `session/set_model`, `session/set_mode` and `session/set_config_option` with an unknown `sessionId` return -32002 instead of -32602 `[changelog 1.5.23]` (`UNVERIFIED` live).

---

## 10. Model, effort, mode, system prompt, MCP servers

### 10.1 Choosing a model and effort `[live: plain-prompt-and-config]`

Preferred: `session/set_config_option` with the ids from `configOptions`.

```json
→ {"method":"session/set_config_option","params":{"sessionId":"26bd...","configId":"model","value":"claude-sonnet-5-5"}}
← {"result":{"configOptions":[{"id":"model","currentValue":"claude-sonnet-5-5",...},{"id":"thought_level","currentValue":"high"},{"id":"mode","currentValue":"default"}]}}
→ {"method":"session/set_config_option","params":{"sessionId":"26bd...","configId":"thought_level","value":"low"}}
```

- `model` option values are families (`gemini-4-hydrogen`, `claude-sonnet-5-5`); effort is the separate `thought_level` option (`low`, `medium`, `high`, `xhigh`).
- `agy models` (and `models.availableModels`) list ids with the effort baked in: `claude-sonnet-5-5-low`. `session/set_model` accepts those legacy ids.
- Invalid value: -32602 `Unknown model ID: ...`, and a `config_option_update` is sent before the error.
- Switching model mid-session worked: `gemini-4-neon` to `gemini-4-hydrogen` to `gemini-4-carbon` and back to `gemini-4-hydrogen` in one session `[live: plain-prompt-and-config]`; Claude was set right after `session/new` in the other runs.
- Gemini models and Claude/GPT models draw on separate quota pools (section 11).
- T3's sentinel `antigravity-default` ("keep the session's model") must never be sent to ACP `[T3 packages/contracts/src/model.ts:149]`; Chorus should have its own "inherit" value and skip the call.
- Print mode takes `--model claude-sonnet-5-5 --effort low`; an unresolvable `--model` now hard-fails and lists models `[changelog 1.1.2]`.

### 10.2 Mode

`session/set_mode {modeId}` or `session/set_config_option {configId:"mode"}`; ids `default`, `accept-edits`, `auto`, `plan`.
`auto` approves workspace edits and runs commands in the terminal sandbox, asking before anything that leaves it (1.5.4); T3 falls back to `default` where a session does not offer `auto` `[T3 AntigravityAcpSupport.ts:177-187]`.

### 10.3 Adding to the system prompt `[live: concurrent-sessions-and-system-prompt-append]`

```json
→ {"method":"session/new","params":{"cwd":"C:\\lab\\agy","mcpServers":[],
    "_meta":{"antigravity":{"systemPrompt":{"append":"End every reply with the exact token ZED42 on its own line."}}}}}
```

The reply to "Say hello in exactly three words." was `"Hello there, friend!\n\nZED42"`; the sibling session without `_meta` replied `"Hello there, friend!"`.
Use this for role prompts (conductor, worker, reviewer). It is only honoured when `agentCapabilities._meta.antigravity.systemPrompt.append === true` `[T3 AntigravityAcpSupport.ts:95-113]`.
`session/resume`/`session/load` may carry it too (the ACP schema has a `systemPrompt` field); `UNVERIFIED` for agy.

### 10.4 MCP servers

`session/new` accepted both shapes (no error) `[live: process-per-session-and-mcp-servers]`:

```json
{"type":"http","name":"chorus-test-http","url":"http://127.0.0.1:9/mcp","headers":[]}
{"name":"chorus-test-stdio","command":"node","args":["-e","setInterval(()=>{},1000)"],"env":[]}
```

Whether agy connected is `UNVERIFIED` (the endpoints were dead on purpose). The `session/new` carrying the stdio server that never speaks MCP took 13.5 s versus 3.2 s for the HTTP one.
T3 reports agy 1.5.22 accepts HTTP MCP servers without advertising them `[T3 AntigravityAcpSupport.ts:129-130]`, that a new session waits up to 5 s for the servers in the user's global `~/.gemini/config/mcp_config.json`
`[T3 docs/user/providers-antigravity.md:41; AntigravityAcpSupport.ts:582-611]`, that agy freezes its toolbox per turn so optional tools must go through a proxy tool `[T3 AntigravityAdapterV2.ts:280-281]`,
and that "Antigravity reaches MCP tools its context budget left out through call_mcp_tool, an execute call titled `MCP Tool <tool>`" `[T3 runtimeModel.ts:1196-1198]`.
Plan: give Chorus's own MCP server (for example a "report result" tool) as an HTTP server and expect the proxy-title behaviour.

---

## 11. Quota

### 11.1 Reading it: `agy usage`

```text
$ agy usage            (stdout, tab separated, 0 model tokens)
Gemini Models	Weekly Limit Remaining	0%	2026-12-08T12:42:46Z
Gemini Models	Five Hour Limit Remaining	disabled	
Claude and GPT models	Weekly Limit Remaining	50%	2026-12-10T13:42:53Z
Claude and GPT models	Five Hour Limit Remaining	100%	1970-01-01T00:00:00Z
```

`agy usage --json` (`--output-format json` is the long form) returns, trimmed `[live: usage.json]`:

```json
{"conversation_id":"","status":"SUCCESS","response":"<the text table above>","duration_seconds":0,"num_turns":0,
 "usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0},
 "command":{"name":"usage","data":{"description":"Within each group, models share a weekly limit and a 5-hour limit. ...","groups":[
   {"name":"Gemini Models","description":"Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (Neon), ...","buckets":[
     {"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0,"reset_time":"2026-12-08T12:42:46Z","description":"You have hit your weekly limit, it refreshes in 2 days, 20 hours. ..."},
     {"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","disabled":true,"remaining_fraction":0.9899333119392395}]},
   {"name":"Claude and GPT models","buckets":[
     {"id":"3p-weekly","window":"weekly","remaining_fraction":0.5,"reset_time":"2026-12-10T13:42:53Z"},
     {"id":"3p-5h","window":"5h","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"}]}]}}}
```

Parsing rules (T3 does the same `[T3 apps/server/src/provider/antigravityUsageLimits.ts:38-112]`):

- Use `command.data.groups[].buckets[]`; `used% = (1 - remaining_fraction) * 100`.
- Bucket ids: `gemini-weekly`, `gemini-5h`, `3p-weekly`, `3p-5h`. `3p` is the Claude and GPT pool. Map a model id to its pool by prefix: `gemini-*` to Gemini, `claude-*`/`gpt-*` to `3p` `[T3 packages/shared/src/usageLimits.ts:51-61]`.
- `reset_time` of `1970-01-01T00:00:00Z` means the window has not started; treat as unknown. T3 does the same `[T3 antigravityUsageLimits.ts:90-94]`.
- A bucket with `"disabled": true` is shown as the word `disabled` in the text output but still has a `remaining_fraction` in JSON. Here the 5-hour Gemini bucket was disabled because the weekly one was exhausted (bucket description says so).
- Text output has no machine-stable columns; always use `--json`.
- `agy usage` reads the sign-in from `$HOME/.gemini` and ignores `GEMINI_HOME`; T3 runs it with a private HOME `[T3 antigravityAuthSupport.ts:268-292]`. With the default profile just run it, `stdin` ignored, 30 s timeout `[T3 antigravityUsageLimits.ts:170-215]`.
- API-key and Agent Platform sign-ins have no account quota `[T3 antigravityUsageLimits.ts:141-146]`.
- Cost of reading: zero tokens, about 1-3 s.

Quota consumption seen: about 18 turns with a Claude model (about 15-82k tokens each) moved the Claude/GPT weekly bucket from 50% to 40% and its 5-hour bucket from 100% to 81%.

### 11.2 Quota exhaustion arrives as chat text `[live: quota-exhausted-gemini]`

After the Gemini weekly bucket reached 0%, three consecutive prompts returned, with no JSON-RPC error and no tool call:

```json
{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 68h37m54s.\n"}}
{"stopReason":"end_turn"}
```

- `stopReason` is `end_turn` and the `usage` field is absent. The reset time is only in the text (`Resets in 68h37m54s`).
- Detect with `/Individual quota reached/` plus `/Resets in ((?:\d+(?:\.\d+)?(?:ns|us|µs|ms|h|m|s))+)/`; the 68h37m54s matched `agy usage`'s reset 2026-12-08T12:42:46Z about 68.6 hours from the capture.
- A first Gemini prompt (`PONG`) still succeeded while `agy usage` already showed 0% weekly for Gemini; the next three failed. So `agy usage` is a good gate but not an exact one: check it before dispatch and also scan the reply text.
- T3 documents the general case: "Antigravity reports an upstream API failure as a chat message and `end_turn`", and reads agy's own session database to recover the real error
  (quota exhausted, 429 or `RESOURCE_EXHAUSTED`, invalid thinking signature, `VALIDATION_REQUIRED` 403) `[T3 AntigravityTurnOutcome.ts:226, 308-312; error patterns at 16-66]`.
  Since 1.5.9 a failed turn reports its specific error text instead of "Agent execution terminated due to error." `[changelog 1.5.9]`.
  Chorus should start with text matching and call it `usage_limit` when it matches.

---

## 12. Print mode (`agy -p`) for comparison

### 12.1 One shot `[live: print-mode-stream-json]`

```text
agy -p "Reply with exactly: PONG" --output-format stream-json --model claude-sonnet-5-5 --effort low
```

stdin closed (`< /dev/null`; since 1.1.1 `-p` with a prompt flag does not read stdin `[changelog 1.1.1]`). Exit 0 after 19.2 s wall. stdout is NDJSON, 5 lines:

```json
{"event":"init","conversation_id":"68242f0e-...","init":{"model":"claude-sonnet-5-5","cwd":"C:\\lab\\agy","tools":["ask_custom_permission","ask_permission",...60 names...],"permission_mode":"always-proceed"}}
{"event":"step_update","step_update":{"conversation_id":"68242f0e-...","step_index":0,"state":"DONE","step_type":"user_input"}}
{"event":"step_update","step_update":{"conversation_id":"68242f0e-...","step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"PONG"}}
{"event":"step_update","step_update":{"conversation_id":"68242f0e-...","step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"\n","duration_seconds":3.28,"usage":{"input_tokens":31326,"output_tokens":5,"thinking_tokens":0,"cache_read_tokens":9246,"total_tokens":31331}}}
{"event":"result","result":{"conversation_id":"68242f0e-...","status":"SUCCESS","response":"PONG\n","duration_seconds":5.78,"num_turns":1,"usage":{...}}}
```

Per the changelog the result also carries `finished_reason` (`print_timeout`, `interrupted`, `error`) when a turn ends early, `denied_actions` for tool actions refused by policy, and tool steps carry `tool_info` and `subagent_info`;
exit code 3 plus an `AGY_ERROR: {...}` stderr line mean a model or agent error `[changelog 1.2.6]`; `denied_actions` `[changelog 1.1.27]`; `tool_info`/`subagent_info` `[changelog 1.1.8]`; `finished_reason` is in the embedded changelog (version not recorded). All `UNVERIFIED` live.

### 12.2 Multi-turn over stdin `[live: print-mode-stream-json-input]`

```text
printf '%s\n' '{"event":"user","message":{"content":"Reply with exactly: A1"}}' \
              '{"event":"user","message":{"content":"What was your previous reply? One word."}}' \
 | agy -p= --input-format stream-json --output-format stream-json --model claude-sonnet-5-5 --effort low
```

- Output: `init`, then per turn `step_update` events (step indexes continue 0,1 then 2,3 in one conversation) and one `result` per turn (`num_turns` 1 then 2). 25.4 s wall for two turns. Second turn answered `A1`, so context carried.
- **`-p` swallows the next token as its prompt.** `-p --input-format ...` fails with `Error: -p took "--input-format" as its prompt` (exit 2); `-p` last fails with `flag needs an argument: -p`. Use `-p=` (empty value).
- Input line schema, found by probing: `{"event":"user","message":{"content":"<text>"}}`. Other event names are ignored with `warning: ignoring unsupported stream input message event "<name>"` and exit 0.
  A `user` event whose `message` lacks `content` (for example only `text`) is fatal: `error: stream input "user" message has no content`, a `result` event with `status:"ERROR"` and exit 1. A string `message` fails with a Go decode error.
- No permission round trip: the init event says `permission_mode: "always-proceed"`; tools needing confirmation are soft-denied `[changelog 1.1.3]`.
- `--json-schema <schema|path>` (only with `--output-format json|stream-json`; for `stream-json` it applies to the final `result`) `[agy --help; binary strings]` `UNVERIFIED` live.

---

## 13. What T3 special-cases for agy (and what Chorus does about it)

All paths are relative to the T3 clone root. `agy` is detected by command name `^(?:agy|antigravity)(?:\.(?:exe|cmd|bat))?$` `[T3 packages/provider-acp-registry/src/server/adapter.ts:201-205]`.

| # | T3 workaround | Where | Chorus decision |
| --- | --- | --- | --- |
| 1 | `wakeOnDetachedRequest`, `replyEndsWithUsageUpdate`, `deferMcpTools: "proxy"` flavor flags | `provider-acp-registry/src/server/adapter.ts:279-281`; flag docs `provider-acp/src/server/adapter.ts:497, 785, 828` | keep listening after `stopReason`; treat `usage_update` as end of a reply; expose MCP tools through a proxy tool |
| 2 | Post-settle continuation and deferred finalize for background work (agy wakes itself when a background command or timer finishes, no prompt open) | `registry adapter.ts:316-323`; `AntigravityAdapterV2.ts:297-302` | needed once workers run dev servers or subagents; first version can end the turn at `stopReason` and log late updates |
| 3 | Eager `authenticate` with configured method; default `oauth-personal` | `AntigravityAcpSupport.ts:125-126`, `AcpSessionRuntime.ts:2530-2541` | not needed when already signed in; implement for first-run |
| 4 | `resumeMethod: "resume"`, never `load` (load replays tool calls) | `AntigravityAcpSupport.ts:127`, `AntigravityAdapterV2.ts:295-296` | same |
| 5 | `cancelBehavior: "wait-for-prompt"`; keep runtime on settled interrupt (cancel kills background commands) | `AntigravityAcpSupport.ts:128`, `AntigravityAdapterV2.ts:310-312` | same |
| 6 | `acceptsUnadvertisedHttpMcp` | `AntigravityAcpSupport.ts:129-130` | pass `mcpServers` regardless of capabilities |
| 7 | fs read optional, fs write false, terminal false | `AntigravityAcpSupport.ts:134-142` | advertise all false |
| 8 | Strip/normalise protocol noise: stdout transform that eats `Open the following link to authenticate the ACP server:` lines; stderr handler for auth URLs | `antigravityAuthSupport.ts:673-774` | tolerate non-JSON stdout lines |
| 9 | Profile isolation (`GEMINI_HOME`, `AGY_ACP_FORCE_FILE_STORAGE=1`, `SSH_CONNECTION` trick, `--gemini-dir`, `--app-data-dir antigravity-acp`, removed Google/Gemini env keys) | `antigravityAuthSupport.ts:62-76, 201-239, 583-591` | only for the private-profile permission setup (2.3); do not copy the credential tricks |
| 10 | `AGY_CLI_DISABLE_AUTO_UPDATE=true`, `PYTHONUNBUFFERED=1`, `ELECTRON_RUN_AS_NODE=1`, `BROWSER=<helper>` | `antigravityAuthSupport.ts:231-237` | set the first only |
| 11 | Permission mode mapping, because agy rejects `yolo`/`auto_edit` and `auto` may be missing | `AntigravityAcpSupport.ts:159-187` | map by reading `modes.availableModes` |
| 12 | Permission disposition tweaks for T3's own MCP tools (title regexes `Run mcp_t3-code_<tool>?`, `MCP Tool <tool>`, `rawInput.ServerName/ToolName`) | `AntigravityAcpSupport.ts:189-244` | same idea for Chorus's own MCP server |
| 13 | Model selection: pass legacy ids through, never replace a saved selection with a cold-resume default, fail clearly on unavailable model | `AntigravityAcpSupport.ts:262-351` | re-apply stored model/effort after resume |
| 14 | `thought_level` config option holds the effort (1.4+); 1.3 encoded it in the model id | `AntigravityAcpSupport.ts:270-290` | use `category === "thought_level"` |
| 15 | Version gating: 1.5.1+ model access, 1.5.0+ steering | `AntigravityAcpSupport.ts:77-93` | require 1.5.22+ (usage) |
| 16 | System prompt append via `_meta.antigravity.systemPrompt.append` when advertised | `AntigravityAcpSupport.ts:95-113` | use for role prompts |
| 17 | Wait up to 5 s for MCP servers from `mcp_config.json` to appear before the first prompt | `AntigravityAcpSupport.ts:582-611` | not needed unless Chorus relies on user MCP servers |
| 18 | Prompt steering: a prompt sent mid-turn is a steer; boundary logic around `usage_update` | `AntigravityAcpSupport.ts:79-87`, `AntigravityProtocol.ts:1145-1197`, `AntigravityAdapterV2.ts:313-315` | do not send a second prompt mid-turn in v1 |
| 19 | Tool call normalisation: `execute` completed with non-zero exit becomes failed; `toolSummary` stripped; title regexes; long text bounded to 8,000 chars; `update_steps` calls become plan updates | `AntigravityProtocol.ts:39-41, 522-525, 650-652, 816-823`; `runtimeModel.ts:1147-1148` | derive failed from `exit_code`; drop `toolSummary` |
| 20 | Read-repair: the agent never completes a subagent's `client_view_file` call | `AntigravityProtocol.ts:422-444` | only relevant if fs reads are advertised; they are not |
| 21 | Edit location/patch handling for omitted diffs | `AntigravityProtocol.ts:705-800`, `AntigravityEditLocation.ts` | take file changes from `git diff` in the worktree, not from agy's diff payloads |
| 22 | Question forms (`ask_question`) and `interaction_` permission requests | `AntigravityProtocol.ts:85-90, 183-272` | route to the UI; headless workers should answer "skipped" |
| 23 | Upstream errors hidden behind `end_turn`; read the native session DB for the real error; `refusal` means quota | `AntigravityTurnOutcome.ts:226, 308-395` | text match plus `agy usage`; do not read agy's SQLite files |
| 24 | Hung prompts: fail after 15 min with no update while nothing is open; hold a command-only turn open 30 min at most | `AntigravityAdapterV2.ts:304-309, 359-360` | adopt both as defaults |
| 25 | Token accounting: agy 1.5 `inputTokens` excludes `cachedReadTokens`, `outputTokens` includes `thoughtTokens`; per-turn usage is reliable | `provider-acp/src/server/adapter.ts:812; AntigravityAdapterV2.ts:361-362` | verified by arithmetic live (6.1) |
| 26 | Subagent/swarm discovery by reading `antigravity-acp/brain/<conversation>/.system_generated` | `AntigravityAdapterV2.ts:363-402`, `AntigravityChildWork.ts` | out of scope |
| 27 | Usage probe `agy usage --json` with private HOME, token copy, 256 KiB stdout cap | `antigravityUsageLimits.ts:114-228` | run it with the default profile |
| 28 | Sign-in required detection (-32000, or -32603 starting `No browser is available here`) | `antigravityAuthSupport.ts:166-176` | same |
| 29 | Empty `.gemini/skills` and `.agents/skills` created in workspaces on start | `docs/user/providers-antigravity.md:35` | not observed in the lab cwd on 1.5.25 |
| 30 | HTML tool arguments truncated by agy to an 8,000 char tail; terminal tool prefixes `acp-mcp-call` output with timestamps | `provider-core/src/server/McpProviderSessions.ts:24`, `shared/src/toolOutput.ts:33` | only for MCP HTML payloads; ignore |

---

## 14. Quirks measured here (not in T3 or only partly)

1. Startup latency varies a lot: `initialize` took 33.2 s and 15.0 s on the first two runs and 0.3-6.0 s afterwards; `session/new` 2.1-6.0 s; a stdio MCP server that never answers pushed `session/new` to 13.5 s `[live: all fixtures]`.
2. The first `agy --version` call hung more than four minutes; later calls took about 1 s. Cause unknown. Wrap every agy call in a timeout.
3. `agy usage` reports Gemini weekly 0% while the first Gemini prompt after it still succeeded; later prompts returned the in-band quota text (11.2).
4. `available_commands_update` is repeated (7 times in one 10-second turn) and, with the user's default profile, large (211 entries) because agy loads the owner's installed skills as slash commands. A private profile gives 13. Ignore or dedupe it, and never log it in shared fixtures.
5. Base context per fresh session is about 26.6k tokens with the user's profile versus about 14.5k with a private profile (11.1 caveat: different models). Reuse sessions where context allows, and run workers on a private profile so they do not inherit the owner's skills and rules.
5a. Print mode and ACP count tokens differently (6.1).
6. The `models` block and the `configOptions` block disagree on ids (`gemini-4-neon-high` versus `gemini-4-neon` + `high`). Use `configOptions`.
7. `config_option_update` notifications trail the response and are also sent before an error response.
8. `session/list` is not scoped by default and mixes path formats. Always pass `cwd`.
9. Tool call paths are `C:\...` in one update and `/C:/...` in the next.
10. `tool_call` objects carry extra `name` and `args` fields.
11. Agent-originated request ids are strings.
12. Duplicate snake_case keys inside `agentCapabilities`.
13. Under `request-review`, workspace file writes are not gated; only `strict` gates them. Choose the profile accordingly.
14. Print mode `-p` greedily consumes the next argument (12.2).
15. `agy models` prints its progress line on stderr and the list on stdout (tab separated: id, display name). `--output-format json` is not accepted by 1.5.25 (usage text printed).
16. `agy` writes into `<gemini-dir>/<app-data-dir>/` (conversations, brain, logs, sqlite). A private profile directory grows with every run; clean it up.

---

## 15. What a generic ACP adapter needs so opencode works too

`opencode acp` (v2.4.5, resolve `opencode.exe` inside the npm package; the `opencode.cmd` shim cannot be spawned without a shell on Node 24) completed the same handshake with the same probe client `[live: opencode-handshake]`:

```json
initialize → {"protocolVersion":1,
 "agentCapabilities":{"loadSession":true,"mcpCapabilities":{"http":true,"sse":false},"promptCapabilities":{"embeddedContext":true,"image":true},
   "sessionCapabilities":{"additionalDirectories":{},"close":{},"delete":{},"fork":{},"list":{},"resume":{}},
   "_meta":{"opencode/child-session-updates":true}},
 "authMethods":[{"id":"opencode-login","name":"Login with opencode","description":"Run `opencode auth login` in the terminal"}],
 "_meta":{"steering":{"supported":true}},"agentInfo":{"name":"OpenCode","version":"2.4.5"}}
session/new → {"sessionId":"ses_db8fc5dc...","configOptions":[
   {"id":"model","category":"model","type":"select","currentValue":"<provider>/deepseek/deepseek-v4.1-flash","options":[ ...452 entries "provider/model"... ]},
   {"id":"effort","category":"thought_level","type":"select","currentValue":"default","options":[low, medium, high, default]},
   {"id":"mode","category":"mode","type":"select","currentValue":"build","options":[{"value":"build"},{"value":"plan","description":"Read-only agent..."}]}]}
```

Differences from agy that the adapter must absorb:

| Topic | agy 1.5.25 | opencode 2.4.5 |
| --- | --- | --- |
| model list | `models.availableModels` and `configOptions[model]` | `configOptions[model]` only, 452 options of the form `provider/model` |
| effort | option id `thought_level`, values low, medium, high, xhigh | option id `effort` (category `thought_level`), values low, medium, high, default |
| mode | option `mode`: default, accept-edits, auto, plan; also `modes` block | option `mode`: build, plan; no `modes` block |
| session ids | UUID | `ses_...` |
| capabilities | `mcpCapabilities` missing; `delete` missing; `fork` present | `mcpCapabilities.http` true; `delete`, `fork` present |
| auth | `authMethods` oauth/api key; sign-in via `agy acp --login` | `opencode-login`; `opencode acp --login` (from `opencode acp --help`) |
| start | `agy acp` | `opencode acp` (flags: `--login`, global `--log-level`, `--print-logs`) |
| extras | `_meta.antigravity.*` | `_meta.steering`, `_meta.opencode/child-session-updates` |

Requirements for the generic adapter:

1. **Transport**: NDJSON JSON-RPC over stdio from a real executable path (no `.cmd` shims, no shell). Tolerate non-JSON stdout lines. Capture stderr. Kill the tree on timeout.
2. **Id handling**: numeric client ids; echo the agent's ids with the original type (agy sends strings).
3. **Capability-driven**: read `agentCapabilities` (camelCase) and `sessionCapabilities`; use `resume` when present, `load` otherwise, never assume `list` or `fork`. Do not require `mcpCapabilities`.
4. **Config normalisation**: build one internal `{ models[], efforts[], modes[] }` from `configOptions` by `category` (`model`, `thought_level`, `mode`); fall back to `models`/`modes` blocks and `session/set_model`/`session/set_mode` only when a category is missing. Set values with `session/set_config_option {sessionId, configId, value}`.
5. **Re-apply after resume**: store model/effort/mode per Chorus run; set them after every `session/new`, `resume`, `load` and `fork`.
6. **Update union**: handle `agent_message_chunk`, `agent_thought_chunk`, `user_message_chunk`, `tool_call`, `tool_call_update`, `plan`, `available_commands_update`, `current_mode_update`, `config_option_update`, `session_info_update`, `usage_update`; ignore unknown kinds and unknown fields.
7. **Permissions**: select by option `kind`; fall back to cancel when nothing matches; on `session/cancel` answer pending requests with the `cancelled` outcome.
8. **Turn end**: resolve on the `session/prompt` response; keep the session subscription open afterwards for late updates and late requests. Map `stopReason` (`end_turn`, `cancelled`, `refusal`, `max_tokens`, `max_turn_requests`) to Chorus states.
9. **Flavor hooks** (small interface per agent, like T3's flavor object): `spawn(env, profile)`, `classifyReply(text, stopReason)` for in-band failures, `quota(): Promise<Pool[]>` (`agy usage --json`; opencode `UNVERIFIED`), `normalizeToolCall`, `permissionProfile(role)`, `usageSemantics`, `reapplyOnResume`.
10. **Usage accounting**: use `PromptResponse.usage` when present; agy's `totalTokens` includes cached reads.
11. **Elicitation**: implement `elicitation/create` form responses or answer `cancel`; opencode asks questions as a `qN` choice field plus a `qN_custom` companion `[T3 packages/provider-acp-registry/src/server/opencodeAcp.ts:54-56]`; agy uses `qN`/`qN_other` `[T3 AntigravityProtocol.ts:183-251]`.
12. **Windows**: resolve executables to `.exe`; quote nothing (arguments are an array); pass `windowsHide: true`.

The same probe client ran both agents unchanged apart from the command, so the adapter is mostly a matter of the flavor hooks above.

---

## 16. Open items (not verified)

- `authenticate` and `agy acp --login` flows; behaviour when signed out.
- `allow_always` options and their `agy.security.warning` meta; `proceed-in-sandbox`; `--sandbox`; `--dangerously-skip-permissions` effect.
- Background-task wake-ups, subagents, `schedule`, `/goal`, `/compact` and other slash commands through `session/prompt`.
- Steering by sending a second `session/prompt` during a turn.
- `elicitation/create` and `interaction_` question requests.
- `fs/read_text_file` and `fs/write_text_file` behaviour when advertised.
- Non-zero exit code reporting from `run_command` (T3 says `completed`).
- Whether the MCP servers given in `session/new` actually connect: answered in 16.1.
- `plan` mode as a read-only guarantee.
- The cause of the one-off `agy --version` hang.
- opencode: permission option ids, quota, cancel and resume behaviour (only the handshake was captured).
- Official SDK beyond the handshake.

### 16.1 MCP servers passed in `session/new` (verified live 2026-12-06, agy 1.5.25)

Probe: the Chorus ACP adapter (agy flavour, private profile, `ask` mode, gemini-4-hydrogen)
opened a session with two MCP servers, then ran one turn ("Reply with exactly: pong"), which
completed. `[live: orchestrator probe]`

- **stdio** (`{name, command: node, args: [server.cjs], env: {}}`, the server writes a marker
  file the moment it starts): never started, neither after `session/new` (30 s wait) nor
  after the completed turn. agy ignores stdio MCP servers given over ACP.
- **http** (`{type: "http", name, url: "http://127.0.0.1:<port>/mcp"}`, a minimal JSON MCP
  server): connected during the session. Requests in order: `POST /mcp server/discover`,
  `POST /mcp initialize` (clientInfo `antigravity-client v1.0.0`),
  `POST /mcp notifications/initialized`, `GET /.well-known/oauth-protected-resource/mcp`,
  `GET /.well-known/oauth-protected-resource` (both answered 404, which agy accepted),
  `POST /mcp tools/list`, `POST /mcp notifications/roots/list_changed`.

Consequence for Chorus: injected MCP servers must be HTTP for agy; the Chorus team bridge is
an HTTP MCP endpoint (ADR 009). The agy flavour skips stdio servers with a warning.

---

## 17. Fixture index

Directory: `C:\Side projects\t3\docs\research\fixtures\agy\`. ACP fixtures are NDJSON envelopes
`{"t":<ms since spawn>,"dir":"c2a"|"a2c"|"stderr"|"note","msg":<JSON-RPC message>}`. Print-mode fixtures are the raw stdout lines of agy.
Sanitised: the machine owner's skill list is cut to 12 entries, other sessions' titles and foreign paths are redacted, the lab path is replaced by `C:\lab\agy`;
affected records carry a `fixtureNote`.

| File | Scenario | Notable content |
| --- | --- | --- |
| `init-session-new-cold.ndjson`, `init-session-new.ndjson` | initialize, session/new, session/list | cold (33 s) and warm (15 s) startup timing; model/mode/config catalogue |
| `plain-prompt-and-config.ndjson` | config/model/mode selection, errors, plain prompt | `set_config_option`, `set_mode`, `set_model`, -32602 errors, `PONG` turn with usage |
| `quota-exhausted-gemini.ndjson` | three prompts after the Gemini weekly quota ran out | in-band `Individual quota reached` text with `end_turn` |
| `permission-roundtrip.ndjson` | `request-review` profile, Claude Sonnet low | file writes not gated; shell command gated; allow once |
| `permission-reject-strict.ndjson` | `strict` profile | edit and command gated; reject; failed tool calls |
| `cancel-midturn.ndjson` | cancel mid-stream, cancel with permission pending, reuse | 111 ms and 313 ms cancel latency |
| `resume-and-prompt.ndjson` | `session/resume` then a prompt | context kept, model/effort reset |
| `load-replay-list-fork-close.ndjson` | `session/load`, list with cwd, fork, close, unknown ids | history replay, error codes |
| `concurrent-sessions-and-system-prompt-append.ndjson` | two concurrent sessions, system prompt append | `ZED42` marker |
| `process-per-session-and-mcp-servers.ndjson` | `--process-per-session`, mcpServers shapes | worker processes, MCP acceptance |
| `opencode-handshake.ndjson` | `opencode acp` initialize + session/new | generic adapter evidence |
| `print-mode-stream-json.ndjson` | `agy -p ... --output-format stream-json` | init, step_update, result events |
| `print-mode-stream-json-input.ndjson` | two turns via `-p= --input-format stream-json` | input schema, multi-turn |
| `usage.json`, `usage.txt` | `agy usage --json` / text | bucket structure |
| `models.txt`, `models.stderr.txt` | `agy models` | tab separated list; progress line on stderr |

The scripts that produced them (`acpclient.mjs`, `s-*.mjs`, `sanitize.mjs`) are in
`C:\Users\user\AppData\Local\Temp\claude\s\637433699314\scratchpad\lab\agy\` and are throwaway probes, not product code.
