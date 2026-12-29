# 009. The team bridge is an HTTP MCP endpoint on the Chorus server

Date: 2026-12-06
Status: accepted

## Context

Team agents talk to each other through the Chorus team tools (`team_post`, `team_inbox`,
`ask_agent`, `report_status`, `submit_result`; spec section 5.5, step 5). Each CLI gets
them as an injected MCP server. The three CLIs accept MCP servers differently:

- Claude Code: `--mcp-config` takes stdio and HTTP servers.
- Codex: `-c mcp_servers.<name>.*` takes stdio servers and streamable HTTP servers (`url`).
- agy over ACP: verified live on 2026-12-06 (docs/research/agy-acp-protocol.md, 16.1). It
  never starts stdio servers given in `session/new`, but it connects to HTTP servers
  (`server/discover`, `initialize`, `tools/list`), after probing
  `/.well-known/oauth-protected-resource` (a 404 is accepted).

A stdio bridge would need a helper process per agent and would not work for agy at all.

## Decision

The team bridge is one HTTP MCP endpoint served by the Chorus server process:

- Path `/mcp/team/<agentToken>`. The token is minted per team agent session (random,
  128 bits), carried in the URL because agy's handling of custom headers is unverified,
  and revoked when the agent's session closes or the run ends.
- Loopback only: requests whose remote address is not loopback get 404, even when the
  server is bound to a LAN or Tailscale address for remote devices.
- The token alone identifies the run, the task and the agent; tool calls become team run
  events through the team engine, exactly as if the agent had written a result block.
- `/.well-known/oauth-protected-resource*` answers 404 so clients fall back to no auth.
- Adapters keep `supportsMcpInjection` honest: the agy flavour passes HTTP servers and skips
  stdio ones with a warning. Agents on a provider without injection fall back to result
  blocks in their final message (core `team/resultBlocks.ts`).

## Consequences

- One transport for all three providers; no helper binaries to ship or kill.
- The API server owns an extra route and must apply the loopback rule before any auth.
- Agent tokens appear in CLI argv and config of child processes on this machine; they grant
  only that agent's team tools and die with the session.

## Later changes

- 2026-12-27: agents name each other. `team_post` and `ask_agent` take a task id, an agent label or
  a thread id, and answer a wrong name with the valid ones. `team_status` lists the tasks and who
  works on them. `team_inbox` returns only what is new, as short lines under a fixed size. The
  `initialize` reply says what the tools are for, and each tool asks Claude Code to load it at once
  (`_meta: {"anthropic/alwaysLoad": true}`).
- 2026-12-27: `submit_result` is offered to workers only. A `chorus-result` block at the end of the
  reply wins over an earlier submission; the submission counts when the reply has no block, or none
  that could be repaired.
