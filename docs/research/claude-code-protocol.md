# Driving Claude Code from Chorus: protocol notes

Status: research result, 2026-12-05/06. Written for the Chorus adapter author.
Scope: how Chorus (Node 24 server, Windows 11 first) should drive the official `claude` CLI.

Versions this document was verified against:

| Item | Value |
| --- | --- |
| Claude Code CLI | 2.1.337 (`claude --version` prints `2.1.337 (Claude Code)`), npm package `@anthropic-ai/claude-code` 2.1.337 |
| Native binary | `C:\Users\user\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`, 381,035,680 bytes |
| Node | v24.17.0 |
| OS | Windows 11 Pro 10.0.26300, Git Bash and PowerShell 5.1 present |
| Agent SDK (read only, never installed) | `@anthropic-ai/claude-agent-sdk` 0.3.337 (tarball unpacked, `sdk.d.ts` and `sdk.mjs` read) |
| T3 Code (read only) | clone at `...\scratchpad\t3code-src`; pins `"@anthropic-ai/claude-agent-sdk": "^0.3.321"` (`apps/server/package.json:37`) |
| Account used | claude.ai subscription login, plan `pro`, `apiProvider: firstParty` |

## 0. How to read the evidence labels

- **LIVE `<fixture>`**: captured on this machine; raw bytes are in `docs/research/fixtures/claude/<fixture>.ndjson`.
- **T3 `<file>:<line>`**: read in the T3 clone (`apps/server/src/...`), not run.
- **SDK-types**: declared in `sdk.d.ts` / `sdk.mjs` of agent-sdk 0.3.337. Shape is authoritative for the SDK, but I did not exercise it.
- **UNVERIFIED**: nothing above applies. Treat as a hypothesis.

Live usage disclosure: 7 runs reached a model (all `--model haiku`, resolved to `claude-haiku-5-5`) plus one that the API rejected with 404. The sum of the final cumulative `total_cost_usd` over all captures is about US$0.017 (list-price estimate; the real bill is the subscription). That is one more run than the ~6 I was asked to stay under. Every other check was free (control-protocol requests, launch-time errors, `--version`).

## 1. Short answers to the questions asked

| Question | Answer |
| --- | --- |
| Does T3 use the SDK or spawn the CLI itself? | It uses `@anthropic-ai/claude-agent-sdk`'s `query()` (T3 `provider/ClaudeProvider.ts:25-34`, `orchestration-v2/Adapters/ClaudeAdapterV2.ts:1993`). The SDK in turn spawns the native `claude` binary and talks to it over stdio. T3 overrides the SDK's process spawning (`spawnClaudeCodeProcess`, ClaudeAdapterV2.ts:1930-1988) and resolves the npm shim to the native exe itself (`provider/Drivers/ClaudeExecutable.ts:66-102`). |
| Which flags does it end up with? | The SDK builds argv in `sdk.mjs` (0.3.337): `--output-format stream-json --verbose --input-format stream-json`, plus `--model`, `--effort`, `--permission-mode`, `--allow-dangerously-skip-permissions`, `--permission-prompt-tool=stdio` (when `canUseTool` is set), `--resume <id>` or `--session-id <id>`, `--resume-session-at`, `--fork-session`, `--include-partial-messages`, `--include-hook-events`, `--setting-sources`, `--strict-mcp-config`, `--mcp-config`, `--add-dir`, `--allowedTools`, `--disallowedTools`, `--tools`, `--thinking*`, `--max-turns`, `--max-budget-usd`, `--fallback-model`, `--no-session-persistence`, and (hidden) `--await-initialize`, `--initialize-fields`. It does NOT pass `-p`. See section 4. |
| Tool approvals | `canUseTool` callback. The SDK turns it into `--permission-prompt-tool=stdio`; the CLI then writes a `control_request` with `subtype:"can_use_tool"` to stdout and waits for a `control_response` on stdin. T3 handler: ClaudeAdapterV2.ts:13833-14100. Wire format verified LIVE `permission-approval`. |
| Interrupts | `query.interrupt()` sends control request `{"subtype":"interrupt"}` (ClaudeAdapterV2.ts:2338-2351; SDK `sdk.mjs` maps it 1:1). The CLI answers, kills the running tool, and ends the turn with a `result` whose `terminal_reason` is `aborted_tools` or `aborted_streaming`. LIVE `interrupt-mid-tool`, `interrupt-mid-stream`. |
| Resume | T3 passes `{resume: id}` for an existing conversation and `{sessionId: id}` for a new one (ClaudeAdapterV2.ts:2751-2753), i.e. `--resume <id>` / `--session-id <id>`. `resumeSessionAt` (a message uuid) is used for rollback (ClaudeAdapterV2.ts:14539, 16545). LIVE `resume-session-no-prompt-tool`, `fork-session-effort-no-replay`. |
| Model and effort | `--model <alias or full id>` and `--effort low/medium/high/xhigh/max` at spawn. Live change: control `set_model` then `apply_flag_settings` with `{effortLevel, fastMode, ultracode}` (ClaudeAdapterV2.ts:14456-14478, 2529-2537). Thinking on/off cannot change live: T3 respawns (ClaudeAdapterV2.ts:2517-2527). |
| Permission modes | T3 maps its runtime modes to SDK modes `default / acceptEdits / plan / dontAsk / auto / bypassPermissions` (ClaudeAdapterV2.ts:3986-4101). The CLI accepts all six at launch; LIVE `permission-modes-launch`. Note `--help` lists `manual` where the SDK says `default`; both work and map to `default`. |
| Usage-limit reading | Two sources. (1) Control request `get_usage` returns plan windows with utilization 0-100 and reset times, with no model call (LIVE `control-probe`; T3 `provider/claudeUsageLimits.ts:186-233`). (2) Stream message `rate_limit_event` with utilization 0-1 (LIVE `plain-question`; T3 `claudeUsageLimits.ts:166-184`, `ClaudeAdapterV2.ts:11948-11998`). |
| Subagent events | The model calls the `Agent` tool. The CLI emits `system/task_started`, `task_progress`, `task_updated`, `task_notification`, `background_tasks_changed`; with `--forward-subagent-text` the subagent's own assistant/user messages appear with `parent_tool_use_id` set. LIVE `subagent-agent-tool`; T3 fixture `testkit/fixtures/subagent/claude_transcript.ndjson`. |

## 2. Recommendation: raw CLI transport, not the SDK

**Recommended: spawn the user's installed `claude.exe` yourself and speak stream-json plus the control protocol over stdio, with a thin in-house client. Keep the adapter's message normalizer independent of the transport so an SDK transport could be swapped in later.**

Reasons, in order of weight:

