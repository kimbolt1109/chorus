# Chorus: design

Status: approved for build by the user on 2026-12-06 ("go ahead and finish the project").
Working name "Chorus" is an orchestrator call (T3's trademark policy forbids reusing
"T3 Code"); renaming is cheap and only touches package names and UI copy.

## 1. Intent

The user pays for several AI subscriptions: Claude (Claude Code), ChatGPT (Codex) and
Google AI (Antigravity, the `agy` CLI, which also serves Claude and GPT models on the
Google plan). Today each agent works alone. Chorus is one local app where:

1. Any of those agents can be used in a thread, with everything the real CLI can do
   (Claude Code's tools, skills, MCP servers, hooks and subagents come for free because
   a Claude thread _is_ Claude Code).
2. Agents work as a **team**, the way Sakana's Fugu does: a conductor plans and assigns,
   workers on different providers run in parallel, agents message each other, and a
   _different_ provider reviews every result before it counts.
3. It has the everyday power of T3 Code (threads, worktrees, diffs, git, terminal,
   approvals, remote use from a phone) built the user's own way.

Why a fresh build: the user's earlier attempt (Flow, `sys`) was unreliable and its UI
was poor. Forking T3 Code was rejected (2,408 upstream commits in 7 days; 1.4M lines;
rebrand required). The user chose a from-scratch build that follows their conventions.

## 2. Goals, non-goals, anti-goals

Goals

- Drive Claude Code, Codex and agy (plus any ACP agent, e.g. OpenCode) on the user's
  existing logins.
- Team runs: conductor plan, parallel workers in isolated git worktrees, cross-provider
  review with structured verdicts, fix loops, integration, human approval gate.
- Agent-to-agent messaging during a run (shared team board + direct questions).
- Usage-aware routing: route work away from a subscription that is near its limit.
- Complete local-core T3 feature set (see section 6), desktop shell, phone access over
  LAN/Tailscale as an installable web app.

Non-goals

- Hosted relay services (T3 Connect), app-store mobile apps, product telemetry, issue
  tracker integrations (Jira/Linear), 1Password secrets.
- Training a conductor model (Fugu trains one with RL; ours is a prompted model whose
  output is validated against a schema).

Anti-goals (failure even if it "works")

- Calling model APIs with credentials lifted from the CLIs. Chorus only spawns the
  official CLIs through their supported structured interfaces.
- Flaky runs: a crashed or hung agent must never wedge a thread or a team run.
- A clumsy UI. Every screen is designed before it is built and checked in a browser.
- Silent failure: every error reaches the UI with a reason and a next step.

## 3. Constraints

- Windows 11 first (PowerShell 5.1, Node 24.17, pnpm 11.9); must not depend on
  macOS-only APIs. Linux/macOS should work but are not the test target.
- Conventions: `C:\Side projects\Fable5\conventions\CLAUDE.md` (copied to repo root):
  src layout, api/domain/infrastructure/lib layering, `@/` alias, `APP_` env vars read
  only in `src/config.ts`, strict TS, colocated tests, six commands.
  Deviation recorded in ADR 002: ESM (NodeNext) instead of the template's CommonJS.
- Installed CLIs: claude 2.1.337, codex-cli 0.173.0, agy 1.5.24, opencode 2.4.4.
- Server binds 127.0.0.1 by default; remote binding is opt-in and always token-authed.

## 4. Approaches considered

| Approach                                                         | Trade-off                                                           | Outcome          |
| ---------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------- |
| A. Team layer on top of unmodified T3 Code (workflows + skills)  | Fastest; tied to a beta T3 feature and T3's screens                 | Rejected by user |
| B. Fork T3 Code                                                  | Full T3 feature set day one; unmergeable churn, rebrand, 1.4M lines | Rejected by user |
| C. From-scratch app, own conventions, T3 (MIT) used as reference | Most work; fully owned, small, consistent                           | **Chosen**       |

## 5. Architecture

```
apps/web (React SPA)  <--WebSocket + HTTP-->  apps/server (Node)  --spawn-->  claude / codex / agy / opencode
        \                                         |   \
         +---- imports pure reducers ----  packages/core   +-- SQLite (node:sqlite), git, pty
apps/desktop (Electron shell: starts server, opens window, tray, notifications)
```

### 5.1 Packages

- `packages/core` (`@chorus/core`): pure domain. Event and command schemas (zod),
  thread/turn/team reducers (projections), provider port types, team plan schema,
  scheduler state machine, routing and review policies. No I/O. Shared by server and web
  so the UI projects the same events with the same code.
- `apps/server` (`@chorus/server`): `src/api` (HTTP routes, WebSocket protocol),
  `src/domain` (application services: threads, teams, projects, approvals, usage),
  `src/infrastructure` (provider adapters, SQLite event store, git, pty, MCP team bridge,
  process supervision), `src/lib`, `src/config.ts`, `src/index.ts` (composition root,
  `createApp()`).
- `apps/web` (`@chorus/web`): React 19 + Vite, `src/features/<name>/`.
- `apps/desktop` (`@chorus/desktop`): Electron main process only; loads the web UI.

### 5.2 Event sourcing

Everything that happens in a thread or team run is an append-only event:
`{ streamId, seq, type, at, payload }` in SQLite table `events` (unique on
`streamId, seq`). State is a pure fold of events (`reduceThread`, `reduceTeamRun` in
core). Clients subscribe to a stream from a `seq`, receive a snapshot + live events, and
resume after reconnect from their last `seq` with no gaps or duplicates. Text deltas are
events too but are coalesced (at most one persisted delta event per 50 ms per message).

### 5.3 Provider port (normalized)

```ts
interface ProviderAdapter {
  readonly kind: "claude" | "codex" | "acp";
  probe(): Promise<ProviderStatus>; // installed, version, signed in, models, warnings
  usage(): Promise<UsageSnapshot | null>; // remaining quota per window when the CLI exposes it
  open(options: SessionOptions): Promise<ProviderSession>;
}
interface ProviderSession {
  readonly sessionId: string; // provider-native id, persisted for resume
  send(turn: TurnInput): AsyncIterable<ProviderEvent>;
  answerApproval(requestId: string, decision: ApprovalDecision): Promise<void>;
  interrupt(): Promise<void>;
  setModel?(model: ModelRef): Promise<void>;
  setMode?(mode: PermissionMode): Promise<void>;
  close(): Promise<void>;
}
```

`ProviderEvent` is a closed union: `message.delta`, `message.completed`,
`reasoning.delta`, `tool.started`, `tool.updated`, `tool.completed`,
`approval.requested`, `plan.updated`, `subagent.started`, `subagent.completed`,
`usage.updated`, `turn.completed` (`status: completed | interrupted | failed`),
`session.error`. Every adapter is tested by replaying recorded real transcripts
(`docs/research/fixtures/**`) and has a live smoke script.

Adapter specifics (transport, flags, quirks) are in section 5.9, filled from the live
protocol research.

### 5.4 Permission modes

`ask` (approve every write/command), `edits` (auto-approve file edits, ask for
commands), `plan` (read-only, plan only), `full` (no prompts). Mapped per adapter to the
CLI's native mode. A child agent can never exceed its parent's mode. Team reviewers are
always read-only.

### 5.5 Team engine

A team run is a stream of events folded by `reduceTeamRun`. Lifecycle:

1. **Brief**: user goal + project + options (conductor model, budget caps, approval
   gates, roster limits).
2. **Plan**: the conductor (default Claude Opus 5.5 via Claude Code; selectable, e.g.
   agy's orchestrator models) returns a `TeamPlan` (zod-validated; one repair retry on
   invalid output): tasks with `id, title, brief, dependsOn[], area, role
(implement | research | test | docs), difficulty (easy | medium | hard | hardest),
acceptance[]`, plus a chosen **topology** per task: `solo`, `best-of-n` (n workers,
   judges pick), `debate` (two proposals, a judge synthesizes), `pipeline`.
3. **Assign**: routing policy maps role x difficulty to a model ref
   (user-editable table), skips providers whose usage is above the cutoff, and spreads
   load. Assignments are events, visible and overridable before start (plan gate).
4. **Execute**: scheduler runs ready tasks (dependencies met) up to a concurrency cap.
   Each worker is a normal thread in its own worktree on branch
   `chorus/<run>/<task>`.
5. **Talk**: every team agent gets the Chorus team MCP tools: `team_post` (to all or one
   agent), `team_inbox`, `ask_agent` (blocking question to another agent, answered by a
   short side turn), `report_status`, `submit_result`. Messages are run events, shown
   live in the UI.
6. **Review**: when a worker submits, K reviewers (default 2) on providers different
   from the worker's run read-only against the diff + acceptance criteria and return a
   `ReviewVerdict` (`pass | fail`, score 0-100, issues with severity and file:line).
   Fail: issues are sent back to the same worker session; re-review; after R rounds
   (default 3) the task escalates to the user.
7. **Integrate**: passed task branches merge into `chorus/<run>/integration` in
   dependency order; conflicts spawn a resolver task; the project's check command runs;
   failures spawn a fixer task.
8. **Gate**: final summary from the conductor; the user approves to merge into the base
   branch (or open a PR), or sends feedback that re-enters planning.

Crash safety: the engine is a reducer plus effect runner; on server restart every
non-terminal run is rebuilt from events and resumes (in-flight agent turns are marked
interrupted and retried once).

### 5.6 Git

Per-thread optional worktree; diff vs base; per-turn checkpoints as hidden refs
(`refs/chorus/checkpoints/<thread>/<turn>`) for "revert to here"; commit, push, PR via
`gh` when installed.

### 5.7 Remote and devices

Opt-in bind to LAN/Tailscale; pairing via one-time code shown on the desktop yields a
device token; responsive layout + PWA manifest so a phone can install it; approvals and
team gates work from the phone.

### 5.8 UI

Sidebar (projects, threads, team runs) - main view - right panel (diff, team board,
files, terminal). Composer with provider/model/effort picker, permission-mode toggle
(Shift+Tab), `@` files and models, `/` commands, image paste, queued messages, stop.
Thread view: markdown, highlighted code, collapsible tool calls, inline approval cards,
plan/todo, subagent cards. Team view: task graph, roster with provider badges, live
agent conversation, verdict cards with scores, gates. Command palette (Ctrl+K), usage
meters, settings (providers, routing table, team defaults, appearance). Designed first
as a design system + static mockups, reviewed, then built, then checked in a real
browser.

### 5.9 Provider adapter specifics

Filled from `docs/research/*-protocol.md` (see that folder; recorded fixtures live in
`docs/research/fixtures/`).

## 6. Scope

Built (local-core): everything tagged `[local-core]` in
`docs/research/t3-feature-inventory.md` that applies to the three providers, plus team
mode, plus remote pairing and PWA, plus desktop shell. Excluded: items tagged
`[t3-cloud]` and the non-goals above.

## 7. Left to the builder

Library choices inside a layer (as long as the import rules hold), component structure,
styling details within the approved design system, test names.