1. **It was proven here.** A zero-dependency Node driver (about 150 lines, section 14) ran: plain turn, two-turn approval round trip (allow then deny), interrupt mid-tool and mid-stream with session reuse, resume, fork, subagent, error cases, and 21 control-request probes. All against the user's installed binary.
2. **The SDK is heavy and carries its own binary.** `@anthropic-ai/claude-agent-sdk` 0.3.337 declares optional dependencies on per-platform packages that contain a full `claude` binary (its `manifest.json` lists 381 MB for `win32-x64` and 399-428 MB for the other platforms), and peer dependencies on `@anthropic-ai/sdk` (the Messages API client), `@modelcontextprotocol/sdk` and `zod@^4`. You can avoid the binary by always passing `pathToClaudeCodeExecutable`, but you still install it unless you disable optional deps. Chorus's rule "never call model APIs directly" is easier to audit when the API client is not in the dependency tree.
3. **T3 already bypasses most of what the SDK does for you on Windows.** It supplies its own `spawnClaudeCodeProcess`, its own shim resolution, its own env scrubbing, and its own process-tree tracking. What remains is typed messages plus control-request plumbing, which this document specifies.
4. **Licence.** The SDK ships with `LICENSE.md`: "(c) Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements ...". Do not vendor `sdk.d.ts`; hand-write the roughly 20 wire types Chorus needs.
5. **Same bytes either way.** The CLI's stdout frames are exactly the SDK's `SDKMessage` union (compare T3's recorded SDK transcripts with LIVE captures: same fields). Fixtures captured here therefore test either transport.

Costs of the raw route, and mitigations:

- The control protocol is not described in `claude --help`; `--permission-prompt-tool` is a hidden flag. Its spec is the SDK's published type declarations, which are the contract Anthropic keeps stable for its own SDK. Mitigations: (a) at startup send `initialize` and read `claude_code_version` and `capabilities` (LIVE `control-probe`), refuse or warn outside a tested version range; (b) contract-test the normalizer against these fixtures; (c) treat every unknown message `type`/`subtype` as ignorable, never fatal.
- You write request-id correlation and `control_cancel_request` handling yourself (about 40 lines).

### Compliance constraints (read before building)

Source: <https://code.claude.com/docs/en/legal-and-compliance>, fetched 2026-12-06. Short verbatim quotes:

- "The Claude Code binary must not be modified. Claude Code must be installed and run as published by Anthropic, and customers may not remove, disable, or restrict any authentication method built into it".
- "Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf. Each end user must authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference provider credential".
- "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens".
- That page also says this "does not prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription".
- "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK."

What this means for the design (an engineering reading, not legal advice; the owner should read the page):

- Chorus must never read `~\.claude\.credentials*`, `~\.claude.json` tokens, keychain entries, or env tokens. This research never did. Use `claude auth status` (JSON, no secrets) or the `account` object from `initialize` to learn "logged in, plan, provider".
- Login happens only through the user running `claude auth login` themselves in the unmodified binary. Chorus can show the instruction, not perform OAuth.
- One local user, one machine, the user's own login. No sharing of one login across users.
- Running several workers in parallel multiplies usage against a plan whose limits "assume ordinary, individual usage". This is a product risk to flag to the owner. It is also why the usage meter (section 11) matters.

## 3. Spawning on Windows: what works

LIVE `spawn-recipes-windows` (Node v24.17.0, `claude --version`, 20 s cap per attempt):

| Attempt | Result | Verdict |
| --- | --- | --- |
| `spawn("claude", [...])` | `ENOENT` (CreateProcess only appends `.exe`) | fails |
| `spawn("...\\npm\\claude.cmd", [...])`, no shell | throws synchronously `EINVAL` (Node refuses `.cmd`/`.bat` without a shell since the CVE-2024-27980 fix) | fails |
| `spawn("claude.cmd", [...], {shell:true})` | exit 0, but 2.6 s on first call | works, unsafe |
| `spawn("claude", [...], {shell:true})` (PATH lookup) | exit 0 | works, unsafe |
| `powershell.exe -File claude.ps1 --version` with stdin as an open pipe | **hangs forever** (killed after 20 s). `claude.ps1` does `$input \| & claude.exe` when it sees piped input, so it waits for EOF on stdin | fails for a bidirectional driver |
| `spawn(".../bin/claude.exe", [...])`, no shell | exit 0 in 235 ms | **recommended** |
| `spawn("claude.cmd", ["--version", "&", "echo", "INJECTED_BY_CMD"], {shell:true})` | stdout contains `INJECTED_BY_CMD`: `cmd.exe` executed the `&` | shell route is an injection hole for any user-influenced argument |
| same arguments to `claude.exe`, no shell | `&` is inert | safe |

Recipe (what T3 does, `ClaudeExecutable.ts:10-24, 66-102`, and what the live driver does):

1. Find the shim with PATH search: `claude.exe`, else `claude.cmd`, `claude.ps1`, or extensionless `claude` in an npm bin directory.
2. Beside the shim, the package lives at `node_modules\@anthropic-ai\claude-code\`. Use `bin\claude.exe` if present (the 2.1.337 layout, verified: the `.cmd` shim literally runs `"%dp0%\node_modules\@anthropic-ai\claude-code\bin\claude.exe" %*`). Older packages have `cli.js`: run `process.execPath` with `[cli.js, ...args]`. WinGet installs put the exe under `..\Packages\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe\claude.exe` (T3 `ClaudeExecutable.ts:20-24`, UNVERIFIED here). pnpm global installs hide the path behind a content-hashed directory: parse the `.cmd` launcher line (`ClaudeExecutable.ts:30-47`, UNVERIFIED here).
3. `spawn(exe, args, { cwd, env, stdio: ["pipe","pipe","pipe"], windowsHide: true, shell: false })`.
4. Never put the prompt in argv. Send it as a stream-json line on stdin. That avoids quoting and the 32,767-character Windows command-line limit. For large `--append-system-prompt`, `--agents`, `--mcp-config` payloads use files (`--mcp-config` accepts a file path; `--append-system-prompt-file` appears in T3, ClaudeAdapterV2.ts:2727, UNVERIFIED here).
5. Kill: `child.kill()` ends the root process. Child processes (the Bash tool's shell, MCP servers) may outlive it: use `taskkill /PID <pid> /T /F` for a hard stop (UNVERIFIED here; T3 tracks descendants, ClaudeAdapterV2.ts:1949-1955). The graceful route (interrupt, then close stdin) did clean up the tool process in LIVE `interrupt-mid-tool`.

T3 on the SDK's own spawning: "The SDK's own spawn forks the whole server on Linux and hands libuv the workspace as cwd, so a mount that stops answering freezes the server" and "Windows runs CreateProcess on the calling thread, so the probe launches from a launcher thread" (`ClaudeProvider.ts:238-251`). A plain async `child_process.spawn` is the Node-standard answer, but if Chorus ever sees event-loop stalls at spawn on Windows, T3's launcher-thread idea is the documented prior art (`SpawnWorker.spawnPiped`, UNVERIFIED here).

### Environment

- Scrub variables a parent Claude Code session exports, or the child acts as part of that session. T3's list (`provider/Drivers/ClaudeHome.ts:49-64`): `CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_HOST_SESSION_ID`, `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_CODE_EXECPATH`, `CLAUDE_CODE_DESKTOP_APP_VERSION`, `CLAUDE_EFFORT`, `CLAUDE_PID`, `CLAUDE_AGENT_SDK_VERSION`. This research's shell was itself inside Claude Code and also had `CLAUDE_CODE_BRIDGE_SESSION_ID`, `CLAUDE_CODE_CHILD_NOTES_DIR`, `CLAUDE_PLUGIN_DATA`, which the live driver removed too, plus `ELECTRON_RUN_AS_NODE` (T3 `ClaudeHome.ts:80-82`). What happens if they are NOT scrubbed was not tested (UNVERIFIED).
- Set `CLAUDE_CODE_ENTRYPOINT` to a Chorus-specific value. T3 uses `t3-code`, the SDK defaults to `sdk-ts`; the lab driver used `chorus-lab`. It only labels the client.
- `CLAUDE_CONFIG_DIR` relocates all config, credentials and sessions. LIVE `error-not-logged-in`: an empty directory gives "Not logged in". T3 notes that changing `HOME` instead hides macOS Keychain credentials (`ClaudeHome.ts:44`); use `CLAUDE_CONFIG_DIR`.
- Working directory is the `cwd` option of `spawn`; `system/init.cwd` echoes it (LIVE). Sessions are stored per cwd (section 9).

## 4. Command line

Headless-relevant flags from `claude --help` (2.1.337, saved lab copy `help.txt`, 315 lines):

| Flag | Meaning, as verified |
| --- | --- |
| `-p, --print` | Print mode. **Not required** when stdout is piped: LIVE `flag-checks` shows `--input-format stream-json --output-format stream-json --verbose` without `-p` answers `initialize` and exits 0 (the SDK relies on this). `--help` says the trust dialog is skipped "when stdout is not a TTY". Recommendation: pass `-p` anyway; it is the documented form. |
| `--input-format stream-json` | Realtime NDJSON on stdin. Requires `--output-format stream-json` (stderr `Error: --input-format=stream-json requires output-format=stream-json.`, exit 1; LIVE `flag-checks`). |
| `--output-format stream-json` | NDJSON on stdout. With `-p` it **requires `--verbose`** (stderr `Error: When using --print, --output-format=stream-json requires --verbose`, exit 1; LIVE `flag-checks`). |
| `--include-partial-messages` | Adds `stream_event` frames (Anthropic streaming events). Needed for token-level UI. |
| `--include-hook-events` | Adds `hook_started` / `hook_progress` / `hook_response` system frames. T3 transcript `simple/claude_transcript.ndjson` lines 4-5 show SessionStart hooks. No hook frames were seen in LIVE runs because they used `--safe-mode`. |
| `--replay-user-messages` | Re-emits each stdin user message on stdout with `"isReplay":true` and a `uuid`. Side effect (LIVE, section 7): also echoes the host's own `control_response` lines. |
| `--forward-subagent-text` | Subagent text/thinking appear as `assistant`/`user` frames with `parent_tool_use_id`. |
| `--model <alias or id>` | Aliases listed by `initialize.models` / `list_models` (section 10). |
| `--effort <low,medium,high,xhigh,max>` | Per-model support in `list_models`. Unknown value: stderr warning `Warning: Unknown --effort value 'bogus' - ignoring it and using the default effort. Valid values: low, medium, high, xhigh, max.`, exit 0 (LIVE `permission-modes-launch`). |
| `--permission-mode` | `--help` choices: `acceptEdits, auto, bypassPermissions, manual, dontAsk, plan`. `default` is a hidden alias and also works. Table in section 7. |
| `--permission-prompts host or none` | `--help`: `host` (the SDK host or `--permission-prompt-tool`) is the default; `none` denies anything that would prompt. `none` not exercised (UNVERIFIED). |
| `--session-id <uuid>` | Pins the new session's id. LIVE `plain-question`: `system/init.session_id` equals the pinned value. |
| `-r, --resume <id>`, `--fork-session`, `-c, --continue`, `--no-session-persistence` | Section 9. `--continue` not exercised. |
| `--tools <names>` | Restricts built-in tools. `--tools Write,Read` gave `init.tools = ["Read","Write"]`. `--tools Agent` gave `init.tools = ["Task"]` while the model's `tool_use` name is `Agent`. |
| `--allowedTools`, `--disallowedTools` | Pre-approve or deny by rule, e.g. `"Bash(git *)"`. Not exercised. |
| `--settings <file or json>`, `--setting-sources user,project,local`, `--strict-mcp-config`, `--mcp-config` | Configuration control. Not exercised beyond acceptance. |
| `--safe-mode` | "Start with all customizations disabled." All LIVE captures used it. It did NOT hide plugins from `system/init.plugins` or the user's settings from `get_settings` (`sources` showed `userSettings`), so do not rely on it as isolation. |
| `--dangerously-skip-permissions`, `--allow-dangerously-skip-permissions` | Section 7. |
| `--max-budget-usd`, `--fallback-model`, `--json-schema`, `--agents`, `--append-system-prompt`, `--system-prompt`, `--add-dir`, `--name`, `--worktree`, `--bare` | Present in `--help`, not exercised. `--bare` forbids OAuth ("Anthropic auth is strictly ANTHROPIC_API_KEY or apiKeyHelper"), so it cannot be used with a subscription login. |

Flags the SDK passes that `--help` does not show (SDK-types, from the argv builder in `sdk.mjs`; accepted by this CLI only where noted): `--permission-prompt-tool stdio` (LIVE accepted), `--thinking`, `--thinking-display`, `--max-thinking-tokens`, `--max-turns`, `--task-budget`, `--resume-session-at <uuid>`, `--resume-drops-turn`, `--await-initialize`, `--initialize-fields`, `--managed-settings`, `--project-config-root`, `--session-mirror`, `--betas`, `--channels`, `--plugin-dir-no-mcp`. Treat anything not marked LIVE as UNVERIFIED on this CLI.

Invalid arguments fail before any stdout: exit 1, message on stderr (LIVE `permission-modes-launch`):

```json
{"args":"--permission-mode nonsense","exit":{"code":1},"stderr":"error: option '--permission-mode <mode>' argument 'nonsense' is invalid. Allowed choices are acceptEdits, auto, bypassPermissions, manual, dontAsk, plan.","stdoutLines":0}
{"args":"--bogus-flag","exit":{"code":1},"stderr":"error: unknown option '--bogus-flag'","stdoutLines":0}
```

Reference argv used for the conversational captures (the lab's `BASE`):

```
-p --input-format stream-json --output-format stream-json --verbose
--include-partial-messages --include-hook-events --replay-user-messages
--model haiku --safe-mode
[--permission-mode default --permission-prompt-tool stdio --session-id <uuid>]
```

## 5. Framing, input, lifecycle

- Output is NDJSON: one JSON object per line, `\n` terminated. LIVE: 0 CRLF lines in every capture (`crlfLines: 0` in each `.meta.json`). Decode stdout as UTF-8 with a streaming decoder (`setEncoding("utf8")`) and split on `\n` yourself; do not use a splitter that also breaks on U+2028/U+2029, which JSON does not escape.
- **Key order is not stable.** The `result` line starts `{"duration_api_ms":2287,"stop_reason":...` and `"type":"result"` sits in the middle (LIVE `plain-question`). Always `JSON.parse` before dispatching; never sniff a line prefix.
- stderr was empty in every successful run. It carries warnings and startup failures only (section 12). T3 keeps only the tail of stderr, and only before the first message, because later stderr "can hold private text" (ClaudeAdapterV2.ts:1918-1928).
- Input line for a user prompt (LIVE; `session_id` and `uuid` are optional and were omitted):

```json
{"type":"user","message":{"role":"user","content":"Reply with exactly the single word: pong"},"parent_tool_use_id":null}
```

`message.content` is a string or an array of Anthropic content blocks (text, image, document, ...). Optional SDK-types fields: `priority` (`now`, `next`, `later`), `uuid`, `shouldQuery:false`, `origin`. The `priority` semantics and the `interrupt_send_now_v1` capability (advertised in `init.capabilities`) are the likely route to steering a running turn; not exercised (UNVERIFIED).
- Lifecycle observed:
  1. Spawn. Nothing is written to stdout until you send something. (`control-probe`: 21 requests produced 25 stdout lines, i.e. 21 responses plus 4 `system/status` frames; `permission-approval`: the first line is the `initialize` response.)
  2. `initialize` is optional. `plain-question` worked without it. Cold start to the first `initialize` response was 4.5 s in `permission-approval` and 6.4 s in `control-probe` (this machine has about 20 plugins installed, which `--safe-mode` does not unload).
  3. On the first user message the CLI emits `system/init`, `system/status {"status":"requesting"}`, `rate_limit_event`, and the stream.
  4. Each user message ends with one `result`. `result_index` counts them from 0.
  5. Closing stdin (EOF) makes the CLI finish pending work and exit. Observed exit code 0 after a clean final result. In `subagent-agent-tool`, stdin was closed after the first `result` while a background subagent was still running; the CLI ran the follow-up turn to completion, emitted a second `result`, and only then exited with code 0 (6.3 s total).

## 6. Output message catalogue

Everything below was observed LIVE unless marked. `session_id` is on every frame except control frames. Many frames carry `uuid`, and many system frames carry `written_at` (ISO time). Trimmed examples; `...` marks removed content. Full lines are in the fixtures.

### 6.1 `system`

| subtype | Notes |
| --- | --- |
| `init` | **Emitted at the start of every turn, not once per session** (two inits in the two-turn `permission-approval`; same `session_id`). Keys: `cwd, session_id, tools, mcp_servers, model, permissionMode, slash_commands, terminal_slash_commands, apiKeySource, claude_code_version, output_style, agents, skills, plugins, capabilities, analytics_disabled, product_feedback_disabled, served_by_anthropic, uuid, sandbox_enabled, scratchpad_path, original_cwd, additional_directories, messaging_socket_path, fast_mode_state, fast_mode_disabled_reason, per_turn_effort_active, ultrathink_available, view_mode, powershell_path, written_at`. `model` is the resolved id (`claude-haiku-5-5` for alias `haiku`). About 5.4-5.7 KB per line with this machine's plugin and skill lists; parse tolerantly. |
| `status` | `{"status":"requesting"}` before each model request. Also `{"status":null,"permissionMode":"acceptEdits"}` after `set_permission_mode`. |
| `thinking_tokens` | `{"estimated_tokens":50,"estimated_tokens_delta":50}` while the model thinks. Thinking text arrives empty (`"thinking":""`) in these runs; `thinking_display:"updates"`. |
| `permission_denied` | Emitted when a tool is auto-denied because nobody could answer: `{"tool_name":"Write","tool_use_id":"toolu_...","message":"Claude requested permissions to write to ..., but you haven't granted it yet."}` (LIVE `resume-session-no-prompt-tool`). |
| `task_started`, `task_updated`, `task_notification`, `background_tasks_changed` | Section 13. (`task_progress` appears in T3's transcript, not in the LIVE run.) |
| `ui_invalidate` | `{"event":"ui.render"}`. Seen once (`error-not-logged-in`). **Not in the SDK's type list.** Ignore. |
| `api_retry` | T3 fixture `usage_limit`: `{"attempt":3,"max_retries":10,"retry_delay_ms":2101,"error_status":429,"error":"rate_limit"}`. Not seen live. |
| `hook_started`, `hook_progress`, `hook_response` | With `--include-hook-events`; T3 transcript `simple` lines 4-5. Not seen live (`--safe-mode`). |
| SDK-types only | `compact_boundary`, `plugin_install`, `session_state_changed`, `commands_changed`, `notification`, `files_persisted`, `memory_recall`, `elicitation_complete`, `informational`, `local_command_output`, `model_refusal_fallback`, `model_refusal_no_fallback`, `worker_shutting_down`, `mirror_error`, `session_writes_lost`, `control_request_progress`. Also top-level `auth_status`, `tool_progress`, `tool_use_summary`, `prompt_suggestion`, `active_goal`, `conversation_reset`, `keep_alive`. |

```json
{"type":"system","subtype":"init","cwd":"C:\\...\\work","session_id":"f211337e-c8df-45cb-ae1e-7df9d3872fef","tools":["Task","Bash","Edit","Read","Write","..."],"mcp_servers":[],"model":"claude-haiku-5-5","permissionMode":"default","apiKeySource":"none","claude_code_version":"2.1.337","capabilities":["interrupt_receipt_v1","interrupt_cancel_queued_v1","interrupt_send_now_v1","msg_lifecycle_v1","..."],"uuid":"8add8dc6-...","written_at":"2026-12-05T16:05:31.251Z"}
{"type":"system","subtype":"status","status":"requesting","session_id":"f211337e-...","uuid":"c598f4c5-...","written_at":"2026-12-05T16:05:31.288Z"}
```

### 6.2 `stream_event` (needs `--include-partial-messages`)

Wraps Anthropic Messages streaming events in `event`: `message_start`, `content_block_start`, `content_block_delta` (`text_delta`, `thinking_delta`, `signature_delta`, `input_json_delta`), `content_block_stop`, `message_delta` (carries `stop_reason` and running `usage`), `message_stop`. Extra top-level keys: `parent_tool_use_id`, `api_message_id`, `uuid`, `ttft_ms` (on `message_start`), `thinking_display`.

```json
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"pong"}},"session_id":"f211337e-...","parent_tool_use_id":null,"uuid":"07ab93c3-...","api_message_id":"msg_011Chis62qoXtKaQ9ZL6xXYF"}
{"type":"stream_event","event":{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"file_path\": \"C"}},"session_id":"49cde240-...","parent_tool_use_id":null,"uuid":"1a1ef928-...","api_message_id":"msg_011Chis9WK8VGueR4HNqLd9W"}
```

When a turn is aborted mid-stream, `message_stop` carries `abandoned_blocks` (LIVE `interrupt-mid-stream`):

```json
{"type":"stream_event","event":{"type":"message_stop"},"session_id":"0728260d-...","parent_tool_use_id":null,"uuid":"795601d1-...","api_message_id":"msg_011ChisECoZHcm1KDwB1mvWG","abandoned_blocks":{"api_message_id":"msg_011ChisECoZHcm1KDwB1mvWG","from_block_index":0}}
```

### 6.3 `assistant` and `user`

`assistant` is a complete Anthropic message (`message.content` blocks: `text`, `thinking`, `tool_use`). **The same `message.id` is emitted once per content block** (a thinking block, then a text or tool_use block), so group by `message.id` and key blocks by their own `id`/index. T3 documents the same for usage (`provider/Drivers/claudeUsage.ts:18-22`). `stop_reason` inside `assistant.message` is `null` (the real reason is in `message_delta` and `result`).

```json
{"type":"assistant","message":{"model":"claude-haiku-5-5","id":"msg_011ChisE7eW1QZVxewuFN1f8","type":"message","role":"assistant","content":[{"type":"tool_use","id":"toolu_01SMwrhaUEQ3zfYZW1SPDjPB","name":"Bash","input":{"command":"sleep 45","description":"Sleep for 45 seconds"},"caller":{"type":"direct"}}],"stop_reason":null,"usage":{"input_tokens":2,"output_tokens":4,"..."}},"parent_tool_use_id":null,"session_id":"0728260d-...","uuid":"...","timestamp":"...","request_id":"..."}
```

`user` frames come in three kinds:

1. Replay of your own prompt (only with `--replay-user-messages`): `"isReplay":true`, top-level `uuid` and `timestamp`.
2. Tool results the CLI produced: `message.content:[{"type":"tool_result","tool_use_id":"toolu_...","content":"...","is_error":true}]`, plus `tool_use_result` (structured output) and `tool_result_meta`:

```json
{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_01TCrpYEqBR7AuznDTPL4peM","type":"tool_result","content":"File created successfully at: ...\\allowed.txt (file state is current ...)"}]},"parent_tool_use_id":null,"session_id":"49cde240-...","uuid":"5fcc9056-...","tool_use_result":{"type":"create","filePath":"...\\allowed.txt","content":"hello","structuredPatch":[],"originalFile":null,"userModified":false},"tool_result_meta":[{"id":"toolu_01TCrpYEqBR7AuznDTPL4peM","permission_decision":{"decision":"accept","source":"user_temporary"}}]}
```

   `tool_result_meta[].permission_decision` records who decided (`source`: `user_temporary`, `user_reject`, `config`) and `non_execution_kind` (`permission-rule`, `user-rejected`) when the tool did not run.
3. Interrupt marker: `{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]},...}` (or `[Request interrupted by user]` mid-stream). T3 filters these exact strings (ClaudeAdapterV2.ts:1533-1539).

### 6.4 `result`: the end of a turn

Keys (LIVE `plain-question`, order as emitted): `duration_api_ms, stop_reason, session_id, total_cost_usd, usage, modelUsage, permission_denials, terminal_reason, fast_mode_state, fast_mode_disabled_reason, subagent_stats, safety_stops, is_error, num_turns, subtype, api_error_status, result, ttft_ms, type, duration_ms, uuid, begun_message_ids, ttft_stream_ms, time_to_request_ms, first_content_frame_ms, queued_turn_count, result_index, model_usage_since_last_result, credential_expires_at, written_at`.

```json
{"duration_api_ms":2287,"stop_reason":"end_turn","session_id":"f211337e-...","total_cost_usd":0.0077917,"usage":{"input_tokens":2,"cache_creation_input_tokens":38329,"cache_read_input_tokens":0,"output_tokens":4,"output_tokens_details":{"thinking_tokens":0},"...":"..."},"modelUsage":{"claude-haiku-5-5":{"inputTokens":1179,"outputTokens":16,"cacheReadInputTokens":0,"cacheCreationInputTokens":38329,"costUSD":0.0077917,"contextWindow":1000000,"maxOutputTokens":128000,"canonicalModel":"claude-haiku-5-5","provider":"firstParty","costBasis":"list"}},"permission_denials":[],"terminal_reason":"completed","is_error":false,"num_turns":1,"subtype":"success","api_error_status":null,"result":"pong","type":"result","uuid":"cd614304-...","queued_turn_count":0,"result_index":0,"model_usage_since_last_result":{"...":"..."},"written_at":"2026-12-05T16:05:32.743Z"}
```

Classification table. First four rows LIVE, the rest SDK-types or T3.

| subtype | is_error | terminal_reason | Meaning | Evidence |
| --- | --- | --- | --- | --- |
| `success` | false | `completed` | Normal end of turn. `result` holds the final assistant text. | `plain-question` |
| `error_during_execution` | true | `aborted_tools` | Interrupted while a tool ran. `errors:["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"]`. The tool process was killed. | `interrupt-mid-tool` |
| `error_during_execution` | true | `aborted_streaming` | Interrupted while the model was streaming or thinking. Same `errors` shape. | `interrupt-mid-stream` |
| `success` | **true** | `api_error` | API failure delivered inside a "success" envelope. `result` is the human text, `api_error_status` is 401/404/429/529. | `error-bad-model` (404), `error-not-logged-in` (`api_error:"no_credential"`, status null) |
| `error_during_execution` | true | absent | Startup failure: `num_turns:0`, `errors:["No conversation found with session ID: ..."]`, `startup_failure_reason:"resume_target_not_found"`. Process exits 1. | `error-resume-unknown-session` |
| `error_max_turns`, `error_max_budget_usd`, `error_max_structured_output_retries` | | | Budget or turn caps. | SDK-types |
| `success` | | `blocking_limit`, `prompt_too_long`, `budget_exhausted`, `malformed_tool_use_exhausted`, `model_error`, `image_error`, `turn_setup_failed`, `rapid_refill_breaker`, `tool_deferred_unavailable`, `structured_output_retry_exhausted` | Terminal reasons T3 maps to failures (ClaudeAdapterV2.ts:5344-5375). | T3 |

T3's rule of thumb (ClaudeAdapterV2.ts:5381-5412): an explicit `aborted_*` reason means "interrupted" even though `is_error` is true; subtype `success` with `api_error_status` 429 or 529, or a failure terminal reason, means "failed"; "The SDK can report API failures as subtype success with is_error set." **Do not infer failure from `subtype` alone; and do not treat `error_during_execution` after you sent an interrupt as a failure.**

`queued_turn_count` was 0 in the first `result` of `subagent-agent-tool` although a second turn followed. It counts queued user sends, not background wake-ups (section 13).

### 6.5 `rate_limit_event`

```json
{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","resetsAt":1796659200,"rateLimitType":"seven_day","utilization":0.82,"overageStatus":"rejected","overageDisabledReason":"org_level_disabled","isUsingOverage":false,"surpassedThreshold":0.75,"unifiedWindows":{"five_hour":{"utilization":0.2,"resetsAt":1796500200,"status":"allowed"},"seven_day":{"utilization":0.82,"resetsAt":1796659200,"status":"allowed_warning","surpassedThreshold":0.75}},"overageEnabled":false},"uuid":"12033ea7-...","session_id":"f211337e-..."}
```

Section 11 explains the fields.

## 7. Permission modes and the approval round trip

### 7.1 Launch-time modes (LIVE `permission-modes-launch`, effective mode read from `initialize.current_permission_mode`)

| Launch args | Effective mode | Exit |
| --- | --- | --- |
| `--permission-mode default` | `default` | 0 |
| `--permission-mode manual` | `default` | 0 |
| `--permission-mode acceptEdits` | `acceptEdits` | 0 |
| `--permission-mode plan` | `plan` | 0 |
| `--permission-mode dontAsk` | `dontAsk` | 0 |
| `--permission-mode auto` | `auto` | 0 (account here supports auto; T3 has an "auto unavailable" path, fixture `claude_auto_mode_unavailable`) |
| `--permission-mode bypassPermissions` | `bypassPermissions` (accepted without the allow flag on this machine) | 0 |
| `--permission-mode bypassPermissions --allow-dangerously-skip-permissions` | `bypassPermissions` | 0 |
| `--dangerously-skip-permissions` | `bypassPermissions` | 0 |
| `--permission-mode nonsense` | none | 1 (stderr lists allowed choices) |

Mid-session (LIVE `control-probe`), request `{"subtype":"set_permission_mode","mode":"<m>"}`:

- Success response `{"mode":"<effective>"}`; `manual` is answered `{"mode":"default"}`. A `system/status` frame with `permissionMode` follows.
- `bypassPermissions` on a session not launched with the skip flag fails: `{"subtype":"error","error":"Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions","error_code":"bypass_not_launched"}`. The success path with `--allow-dangerously-skip-permissions` was not exercised (UNVERIFIED); T3 always sets that flag when it launches in bypass (ClaudeAdapterV2.ts:4098).
- Unknown mode: `error_code:"invalid_mode"`, error text lists `acceptEdits, auto, bypassPermissions, default, dontAsk, plan`.

How T3 maps its modes (ClaudeAdapterV2.ts:3986-4101): full access becomes `bypassPermissions` (+ allow flag); approval-required becomes `default`; auto-accept-edits becomes `acceptEdits`; auto becomes `auto`; plan interaction becomes `plan`; a read-only sandbox becomes `dontAsk` with a read-only tool allowlist; if the host settings disable bypass, T3 downgrades to `auto`, or `default` when auto is also disabled (:4060-4065). In `acceptEdits` the callback must still ask for everything except edits; in plan mode "Claude routes Plan-mode writes to the callback even in Auto or Full access" (:4074-4090).

### 7.2 The round trip (LIVE `permission-approval`)

Launch needs `--permission-prompt-tool stdio`. The CLI asks:

```json
{"type":"control_request","request_id":"db17ab06-3ab8-4068-873a-d1db7d9a1363","request":{"subtype":"can_use_tool","tool_name":"Write","display_name":"Write","input":{"file_path":"C:\\...\\work\\allowed.txt","content":"hello"},"description":"allowed.txt","permission_suggestions":[{"type":"setMode","mode":"acceptEdits","destination":"session"}],"tool_use_id":"toolu_01TCrpYEqBR7AuznDTPL4peM"}}
```

For `Bash`, the same request also carried `decision_reason:"This command requires approval"`, `decision_reason_type:"other"`, and suggestions of the form `{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"<command>"}],"behavior":"allow","destination":"localSettings"}` (LIVE `interrupt-mid-tool`).

Allow (host writes one line to stdin):

```json
{"type":"control_response","response":{"subtype":"success","request_id":"db17ab06-3ab8-4068-873a-d1db7d9a1363","response":{"behavior":"allow","updatedInput":{"file_path":"C:\\...\\work\\allowed.txt","content":"hello"},"toolUseID":"toolu_01TCrpYEqBR7AuznDTPL4peM"}}}
```

Deny:

```json
{"type":"control_response","response":{"subtype":"success","request_id":"cd807134-114c-4455-bba5-f9b481fd3d83","response":{"behavior":"deny","message":"Denied by the Chorus capture harness.","toolUseID":"toolu_01Qpmd8DfoKH2VK1KQgxG4Vm"}}}
```

Facts:

- The outer `control_response.response.subtype` is `success` even for a deny; the decision is in `response.response.behavior`. `subtype:"error"` with an `error` string means the host failed to handle the request (SDK-types `ControlErrorResponse`).
- `request_id` is the CLI's id; echo it. `tool_use_id` correlates with the `tool_use` block that was emitted just before.
- `updatedInput` carries the tool input the CLI will actually run: the SDK always sends the original `input` back, and the host may rewrite it (omitting it was not tested). `message` is what the model reads on deny (the denied turn produced a `tool_result` with `is_error:true` and exactly that text, and the model replied `denied`).
- Effects confirmed: allowed.txt existed with content `hello`; denied.txt did not exist; `result.permission_denials` listed the denied call with `tool_name, tool_use_id, tool_input`; `tool_result_meta.permission_decision` was `accept/user_temporary` and `reject/user_reject`.
- `PermissionResult` also supports `updatedPermissions` (apply a suggestion such as "always allow this command"), `interrupt:true` on deny, and `decisionClassification` (SDK-types; UNVERIFIED live). T3 forwards `suggestions` into its result builder (ClaudeAdapterV2.ts:14087-14096).
- **Echo (LIVE):** with `--replay-user-messages`, each `control_response` the host writes comes back verbatim on stdout (3 `control_response` lines in `permission-approval`: the `initialize` reply plus two echoes). Without that flag (`fork-session-effort-no-replay`, which answered one `can_use_tool`) there were 0 echoes. Rule: only treat a `control_response` as an answer if its `request_id` is one the host itself sent; ignore the rest. T3 notes a related quirk: "The SDK blocks prompt echoes on permission answers" (ClaudeAdapterV2.ts:13876).
- Wait for the answer is unbounded. The CLI blocks on your response. A host that dies leaves the CLI hanging until stdin closes.
- Withdrawal: the SDK documents `control_cancel_request {request_id}` sent by either side (for example a pending `can_use_tool` after an interrupt). It was not observed because both interrupts landed after the approval had been answered (UNVERIFIED live). The adapter must handle it: drop the pending prompt, do not reply.

### 7.3 No permission tool configured (LIVE `resume-session-no-prompt-tool`, turn 2)

Without `--permission-prompt-tool`, in `default` mode, a Write that needs approval is **silently auto-denied**: no `control_request`; `system/permission_denied`; `tool_result` `"Claude requested permissions to write to ..., but you haven't granted it yet."` with `is_error:true`; `result.permission_denials` filled; file not written. A worker misconfigured this way looks like a model that "refuses to write files". Chorus must always pass `--permission-prompt-tool stdio` unless a mode is chosen that never prompts.

### 7.4 Tools that are not ordinary approvals (T3, UNVERIFIED live)

- `AskUserQuestion` arrives as `can_use_tool`; the host answers `allow` with `updatedInput:{questions, answers}` (ClaudeAdapterV2.ts:13889-13957).
- `ExitPlanMode` also arrives as `can_use_tool`; T3 captures the proposed plan from `input` and replies `deny` with a message telling the model to stop and wait for the user's feedback (ClaudeAdapterV2.ts:13959-13977). This is how a plan-then-implement flow is built on `--permission-mode plan`.
- For `Bash` in bypass mode T3 denies "dangerous removal" prompts by matching `decision_reason` text because the SDK omits the discriminator (ClaudeAdapterV2.ts:14004-14019).
- MCP elicitations and `request_user_dialog` are separate control requests (SDK-types; T3 `onElicitation`, ClaudeAdapterV2.ts:14102-14119). Answer or cancel them, never leave them silent if Chorus advertises dialog support.

## 8. Interrupt (LIVE)

Request and replies, `interrupt-mid-tool` (Bash was running a 45 s node timer, interrupt sent 4 s after the tool was approved):

```json
-> {"type":"control_request","request_id":"int-1","request":{"subtype":"interrupt"}}
<- {"type":"control_response","response":{"subtype":"success","request_id":"int-1","response":{"still_queued":[]}}}
<- {"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"The user doesn't want to proceed with this tool use. ... this call was stopped while running, not refused before it ran. It may have run in part or in full ...","is_error":true,"tool_use_id":"..."}]},...}
<- {"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]},...}
<- {"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_tools","stop_reason":"tool_use","errors":["[ede_diagnostic] ..."],...}
```

- Timing: response 18 ms after the request, `result` 32 ms later (`aborted_tools`). Mid-stream interrupt (`interrupt-mid-stream`): response 281 ms, `result` about 320 ms after that (`aborted_streaming`).
- The tool process is gone afterwards: a PowerShell query found 0 `node.exe` processes whose command line held the unique marker `45123` (meta `helperProcessesAliveAfter: "0"`).
- **The session survives.** A follow-up user message on the same process answered normally (`alive`), and the process exited 0 after EOF, even though an earlier `result` had been an error.
- The response lists `still_queued` uuids of user messages that will still run. SDK-types add `cancel_queued:true` (cancel them too) and the `cancel_async_message` request. The init `capabilities` array advertises `interrupt_receipt_v1`, `interrupt_cancel_queued_v1`, `interrupt_send_now_v1`, `interrupt_requeue_taken_v1`.
- Pitfall seen while capturing: Claude Code itself rejects a standalone `sleep 45` ("Blocked: standalone sleep ... use Monitor") as a tool error, which is why the first interrupt capture became a mid-stream one. Use a real long-running command when testing.
- Not exercised: interrupt while a `can_use_tool` is pending (expect `control_cancel_request`), interrupt during a background subagent (T3 fixture `claude_background_task_interrupt`), and `stop_task {task_id}` to kill one background task (SDK-types).
- T3 steering model: a steering message aborts the current segment and sends the new prompt; because each SDK `result` reports only its own segment, T3 sums segment usage (`provider/ClaudeTurnTokenUsage.ts:24-50`).

## 9. Sessions: ids, resume, fork

- The session id is a UUID. It is on every frame as `session_id`, in `system/init`, and in `result`. Pin it for a new session with `--session-id <uuid>` (LIVE).
- **Persistence layout (LIVE):** `%USERPROFILE%\.claude\projects\<cwd with every non-alphanumeric character replaced by "-">\<session-id>.jsonl`. For the lab cwd the folder was `C--Users-user-AppData-Local-Temp-claude-s-637433699314-scratchpad-lab-claude-work`. Sessions are therefore cwd-scoped. Resuming from a different cwd was not tested (UNVERIFIED; expect `resume_target_not_found`).
- `--resume <id>` (LIVE `resume-session-no-prompt-tool`): `init.session_id` and `result.session_id` equal the requested id (the same id continues), and history is loaded (asked "what was the first file I asked you to create", answered `allowed.txt`).
- `--resume <id> --fork-session` (LIVE `fork-session-effort-no-replay`): a **new** session id (`ad32c0ee-...`), the parent's transcript file was byte-for-byte the same size before and after (100,303 bytes), and the child transcript file exists.
- Unknown id: exit 1, stderr `No conversation found with session ID: <id>`, and a stdout `result` with `subtype:"error_during_execution"`, `startup_failure_reason:"resume_target_not_found"`, `errors:["No conversation found with session ID: ..."]` (LIVE `error-resume-unknown-session`). The failure arrives even though the prompt was already sent.
- `--no-session-persistence` makes a session non-resumable. Used for throwaway probes. Resume of such a session was not tested.
- Rollback to a point: SDK `resumeSessionAt` / hidden `--resume-session-at <message-uuid>` and `--resume-drops-turn` (T3 ClaudeAdapterV2.ts:14539, 16545-16627; UNVERIFIED here). T3 also uses the SDK helper `forkSession` that works on transcript files without the CLI.
- Model state across resume: `init.model` is re-resolved from flags/settings at each spawn. Pass `--model` again on resume. T3 sets `MCP_CONNECTION_NONBLOCKING=0` on resume so MCP servers are connected before the first request (`ClaudeAdapterV2.ts:2555-2563`, UNVERIFIED here).
- A `system/init` appears at the start of every turn, including the first turn after resume.

## 10. Model, effort, thinking

`initialize.response.models` and `list_models.response.models` (LIVE `control-probe`) list the selectable models:

| `value` (alias or id) | `resolvedModel` | efforts |
| --- | --- | --- |
| `default` | `claude-opus-5-5` | low, medium, high, xhigh, max |
| `opus` | `claude-opus-5-5` | same |
| `fable` | `claude-fable-5-2` | same |
| `sonnet` | `claude-sonnet-5-5` | same |
| `haiku` | `claude-haiku-5-5` | same |
| full ids | e.g. `claude-fable-5-1`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6`, `claude-sonnet-4-6`, `claude-haiku-4-5-20251001`, `claude-sonnet-5`, `claude-opus-5`, `claude-fable-5` | `claude-opus-4-6` and `claude-sonnet-4-6` lack `xhigh`; `claude-haiku-4-5-20251001` has no effort support |

Each entry also has `displayName`, `description`, `supportsEffort`, `supportedEffortLevels`, `supportsAdaptiveThinking`, `supportsFastMode`, `supportsAutoMode`, `supportsThinkingOff`. Use this list for the model picker instead of hard-coding (T3 ships a bundled catalog and merges the CLI's list, `provider/ClaudeModelCatalog.ts:178-200`, and keeps an alias set `opus sonnet haiku fable`, `claudeModelOptions.ts:20`).

- At spawn: `--model haiku`, `--effort low`. LIVE `fork-session-effort-no-replay` accepted `--effort low` and ran normally. No frame reports the effective effort back (the `init` has `per_turn_effort_active:true` only), so effort effect cannot be asserted from the stream (UNVERIFIED that it changed behaviour).
- Live (LIVE `control-probe`):
  - `{"subtype":"set_model","model":"sonnet"}` gives `{"model":"claude-sonnet-5-5"}`; `haiku` gives `{"model":"claude-haiku-5-5"}`; an unknown name gives `{"subtype":"error","error":"Model 'definitely-not-a-model' not found","error_code":"not_found","model":"claude-haiku-5-5"}` and keeps the old model. `model` omitted, null or `"default"` resets.
  - `{"subtype":"apply_flag_settings","settings":{"effortLevel":"low"}}` gives success with no payload. T3 applies `{effortLevel, fastMode, ultracode}` this way after `setModel` (ClaudeAdapterV2.ts:2529-2537, 14456-14478).
  - Unknown subtype: `{"subtype":"error","error":"Unsupported control request subtype: does_not_exist","error_code":"unsupported_request"}`.
- Thinking: `alwaysThinkingEnabled` cannot be flipped live; T3 respawns for that, and also when effort is cleared to "unset" (ClaudeAdapterV2.ts:2517-2527). Hidden flags `--thinking`, `--thinking-display`, `--max-thinking-tokens`, control `set_max_thinking_tokens` (SDK-types) exist; T3 requests `thinking: {type:"adaptive", display:"summarized"}` (ClaudeAdapterV2.ts:2833-2843). In LIVE captures thinking text was empty (`"thinking":""`) while token estimates streamed in `system/thinking_tokens`.
- The `[1m]` context-window suffix: Claude Code drops it from the id it reports in `modelUsage`; look up the context window by both forms (T3 `ClaudeTurnTokenUsage.ts:93-107`).

## 11. Usage, cost and limits

Per result (LIVE `permission-approval`, two results from one process):

| Field | Scope |
| --- | --- |
| `usage` | This result only, main loop only (`input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens_details.thinking_tokens`). SDK docs say to prefer `modelUsage` for accounting. |
| `modelUsage` | **Cumulative for the CLI process**, per model, includes subagents and internal calls: result 0 `inputTokens:1211, outputTokens:459`; result 1 `inputTokens:1215, outputTokens:580`. Has `costUSD`, `contextWindow` (1,000,000 for haiku-5-5), `maxOutputTokens`, `thinkingTokens`, `costBasis:"list"`. T3 turns this into per-turn deltas with a ledger (`ClaudeTurnTokenUsage.ts:52-129`) and says it "grows for the life of one CLI process". |
| `model_usage_since_last_result` | The per-result delta of `modelUsage` (result 1: `inputTokens:4, outputTokens:121, costUSD:0.000218`). Prefer this. |
| `total_cost_usd` | Cumulative for the process (0.00108347 then 0.00130148). A list-price estimate (`costBasis:"list"`), not the subscription bill. |

Plan limits, two sources:

1. **`rate_limit_event` (stream).** `rate_limit_info.status`: `allowed`, `allowed_warning`, `rejected`. `rateLimitType`: `five_hour`, `seven_day`, plus `seven_day_opus`, `seven_day_sonnet`, `seven_day_overage_included`, `overage` (SDK-types). `utilization` is a fraction 0-1 (0.82 means 82 percent). `resetsAt` is epoch seconds. `unifiedWindows` repeats both windows. `overageStatus`, `isUsingOverage`, `overageDisabledReason` describe pay-as-you-go overage. Seen exactly once per process in all 7 captures that reached a model (also in the two-turn ones; none in the error captures): the CLI throttles unchanged frames (T3 ClaudeAdapterV2.ts:5521). T3: blocked means `status === "rejected"` and no overage in use (ClaudeAdapterV2.ts:11971-11976). A hard-limit rejection was not forced here (UNVERIFIED live); T3 fixture `usage_limit` shows 10 `api_retry` frames then a synthetic assistant message and `terminal_reason:"api_error"`, `api_error_status:429`.
2. **`get_usage` (control, no model call).** LIVE `control-probe`:

```json
{"subtype":"get_usage","skip_behaviors":true}
```

returns `session{total_cost_usd,total_api_duration_ms,total_duration_ms,total_lines_added,total_lines_removed,model_usage}`, `subscription_type:"pro"`, `rate_limits_available:true`, and `rate_limits{five_hour{utilization:20,resets_at:"2026-12-05T19:50:00.120293+00:00",utilization_precise:19.5,...}, seven_day{utilization:82,...}, extra_usage{is_enabled:false,...}, limits:[{kind:"session"/"weekly_all"/"weekly_scoped",percent,resets_at,severity:"normal"/"warning",is_active,scope}], ...}`. Percentages here are 0-100 (T3 `claudeUsageLimits.ts:186`), not 0-1 like the event stream (:166). Many keys are `null` or opaque codenames; read defensively. `skip_behaviors:true` avoids a transcript scan that "reads every transcript touched in the last seven days" (SDK-types) and, per T3, "outlasts the deadline" with GBs of transcripts (ClaudeProvider.ts:539-541). T3 labels this endpoint experimental; the SDK method is literally named `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET` (confirmed in `sdk.mjs`: it sends `get_usage`). API-key sessions return `rate_limits_available:false`.

Use for Chorus: poll `get_usage` on a long-lived idle probe process (or once per worker spawn) for the meter, and use `rate_limit_event` for live updates. Chorus's scheduler should stop launching Claude workers when `weekly_all.percent` or session window crosses a configured threshold, and treat `rejected` as a hard stop.

## 12. Errors and exit behaviour

LIVE summary:

| Situation | Stdout | stderr | Exit | Fixture |
| --- | --- | --- | --- | --- |
| Not logged in (empty `CLAUDE_CONFIG_DIR`) | `assistant` with `model:"<synthetic>"`, `error:"authentication_failed"`, `is_api_error_message:true`, `api_error:"no_credential"`, text `Not logged in · Please run /login`; then `result` `subtype:"success"`, `is_error:true`, `terminal_reason:"api_error"`, `api_error_status:null`, `api_error:"no_credential"` | empty | 1 | `error-not-logged-in` |
| Unknown model | `assistant` synthetic with `error:"model_not_found"`, `api_error_status:404`, `api_error_type:"not_found_error"`; `result` `is_error:true`, `api_error_status:404`, `result:"There's an issue with the selected model (definitely-not-a-model). It may not exist or you may not have access to it."` | `[claude-code:unrecognized_model] {"model":"definitely-not-a-model","query_source":"sdk"}` | 1 | `error-bad-model` |
| Unknown `--resume` id | one `result`, `error_during_execution`, `startup_failure_reason:"resume_target_not_found"` | `No conversation found with session ID: ...` | 1 | `error-resume-unknown-session` |
| Invalid flag value or unknown flag | nothing | `error: ...` | 1 | `permission-modes-launch` |
| Missing `--verbose` with `-p` stream-json | nothing | `Error: When using --print, --output-format=stream-json requires --verbose` | 1 | `flag-checks` |
| Invalid `--effort` | normal | `Warning: Unknown --effort value ...` | 0 | `permission-modes-launch` |
| Any control request error | `control_response` `subtype:"error"` with `error` and often `error_code` (`unsupported_request`, `invalid_mode`, `bypass_not_launched`, `not_found`) | empty | process continues | `control-probe` |
| Interrupted turn then normal turn | `result` error then `result` success | empty | 0 | `interrupt-mid-tool` |

Observed rule: of the 10 captured processes that emitted at least one `result`, the 7 whose last `result` was a success exited 0 and the 3 `error-*` processes (last `result` `is_error:true`) exited 1; `control-probe` emitted no `result` and exited 0, and an interrupted-then-successful process exited 0. It is a rule of thumb from small samples: do not use the exit code as the outcome of a turn.

Auth detection without sending a prompt: `claude auth status` prints JSON (`loggedIn`, `authMethod`, `apiProvider`, `subscriptionType`, ...; it also contains the account email and org name, so do not log it), or read `initialize.response.account` (`email, organization, subscriptionType, apiProvider`, and `apiKeySource`/`tokenSource` where present). T3's rule: "Probe completion only proves Claude started. Only tokenSource: none disproves auth" (ClaudeProvider.ts:210-225); with a custom `ANTHROPIC_BASE_URL` the first-party account fields cannot verify credentials (ClaudeProvider.ts:829-834).

Hung-process handling: a CLI that never answers an `initialize` can only be detected with your own timeout. T3 uses 25 s for the capability probe and 20 s for `--version` on Windows because "Native CLI startup on Windows can exceed the shared probe deadline" (ClaudeProvider.ts:227-230), and notes SDK boot "takes about a minute on a host with CPUs 12x oversubscribed" (ClaudeAdapterV2.ts:2016-2017).

## 13. Subagents and background tasks (LIVE `subagent-agent-tool`)

Launch prompt: "Use the Agent tool exactly once to launch a subagent ...". Observed order (condensed):

```
assistant   tool_use {name:"Agent", input:{description, prompt, subagent_type:"general-purpose"}}
system/background_tasks_changed {tasks:[{task_id, run_id, task_type:"local_agent", subagent_type, description, start_time}]}
system/task_started {task_id, run_id, tool_use_id, description, subagent_type, is_backgrounded:true, spawn_depth:1, task_type:"local_agent", prompt}
user        tool_result "Async agent launched successfully ... agentId: ..."      (parent turn continues)
assistant   (forwarded) text "pong" with parent_tool_use_id = the Agent tool_use id   [--forward-subagent-text]
system/task_updated {task_id, run_id, patch:{status:"completed", end_time}}
system/task_notification {task_id, run_id, tool_use_id, status:"completed", output_file, summary:"pong", summary_is_report:true, usage:{total_tokens,tool_uses,duration_ms}}
system/background_tasks_changed {tasks:[]}
assistant   "I launched one subagent ... it's running in the background"
result      (result_index 0, queued_turn_count 0)
system/init                                   <- a SECOND turn starts by itself (task notification wakes the model)
assistant   "subagent said pong"
result      (result_index 1)
```

- In this CLI version a subagent launched by the model ran **in the background by default** (`is_backgrounded:true`). The parent got an immediate tool_result, the first `result` arrived before the subagent finished, and completion triggered an unprompted second turn.
- T3's `subagent` fixture (older CLI 2.1.111) shows the foreground flavour: `task_started`, `task_progress {usage{total_tokens,tool_uses,duration_ms}, last_tool_name, description}`, `task_notification`, the subagent's own `assistant`/`user` frames with `parent_tool_use_id` set, and the final tool_result for the `Agent` call carrying `agentId: ... (use SendMessage with to: '<id>' to continue this agent)`.
- **Consequence for the adapter:** `result` ends a user-initiated turn, not the process's activity. Track `background_tasks_changed` (non-empty `tasks` means work may still wake the model), keep reading after `result`, and only call a worker idle when the task list is empty and the stream is quiet. Closing stdin lets the CLI finish wake-up turns first (observed). T3 has many fixtures for this (`claude_background_task_wake`, `claude_background_subagent_lifecycle`, `claude_background_task_interrupt`).
- Subagent token usage is inside `modelUsage` and `result.subagent_stats` (`spawned, completed, failed, killed, refused, max_depth`, plus `by_type`).
- Control: `stop_task {task_id}`, `background_tasks {tool_use_id?}` (Ctrl+B equivalent), `get_task_output {task_id}` (SDK-types, UNVERIFIED live). The `Task` entry in `init.tools` and the `Agent` name in `tool_use` are the same tool.

## 14. Reference client (tested)

A hand-written client of about 70 lines, Node 24, no dependencies. Self-test run against the installed CLI: `initialize` (version 2.1.337, 14 models), `get_usage`, an error response (`invalid_mode`), an `interrupt` with nothing running (`{"still_queued":[]}`), then EOF and exit code 0 with no stray frames and empty stderr. The `can_use_tool` branch is the same logic the lab driver used for the fixtures but was not re-run through this exact file (that would have cost another model call).

```js
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const HOST_VARS = ["CLAUDECODE","CLAUDE_CODE_SESSION_ID","CLAUDE_CODE_HOST_SESSION_ID","CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED","CLAUDE_CODE_MESSAGING_SOCKET","CLAUDE_CODE_MESSAGING_TOKEN","CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_DESKTOP_APP_VERSION","CLAUDE_EFFORT","CLAUDE_PID","CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CODE_BRIDGE_SESSION_ID","CLAUDE_CODE_CHILD_NOTES_DIR","CLAUDE_PLUGIN_DATA","ELECTRON_RUN_AS_NODE"];

export function resolveClaude(env = process.env) {
  const dirs = (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean);
  for (const d of dirs) { const p = path.join(d, "claude.exe"); if (fs.existsSync(p)) return { command: p, prefix: [] }; }
  for (const d of dirs) {
    if (!["claude.cmd", "claude.ps1", "claude"].some((s) => fs.existsSync(path.join(d, s)))) continue;
    const pkg = path.join(d, "node_modules", "@anthropic-ai", "claude-code");
    if (fs.existsSync(path.join(pkg, "bin", "claude.exe"))) return { command: path.join(pkg, "bin", "claude.exe"), prefix: [] };
    if (fs.existsSync(path.join(pkg, "cli.js"))) return { command: process.execPath, prefix: [path.join(pkg, "cli.js")] };
  }
  throw new Error("claude not found");
}

export function startClaude({ args, cwd, env = process.env, onFrame, onControlRequest, onControlCancel }) {
  const clean = { ...env, CLAUDE_CODE_ENTRYPOINT: "chorus" };
  for (const v of HOST_VARS) delete clean[v];
  const exe = resolveClaude(clean);
  const child = spawn(exe.command, [...exe.prefix, ...args], { cwd, env: clean, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false });
  const pending = new Map(); // request_id -> {resolve, reject}: control requests THIS host sent
  let buf = "", n = 0, stderr = "";
  const send = (o) => child.stdin.write(JSON.stringify(o) + "\n");
  child.stdin.on("error", () => {}); // EPIPE after the CLI exited
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    buf += chunk;
    for (let i; (i = buf.indexOf("\n")) >= 0; ) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.type === "control_response") {              // answer to one of OUR requests (anything else is an echo: ignore)
        const p = pending.get(m.response?.request_id);
        if (!p) continue;
        pending.delete(m.response.request_id);
        if (m.response.subtype === "success") p.resolve(m.response.response);
        else p.reject(Object.assign(new Error(m.response.error), m.response));
      } else if (m.type === "control_request") {         // the CLI asks US: can_use_tool, elicitation, ...
        Promise.resolve(onControlRequest(m.request, m)).then(
          (payload) => send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: payload } }),
          (err) => send({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: String(err?.message ?? err) } }));
      } else if (m.type === "control_cancel_request") {
        onControlCancel?.(m.request_id);
      } else onFrame(m);
    }
  });
  child.stderr.setEncoding("utf8").on("data", (d) => { stderr = (stderr + d).slice(-4000); });
  const api = {
    child,
    get stderr() { return stderr; },
    user: (text) => send({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null }),
    request: (request, timeoutMs = 30000) => new Promise((resolve, reject) => {
      const id = `h${++n}-${request.subtype}`;
      const t = setTimeout(() => { pending.delete(id); reject(new Error(`control request ${request.subtype} timed out`)); }, timeoutMs);
      pending.set(id, { resolve: (v) => (clearTimeout(t), resolve(v)), reject: (e) => (clearTimeout(t), reject(e)) });
      send({ type: "control_request", request_id: id, request });
    }),
    close: () => child.stdin.end(),
    exited: new Promise((r) => child.on("close", (code, signal) => r({ code, signal }))),
  };
  api.interrupt = () => api.request({ subtype: "interrupt" });
  return api;
}
```

Example `onControlRequest` for approvals: `(req) => req.subtype === "can_use_tool" ? { behavior: "allow", updatedInput: req.input, toolUseID: req.tool_use_id } : Promise.reject(new Error("unsupported"))`.

Turn state machine for the adapter:

```
idle --user line sent--> running
running --control_request can_use_tool--> awaiting_approval --control_response--> running
running --result (result_index n)--> turn_done(n)
turn_done --background_tasks_changed with tasks, or new system/init without a user send--> running (wake turn)
any --stdin EOF and process exit--> closed
```

Order and timing information for replay tests lives in `<scenario>.meta.json` under `order`: triples `["out"|"in", lineIndex, msSinceSpawn]` indexing the `.ndjson` (stdout) and `.stdin.ndjson` files.

## 15. Pitfalls (T3 code and live)

From T3's source:

1. npm shims on Windows: Node cannot spawn `.cmd/.bat/.ps1` without a shell, and the SDK cannot use them as the executable; resolve to `claude.exe` (ClaudeExecutable.ts:10-24).
2. Host-session env leakage: strip `CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, messaging socket/token, etc. (ClaudeHome.ts:49-64). "A claude spawned with them acts as part of that session."
3. Electron: `ELECTRON_RUN_AS_NODE` leaks into commands Claude runs and makes an Electron app they start exit (ClaudeHome.ts:80-82). Relevant if Chorus ever ships as Electron.
4. `HOME` override hides macOS Keychain login; use `CLAUDE_CONFIG_DIR` (ClaudeHome.ts:44).
5. Health probes should not trigger hooks or MCP: T3's probe passes `settings:{disableAllHooks:true}`, `strictMcpConfig`, `ENABLE_CLAUDEAI_MCP_SERVERS=false`, `CLAUDE_CODE_AUTO_CONNECT_IDE=0`, `CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL=1`, and unsets `FORCE_CODE_TERMINAL` ("avoids a Windows tasklist | findstr process tree on every refresh") (ClaudeProvider.ts:277-292). With a managed `C:\Program Files\ClaudeCode\managed-mcp.json` present, `--strict-mcp-config` is forbidden and must be omitted (ClaudeProvider.ts:281, ClaudeHome.ts:93-104).
6. A never-yielding prompt costs nothing: T3 initializes a query with an async generator that never yields, calls `initializationResult()`, and reads usage without any API request (ClaudeProvider.ts:478-528). Equivalent raw form: spawn, send `initialize`, send `get_usage`, close stdin (LIVE `control-probe`, exit 0, zero cost).
7. `result.subtype === "success"` can still be a failure (section 6.4). `api_error_status` 429 and 529 are the retryable ones (ClaudeAdapterV2.ts:5629-5672).
8. `modelUsage` is process-cumulative; `usage` is per result; steering splits one logical turn into several results (ClaudeTurnTokenUsage.ts:24-91).
9. `assistant` frames repeat `message.id` per content block (claudeUsage.ts:18-22): dedupe usage by message id.
10. Thinking and effort-clear changes require a new process (ClaudeAdapterV2.ts:2517-2527).
11. Plan mode: even in bypass or auto, plan-mode writes route to the permission callback (ClaudeAdapterV2.ts:4089).
12. Bypass can be disabled by managed settings (`disableBypassPermissionsMode`, `disableAutoMode`); downgrade instead of failing (ClaudeAdapterV2.ts:4043-4065, 4103-4129).
13. SDK boot can be unbounded; always wrap `initialize` in a timeout (ClaudeAdapterV2.ts:2016-2017).
14. Keep stderr out of user-visible errors except a known startup refusal; it may contain private text (ClaudeAdapterV2.ts:1918-1928).
15. A `can_use_tool` callback combined with `bypassPermissions` or bare allowedTools makes the SDK log a warning; T3 intentionally installs the callback in every mode and silences it (ClaudeAdapterV2.ts:1679-1680).

From the live captures:

16. `system/init` repeats every turn.
17. `result` key order is arbitrary; parse JSON, never prefix-match.
18. `--replay-user-messages` also echoes your `control_response`s; match `request_id` to your own outstanding requests.
19. A missing `--permission-prompt-tool` silently denies writes (section 7.3).
20. `result` is not the end of activity: background tasks can start another turn (section 13).
21. `claude.ps1` hangs on an open stdin pipe; `.cmd` plus `shell:true` executes shell metacharacters from arguments (section 3).
22. `--safe-mode` neither hides plugins from `init` nor user settings from `get_settings`; do not treat it as isolation. Use `CLAUDE_CONFIG_DIR` for real isolation (LIVE: empty dir means not logged in, so it also removes the login; copy credentials only via the user's own `claude auth login`, never programmatically).
23. `--permission-mode bypassPermissions` launched on this machine without any allow flag (a user setting `skipDangerousModePermissionPrompt` exists in this user's config; whether that is why is UNVERIFIED). Chorus must gate bypass in its own UI and never rely on the CLI to refuse.
24. Cold start is slow (4.5-6 s to `initialize` here). Keep one warm process per worker rather than one process per task; or spawn early.
25. User hooks and plugins load in headless runs unless disabled. In this very workflow session a PreToolUse hook blocked the first Bash command; the same class of hook can deny or stall a worker. Offer a per-worker choice between the user's normal config and `--setting-sources` / `--safe-mode`, and surface `--include-hook-events`.

## 16. Fixture index

All under `docs/research/fixtures/claude/`. Each scenario has `<name>.ndjson` (raw stdout, one frame per line), `<name>.stdin.ndjson` (raw stdin lines the host wrote), `<name>.meta.json` (argv, cwd, exit, stderr, `order`, counters, redaction counts). Redactions applied (see each meta `redactions`): account email replaced by `redacted@example.invalid`, organization name by `Redacted Organization`, organization uuid by `00000000-0000-4000-8000-0000000000aa`, thinking `signature` values by `[redacted]`, and in `control-probe` the `get_settings` and `get_context_usage` payloads (they contain the user's hook commands, settings and memory file paths) replaced by a one-key note. Everything else is verbatim, including this machine's paths and plugin names.

| Fixture | Shows | Process args (after the shared base) |
| --- | --- | --- |
| `plain-question` | Minimal turn: init, status, rate_limit_event, user replay, stream events, assistant, result. No `initialize`, no permission tool. | `--session-id <uuid>` |
| `permission-approval` | `initialize` reply, two turns, `can_use_tool` allow then deny, tool results, `permission_denials`, control_response echoes. | `--permission-mode default --permission-prompt-tool stdio --tools Write,Read --session-id 49cde240-...` |
| `interrupt-mid-stream` | Interrupt during model streaming: `aborted_streaming`, `abandoned_blocks`, then a normal follow-up turn. | `--permission-mode default --permission-prompt-tool stdio --tools Bash` |
| `interrupt-mid-tool` | Approval of a long Bash command, interrupt, `aborted_tools`, tool killed, follow-up turn. | same |
| `resume-session-no-prompt-tool` | `--resume` of the `permission-approval` session (same id, context recalled), then an auto-denied Write (no prompt tool): `system/permission_denied`. | `--permission-mode default --tools Write,Read --resume 49cde240-...` |
| `fork-session-effort-no-replay` | `--resume --fork-session` (new id), `--effort low`, a `can_use_tool` allow, and no echoes because `--replay-user-messages` is off. | base minus `--replay-user-messages` `--permission-prompt-tool stdio --tools Write,Read --resume 49cde240-... --fork-session --effort low` |
| `subagent-agent-tool` | Background subagent, task events, forwarded subagent text, unprompted second turn. | base minus `--replay-user-messages` `--forward-subagent-text --permission-prompt-tool stdio --tools Agent --no-session-persistence` |
| `error-not-logged-in` | Synthetic assistant error, `result` `is_error` with `api_error:"no_credential"`, exit 1. | `CLAUDE_CONFIG_DIR=<empty dir>` |
| `error-bad-model` | 404 `model_not_found` inside a success envelope, stderr marker, exit 1. | `--model definitely-not-a-model` |
| `error-resume-unknown-session` | `startup_failure_reason:"resume_target_not_found"`, exit 1. | `--resume 00000000-0000-4000-8000-000000000000` |
| `control-probe` | 21 control requests (25 stdout lines) with zero model usage: `initialize`, `get_usage`, `list_models`, `get_settings` (stubbed), `get_binary_version`, `mcp_status`, `get_session_cost`, `get_context_usage` (stubbed), eight `set_permission_mode`, three `set_model`, `apply_flag_settings`, an unsupported subtype. | `--permission-prompt-tool stdio --no-session-persistence`, control requests only |
| `permission-modes-launch` | JSON lines: result of launching with each permission-mode value and invalid input. | n/a |
| `flag-checks` | JSON lines: `-p` not required; `--verbose` and `stream-json` pairing errors. | n/a |
| `spawn-recipes-windows` | JSON lines: the Windows spawn experiments of section 3. | n/a |

Shared base: `-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --include-hook-events --replay-user-messages --model haiku --safe-mode`.

Suggested contract tests for the adapter: (1) every line of every `.ndjson` parses; (2) the normalizer maps `plain-question` to exactly one completed turn with text `pong`; (3) `permission-approval` yields two approval requests, one `allowed` and one `denied` outcome, and ignores the three `control_response` lines that are not answers to host requests except `init-1`; (4) both interrupt fixtures end in `interrupted`, not `failed`; (5) `error-*` fixtures end `failed` with the classes `auth`, `model_not_found`, `startup`; (6) `subagent-agent-tool` produces two turns and a subagent child with status `completed`; (7) the `.meta.json` `order` array replays host writes between the right stdout lines.

## 17. Open items and things not verified

- Hard usage-limit rejection (`rate_limit_event.status:"rejected"`, real subscription limit text): not forced to avoid burning the user's quota (weekly window was already at 82 percent). Only T3's proxy-based fixture shows the 429 path.
- `control_cancel_request` from the CLI (pending approval withdrawn by interrupt or by another client).
- `--permission-prompts none`, `--allowedTools` rules, `updatedPermissions` ("always allow"), `AskUserQuestion`, `ExitPlanMode`, MCP elicitation, `priority:"now"` steering, `cancel_queued`, `stop_task`.
- Hook events with the user's real hooks (all captures used `--safe-mode`).
- Resume from a different cwd; `--continue`; resume of a `--no-session-persistence` session; `--resume-session-at`.
- Behaviour when the parent-session environment variables are NOT scrubbed.
- Whether `--effort` changes behaviour observably; whether `apply_flag_settings` applies at the next request.
- `taskkill /T` completeness for a hard kill of the process tree.
- Older CLI shapes: T3 fixtures contain results from 2.1.111 to 2.1.326. The first message of a `result` line and several `system` subtypes differ slightly between versions; the version gate in section 2 is the mitigation.
- Compliance (section 2) is a reading of Anthropic's published page, not legal advice. In particular "ordinary, individual usage" versus several parallel Claude workers on one subscription is a product-policy question for the owner.
