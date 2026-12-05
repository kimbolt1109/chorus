# T3 Code: user-facing feature inventory

Purpose: define the full user-facing scope of T3 Code for the Chorus project.

Source material: the 60 Markdown files under `docs/user/` (including `docs/user/README.md`) and `docs/README.md`, read from the read-only clone `t3code-src` in the session scratchpad. Citations are paths relative to T3's `docs/` folder, for example `user/composer.md`.

Method and limits:

- Documentation reading only. No T3 source was executed, no dependencies were installed, and no live model runs were made.
- Every entry states what the docs claim. Nothing here is verified against T3 code or a running app.
- The docs do not state the T3 release or version they describe.
- Inferences are labelled `ASSUMPTION` or `(inferred)`. Gaps are listed in section 9.

---

## 1. Tag legend

- `[local-core]` works on one machine with no T3 cloud service. External accounts that the user chooses (GitHub, GitLab, OpenAI, 1Password, Linear, Jira, and similar) do not change this tag. They are noted inline as "external".
- `[remote]` needs networking between devices: LAN, Tailscale, SSH, a linked environment, or a port forward.
- `[t3-cloud]` depends on T3-hosted services: the T3 Connect tunnel and relay, the hosted `app.t3.codes` web app, app-store distribution, telemetry ingest, and T3 Chat account linking.
- `[provider-specific]` is available only for some providers or behaves differently by provider. In the Git and issue sections it also covers host-specific behaviour (for example, GitHub only).
- Tags combine, for example `[remote][t3-cloud]`. The first tag is the primary one.
- ASSUMPTION: a feature that reaches the host through T3 Connect is tagged `[t3-cloud]`, even though the traffic runs between two of the user's devices.
- Status markers copied from the docs: (Labs), (beta), (alpha), (private beta), (preview), (macOS only), (Linux only).

## 2. Product model in brief

- A host (called an environment) runs the T3 server and the provider CLIs. The desktop app, the web app and the mobile app are clients (`user/README.md`).
- T3 Code is not an agent harness. It drives harnesses that are already installed: Claude Code, Codex, Grok Build, Antigravity, OpenCode, Kiro, Pi, Muse Code, fx, and ACP agents (`user/faq.md`, `user/README.md`).
- Code and prompts go from the host straight to the chosen provider, not through T3 servers (`user/README.md`, `user/faq.md`).
- A project points at a folder: a single Git repo, a multi-repo folder, or a plain folder. Threads are per task. Each thread has its own provider, model and permission mode (`user/README.md`, `user/thread-sidebar.md`).
- Device preferences (appearance, keybindings, some chat options) are saved per browser or device. Server settings (providers, threads, worktrees, source control) are saved per environment, with per-project overrides (`user/project-settings.md`).

---

## 3. Feature inventory by area

### 3.1 Threads and composer

Threads

- One thread per task. A thread runs in the project's main checkout or in a new Git worktree on its own branch, so several agents can work in parallel [local-core] (`user/README.md`, `user/thread-sidebar.md`).
- "New thread in this worktree" reuses an existing worktree [local-core] (`user/thread-sidebar.md`).
- Scratch threads need no project. They live under `~/.t3/scratch/`. "Turn into project" promotes one in place [local-core] (`user/thread-sidebar.md`, "Start without a project").
- Background start (`Ctrl+Enter` / `Cmd+Enter` in a new thread) opens a fresh draft at once. Shift-clicking several models starts one thread and worktree per model [local-core][provider-specific] (`user/thread-sidebar.md`, Git projects only).
- An idle thread can be moved to another project folder on the same machine. Recovery options appear when a worktree folder is missing [local-core] (`user/thread-sidebar.md`).
- Sidebar sections: Pinned, Active, Settled, Snoozed. Drag to reorder. Custom order syncs across devices [local-core][remote] (`user/thread-sidebar.md`).
- Settle (done for now; closes idle terminals), Snooze (presets, custom times, or indefinite; wakes early on approvals, questions, errors or new messages), and Archive (hidden; refuses new messages, including scheduled runs) [local-core] (`user/thread-sidebar.md`).
- Automatic settlement after 7 days of inactivity, or when a linked PR merges or closes. Per-thread "Never" override, and a "Keep threads with a PR" rule [local-core] (`user/thread-sidebar.md`).
- Five-second Undo toast after unpin, settle, snooze, archive or discard [local-core] (`user/thread-sidebar.md`, `user/keybindings.md`).
- Working section (beta, on by default, per device) collects running or waiting threads. "Boring sidebar" (Labs, beta) groups active threads by project [local-core] (`user/thread-sidebar.md`).
- Automatic titles, Regenerate title, and custom title instructions (global or per project) [local-core] (`user/thread-sidebar.md`, `user/text-generation.md`).
- Command palette search across threads by title, branch, PR, project and message text. Quoted text gives exact matches [local-core] (`user/thread-sidebar.md`).
- Copy reference (linked PR URL, or a thread link) and a Thread ID for scripts [local-core] (`user/thread-sidebar.md`).
- Usage-limit handling: a thread shows "Limited". Resume at reset or snooze until reset; defaults are set in Settings → Threads [local-core][provider-specific] (`user/thread-sidebar.md`).
- Thread details card: local servers started by the thread (with ports), subagents, usage limits and context window. Rows are customizable. Stopping a server works on macOS and Linux only [local-core] (`user/thread-sidebar.md`, `user/appearance.md`).
- Right panel tabs: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, Side chat. Subagents and side chats open there by default [local-core] (`user/thread-sidebar.md`).
- Side chats (`/side <question>` or `/btw <question>`) carry the parent's context. Results return with "Add to chat" or an @-mention [local-core][provider-specific] (`user/thread-sidebar.md`).
- Linked PRs: open PRs matching a thread's branch are linked automatically. Manual Link or Unlink is available [local-core] (`user/thread-sidebar.md`).
- Worktree cleanup on settle (a project action with `runOnSettle`) is in section 3.6.

Composer and messages

- The full composer feature list (attachments, mentions, slash commands, queueing, recall, stash, rewind, goals) is in section 5.

### 3.2 Providers

Shared behaviour

- Provider catalog: Codex, Claude, Grok Build, Antigravity, OpenCode, Kiro, Pi, Muse Code, fx, ACP Registry agents, and local ACP commands [local-core][provider-specific] (`user/install.md`, `user/providers-*.md`).
- Install and sign-in happen on the environment's machine, not on the client [local-core][remote] (`user/install.md`).
- Per-instance settings: Binary path, Launch arguments, Environment variables (secret values can be marked sensitive), Custom models, Refresh status [local-core] (`user/install.md`, `user/composer.md`).
- Probe timeouts for readiness checks are set by environment variables such as `T3CODE_CODEX_PROBE_TIMEOUT_MS` [local-core] (`user/install.md`).
- Update now or Update all for outdated provider CLIs. Model-catalog refresh needs provider update checks turned on in Maintenance [local-core] (`user/updating.md`, `user/install.md`).
- Providers can be enabled or disabled per project. Running turns finish; no new turns start on a disabled provider [local-core] (`user/project-settings.md`).
- Several instances of one provider can hold separate accounts, keys or endpoints [local-core][provider-specific] (`user/install.md`).
- Text generators handle titles, branch names, commit and PR text, and voice cleanup. Supported: OpenAI, Anthropic, OpenRouter, and any OpenAI-compatible endpoint (for example Ollama or LM Studio) [local-core] (external API keys) (`user/text-generation.md`).
- Product stance (not a feature): T3 has no automatic multi-account switcher, to avoid provider terms-of-service risk. Local models are not a focus; local OpenAI-compatible endpoints are used only for text generation (`user/faq.md`).

Per provider

- Codex [provider-specific]: ChatGPT sign-in through T3, or an existing `codex login`. Separate accounts by setting CODEX_HOME plus a "shadow home". Image generation, async questions, app-access approvals, MCP OAuth sign-in in the thread, a Daybreak cyber-access option, and `/feedback` (uploads logs to OpenAI). Fast and Ultrafast speeds are not available through ChatGPT sharing (`user/providers-codex.md`).
- Claude [provider-specific]: `claude auth login`. Separate accounts through CLAUDE_CONFIG_DIR. Auto-compact threshold of 100,000 to 1,000,000 tokens. Idle-compaction modes for threads above 200k tokens. Task list display through `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`. Skills come from the config dir, the project's `.claude/skills`, and plugins. MCP OAuth. Claude in Chrome through `--chrome` (direct Anthropic login only). OpenRouter through a base-URL override (`user/providers-claude.md`).
- Grok Build [provider-specific]: the former Cursor integration. Runs through the bundled Cursor SDK. Sign-in by browser or `CURSOR_API_KEY`. Needs Node.js 22.13+. No cloud agents. MCP servers come from `~/.cursor/mcp.json` (`user/providers-grok.md`, `user/cursor.md`).
- Antigravity [provider-specific]: a T3-managed ACP runtime (1.25 GiB or more of free disk; Windows x64 and ARM64 supported). Four sign-in methods: Google account, Gemini Enterprise, Gemini API key, and Agent Platform / Vertex AI. `/plan`, native `/goal`, a read-only Subagent work view, and usage through `agy usage` (1.5.22+) (`user/providers-antigravity.md`).
- OpenCode [provider-specific]: versions 1.14.19+ or 2.0.18+. 1.x has "Limited support". Managed local server, or an external server URL. `/compact`. Refresh button for config changes (`user/providers-opencode.md`).
- Kiro [provider-specific]: Kiro CLI V3. Custom agents from `~/.kiro/agents`. Steering and hooks. In Supervised mode, asks for a review of the turn's file changes (`user/providers-kiro.md`).
- Pi [provider-specific]: Pi 0.84.3+ on Node.js 22.19+. Native session resume, rollback and forks. Sign-in through `/login` in a terminal on the host. Extension dialogs render in the composer. Project skills and extensions only in trusted folders. Thinking and speed tiers (`user/providers-pi.md`).
- Muse Code [provider-specific]: disabled by default. `muse login` on the host. `META_API_KEY` can be set per instance. Forks copy context but conversation rewind is not supported. T3's MCP tools are available when reachable (`user/providers-muse.md`).
- fx [provider-specific]: fx 0.0.13+. Backends: Vercel AI Gateway, Codex, Grok, and custom OpenAI-compatible endpoints. Effort levels. MCP servers from `~/.fx/mcp.json`. No Auto-accept edits. No T3 text generation (`user/providers-fx.md`).
- ACP Registry and local ACP commands [provider-specific]: any ACP-compatible agent. Negotiates ACP v2 preview and falls back to v1. Registry agents install under `<t3-home>/tools/<agent-id>/<version>/`, with SHA-256 checks when provided. Sign-in by browser or terminal. Native session import where the agent supports it (`user/providers-acp.md`).

### 3.3 Permission modes

- Four modes per thread: Supervised, Auto-accept edits, Auto, Full access. The default for new threads is Full access. It can be changed in Settings → Threads, and projects can override it [local-core][provider-specific] (`user/permission-modes.md`). The full table is in section 6.
- A permission mode never blocks an agent's clarifying questions [local-core] (`user/permission-modes.md`).
- Administrators can cap the maximum mode with a managed policy (`maxRuntimeMode`) [local-core] (`user/managed-policy.md`).
- Git pre-push and reference-transaction hooks trigger a prompt for every push below Full access, when the built-in PR tool pushes. There is no "always allow" option [local-core] (`user/permission-modes.md`).
- A delegated subagent never exceeds its parent thread's mode [local-core] (`user/subagents.md`).

### 3.4 Subagents and delegation

- T3-delegated subagents. The agent calls `delegate_task` to start a child thread with its own composer. The child can use another provider or model, an isolated git worktree, or a linked machine [local-core][remote] (`user/subagents.md`).
- Provider-native subagents, spawned inside Claude, Codex, Grok Build, Antigravity, fx or Pi. They are read-only child cards. Their approval requests bubble up to the parent, labelled with the subagent's name [provider-specific] (`user/subagents.md`, `user/permission-modes.md`).
- Stopping a parent thread stops its delegated subagents. Active delegated work must finish or be cancelled before the parent is archived [local-core] (`user/subagents.md`).
- Subagents cannot watch PRs. The parent thread watches them instead [local-core] (`user/subagents.md`).
- `@model` mention in a prompt directs delegation to that model without changing the thread's model [local-core][provider-specific] (`user/subagents.md`, `user/composer.md`).
- Antigravity's Subagent work view and Pi's example subagent progress display [provider-specific] (`user/providers-antigravity.md`, `user/providers-pi.md`).
- Agent-facing T3 tools, which only work for agents running inside T3 threads: `delegate_task`, `create_threads`, `request_secret`, `html_render`, `preview_*`, `device_*`, `t3_worktree_handoff`, `link_pull_request`, `link_issue` [local-core] (`user/outside-agents.md`, `user/source-control.md`).

### 3.5 Workflows and automation

- Workflows (Labs): durable TypeScript scripts in `~/.t3/workflows/`. They chain agents, code steps, schedules, webhooks, issue and PR triggers, and human approvals. Each completed step is checkpointed, so a restart resumes at the same point. Saved files hot-reload [local-core] (`user/workflows.md`).
- Workflow globals `T3`, `Effect`, `Schema` and `Option` need no import [local-core] (`user/workflows.md`).
- Agent steps run in hidden regular threads that can be opened live. They support typed returns and custom workspace, runtime and interaction modes [local-core][provider-specific] (`user/workflows.md`).
- The "Needs you" queue collects human questions and approvals. Choices can require a written reason. Questions have kinds, runs have tags, and runs can point at an issue or PR subject [local-core] (`user/workflows.md`).
- Concurrency: a whole-workflow cap and named step pools (`within`) [local-core] (`user/workflows.md`).
- Triggers: interval (`every`), local time of day (`daily`), webhooks (one secret path per hook), and new-issue or new-PR triggers that poll about once a minute [local-core]. Public webhook URLs need T3 Connect [t3-cloud] (`user/workflows.md`, `user/project-settings.md`).
- Failure handling: code steps retry automatically after 5, 20 and 80 minutes. Agent steps pause for a manual resume. Cancelling stops active turns and child runs [local-core] (`user/workflows.md`).
- Runs advance only while the server that started them is online [local-core] (`user/workflows.md`).
- Workflow CLI: `t3 workflow start | list | show | resume | cancel | questions | signal | withdraw | hooks | store` [local-core] (`user/workflows.md`, `user/cli.md`).
- Scheduled tasks (Settings → Scheduled tasks): one prompt on a timer or on a webhook. Destinations: a new thread each run, one continuing thread, or one thread with a fresh session each run. Pause, run now, edit, delete, and a Deliveries log [local-core] (`user/project-settings.md`).
- Webhook tasks: placeholders from headers and body; untrusted-input wrapping; optional HMAC signature check; filters; duplicate keys and coalesce windows (10 to 3600 s, default 120 s); 60 runs per minute limit. Public URLs need T3 Connect [local-core][t3-cloud] (`user/project-settings.md`).
- Webhooks received while the environment is offline can be held for up to 24 hours. This uses T3 Connect [t3-cloud] (`user/project-settings.md`).

### 3.6 Git and source control

Hosts and accounts

- Git hosts: GitHub, GitLab, Forgejo / Gitea, Bitbucket, Azure DevOps, GitCafe, Cursor Origin, and TanStack Source (private beta, behind the `tanstack_source` feature flag) [local-core] (external accounts) (`user/source-control.md`).
- Account setup: CLI logins (`gh` 2.81.0+, `glab`, `fj` or `gt`, `az`, Origin CLI, `cafe`), tokens saved in Settings, or environment variables. A Rescan button re-checks [local-core] (`user/source-control.md`).
- Git SSH or HTTPS credentials for push and clone are separate from API tokens [local-core] (`user/source-control.md`).

Repositories and projects

- New project: creates `~/.t3/projects/<slug>` with a README, an icon, and a first commit. Can also create a private GitHub repo [local-core] (`user/source-control.md`).
- Add Project: clone from a host or from a Git or web URL. Cloning runs in the background, falls back from SSH to HTTPS, and can use `ghq`-style host folders [local-core] (`user/source-control.md`).
- Publish Repository: creates the remote, adds `origin`, and pushes [local-core] (`user/source-control.md`).
- Multi-repo projects: repos are discovered one level down, plus one level deeper inside non-repo folders. Up to 128 external folders per project per machine. `ignoreRepositories` in `t3.json` [local-core] (`user/multi-repo-projects.md`).
- Submodules are checked out when a worktree is created. Modified submodules appear as their own repos [local-core] (`user/multi-repo-projects.md`).
- Custom worktree layout (`worktreeLayout` with create and remove commands in `t3.json`). Each exact command string needs approval. Commands run with a 10-minute timeout. Agents cannot approve them and need Full access to trigger them [local-core] (`user/multi-repo-projects.md`).
- Worktree settings: location, branch prefix (default `t3/`) or an AI-chosen semantic prefix, submodule mode, sparse-checkout file, and fast checkout (macOS beta, Labs) [local-core] (`user/project-settings.md`).
- Worktree storage cleanup: triggers on inactive days, days after settle, merged PRs, or settled and archived threads. Protects uncommitted changes by default. Manual "Delete now" [local-core] (`user/project-settings.md`).
- Automatic pull fast-forwards clean default-branch checkouts that have an upstream [local-core] (`user/project-settings.md`).

Commits, PRs and review

- Commit, push and open PRs from a thread's Git actions. Commit and PR text can follow repository conventions or custom instructions [local-core][external] (`user/source-control.md`).
- Turn diffs show only that turn's own edits, commits and conflict fixes [local-core] (`user/source-control.md`).
- Pull requests page: diffs, comments, checks, commits, reviewer requests. Line comments stay local until submitted. Saved views. "Mark files viewed" syncs with GitHub [local-core] (`user/source-control.md`).
- Merge options: auto-merge (GitHub, GitLab, Azure DevOps); approve fork workflows and open revert PRs (GitHub); remove agent co-author trailers on merge (GitHub) [provider-specific] (`user/source-control.md`).
- Review guides (beta): Claude or Codex reads a PR in a read-only checkout and produces an ordered tour. Comments can be added on guide stops. "Rewrite guide" after new pushes [provider-specific] (`user/source-control.md`).
- Agent PR tools: read, open, update, comment on and merge PRs with the configured sign-in. A merge is refused if the head has moved since the last read [local-core] (`user/source-control.md`).
- PR watching: the server polls every 2 minutes and wakes the agent on failed or passed checks, new comments, conflicts, merge-queue drops, merge or close. It stops after 10 comment-only wakes in a row or 8 consecutive read failures [local-core] (`user/source-control.md`).
- GitHub stacks: "merge stack" and "rebase stack" for layered PRs [provider-specific] (`user/source-control.md`).
- Issues: browse, filter, search, comment, edit and transition issues on GitHub, GitLab, Azure DevOps, Forgejo, Linear and Jira Cloud [local-core] (external accounts) (`user/source-control.md`).
- Linear: API key, team binding per project, and new issues go to the first bound team [local-core] (`user/source-control.md`).
- Jira Cloud: site, email and API token; transitions follow the workflow; new issues are Tasks; a comment on a Jira Service Management issue is an internal note unless switched [local-core] (`user/source-control.md`).
- Link an issue to a thread. Remote issue writes need the `source-control:write` scope [local-core][remote] (`user/source-control.md`).
- PR sharing across environments (off by default). Read or read-and-act requests can route through another environment on the same account and host [remote] (`user/source-control.md`).

### 3.7 Diffs

- Diff sources: Turn changes, Uncommitted, Changes (against the base branch), and Commits (the newest 100 local commits) [local-core] (`user/diffs.md`).
- Repository picker for multi-repo projects (web and desktop) [local-core] (`user/diffs.md`, `user/multi-repo-projects.md`).
- Find in diff (`mod+f`) searches loaded files and unfolds matches [local-core] (`user/diffs.md`).
- Inline review comments on any selected line. Comments become composer chips, so several can go in one message [local-core] (`user/diffs.md`).
- Display settings: unified or split layout, colorblind palette, hide whitespace, default fold state, auto-open panels, and opening PRs and commits inside T3 [local-core] (`user/diffs.md`).
- Workspace file viewer and editor: syntax highlighting; rendered or raw Markdown, HTML, CSV and TSV; PDF previews; ZIP browsing up to 50 MB [local-core] (`user/diffs.md`, `user/composer.md`).
- Editing a file over a remote connection requires `filesystem:write` [remote] (`user/diffs.md`).
- Files outside the workspace open read-only. External HTML cannot load neighbouring scripts, styles or images [local-core] (`user/composer.md`).

### 3.8 Terminal

- Integrated terminals run on the environment's host. Scrollback persists across reconnects: 5,000 lines and 8 MiB per terminal [local-core][remote] (`user/terminal.md`).
- Shell override with `T3CODE_TERMINAL_SHELL` (an executable name or path). It changes terminals only, not agent commands or project scripts [local-core] (`user/terminal.md`).
- fish is launched with `no-query-term`. To restore it, export `fish_features` [local-core] (`user/terminal.md`).
- Project actions run in T3 terminals: setup, dev, test and cleanup scripts. They can run on worktree creation or on settle, can stop on settle, and can open a preview URL [local-core] (`user/t3-json.md`).
- Terminal scroll and terminal-switch keys are in section 4 [local-core] (`user/terminal.md`).
- Local servers started from terminals are listed as `http://localhost:<port>` in thread details. Ports can be forwarded to the user's machine (desktop) [remote] (`user/remote-access.md`, `user/thread-sidebar.md`).
- Mobile: long-press to paste or select text on iOS [local-core] (`user/terminal.md`).

### 3.9 Browser and previews

- Built-in preview browser in the right panel. Desktop tabs for a local environment run natively. Web, mobile and remote tabs stream from the host's headless Chromium (about 120 MB, one-time download) [local-core][remote] (`user/browser.md`, `user/remote-access.md`).
- Browser profiles keep separate cookie storage. A default profile can be set [local-core] (`user/browser.md`).
- Cookie import from Chrome, Safari, Firefox, Zen or Helium (desktop only). Safari import needs macOS Full Disk Access [local-core] (`user/browser-import.md`).
- Viewport presets (fill, freeform, phone and tablet, with rotation), zoom, and light or dark appearance [local-core] (`user/browser.md`).
- Element picker and region annotations. Each annotation attaches to the composer as a chip [local-core] (`user/browser.md`).
- Screen recording of tab interactions, with frame rate and optional key and mouse-press overlays [local-core] (`user/browser.md`).
- Agent browser access through `preview_*` tools: open tabs, navigate, click, type, read accessibility snapshots, take screenshots. Toggle per environment or per project [local-core] (`user/browser.md`).
- Take control: the user clicks to interact with an agent's tab, then releases it so the agent resumes [local-core] (`user/browser.md`).
- Floating preview: agent-opened tabs float over the chat by default (can be turned off) [local-core] (`user/browser.md`).
- Default browser for links and HTML files (macOS only) [local-core] (`user/default-browser.md`).
- HTML renders (visual replies): charts, diagrams, tables, collages and mockups appear inline above the reply. They are sandboxed from the T3 session. Agents check them in a headless browser first. Private-network asset loads are blocked [local-core] (`user/html-renders.md`).
- MCP Apps: interactive MCP server UIs render below their tool calls. Supported on Codex and on Claude Code 2.1.301+. T3 asks before non-read-only tool calls from an app [provider-specific] (`user/html-renders.md`).
- Remote browser tabs load locally on desktop through a preview tunnel. The tunnel can be turned off in Sharing & access or by policy [remote] (`user/remote-access.md`).

### 3.10 Remote access and devices

Connecting clients to a host

- Host plus clients: the desktop app, the web app (`app.t3.codes` or local), and the mobile app connect to a host [remote] (`user/README.md`).
- T3 Connect: sign-in, a Cloudflare tunnel and a relay, with no router port forwarding. Free accounts can link up to 3 host machines. T3 Chat Pro raises the limit to 10 and Premier to 100 [remote][t3-cloud] (`user/remote-access.md`, `user/faq.md`).
- Device approval for T3 Connect: new devices present a short code (valid 10 minutes) that an existing device approves [remote][t3-cloud] (`user/remote-access.md`).
- LAN and Tailscale pairing: one-time pairing link or QR code (`t3 pair`). A device unused for 30 days must pair again [remote] (`user/remote-access.md`).
- Tailscale HTTPS can serve the hosted web app [remote] (`user/remote-access.md`).
- Multi-route failover: a host can be reached over LAN, Tailscale, VPN, a public URL, SSH and T3 Connect. The fastest working route is used. Route order can be changed [remote] (`user/remote-access.md`).
- Load balancing for new threads across connected machines: Prefer, Normal, Less often, or Manual only [remote] (`user/remote-access.md`).
- Desktop-managed SSH hosts: T3 installs its runtime under `~/.t3/runtime` on a Linux or Apple Silicon macOS host [remote] (`user/remote-access.md`).
- Link another environment (Labs, beta). Linked agents can launch, message, delegate to and manage threads on the other machine. Links can be one-way or two-way, and expire after 30 days idle [remote] (`user/remote-access.md`).
- Read a linked machine's threads live and read-only. "Connect to interact" pairs the client for action [remote] (`user/remote-access.md`).
- Continue a thread on another machine. The conversation and the code move: unpushed commits, uncommitted edits and new files. The thread must be idle. Submodule repos are refused. Moves over 50 MB need a branch push first. Git LFS files stay on the source machine [remote] (`user/remote-access.md`).
- Desktop as remote only: the local environment can be switched off, so the app only drives remote hosts [remote] (`user/remote-access.md`).
- Scoped tokens for pairing and sessions (for example `orchestration:read`, `filesystem:write`, `terminal:operate`, `source-control:write`) [remote] (`user/remote-access.md`).
- Outside agents over MCP: Claude Code, Codex, ChatGPT or any OAuth MCP client connect to `https://<address>/mcp`. Read-only by default. Supervised to Full access tiers for launching and messaging threads. ChatGPT needs T3 Connect [remote][t3-cloud] (`user/outside-agents.md`).
- MCP Events: bots poll, stream or subscribe over HTTPS webhooks (leases up to 1 hour; 1,000 milestones buffered) [remote] (`user/outside-agents.md`).
- Host scripting: `t3 thread start | send | show | list` on the host shell, with `--wait` and `--json` [local-core] (`user/outside-agents.md`).

Sharing a thread

- Guest links (Labs): share one thread with one person through a browser, with no account needed. Links expire after 24 hours. Guest messages wait for the owner's approval. Limits: 4 files and 10 MB per message, 20 MB pending [t3-cloud][remote] (`user/guest-links.md`).

Devices (simulators, emulators, phones)

- Live iOS Simulators (needs macOS with Xcode) [local-core] (`user/devices.md`).
- Live Android Emulators (needs SDK platform-tools, the emulator, command-line tools, an AVD, and ffmpeg with libx264) [local-core] (`user/devices.md`).
- Physical Android devices over USB, or over wireless ADB [local-core] (`user/devices.md`).
- SSH device hosts: a macOS or Linux machine that runs simulators, with Node.js 22.12+ and a Test connection button [remote] (`user/devices.md`).
- Simlock device pools (alpha): leased simulators, emulators and enrolled phones from a Simlock pool. Needs Simlock 0.9.0+ [remote] (`user/devices.md`).
- Agents drive devices through `device_*` tools and the `agent-device` CLI, once "Agents can use devices" is on [local-core] (`user/devices.md`).
- Live video needs HTTPS or localhost. Plain-HTTP remote origins get still images on iOS and no video on Android [remote] (`user/devices.md`).

### 3.11 Mobile

- iOS and Android apps from the App Store and Google Play. Optional Android beta APKs [t3-cloud] (`user/install.md`).
- The phone connects to a host through T3 Connect or direct pairing [remote] (`user/install.md`, `user/remote-access.md`).
- Thread list: project filter, "Use last project" setting, and move up or down (no drag) [local-core][remote] (`user/thread-sidebar.md`).
- Offline drafts and queued messages. Uploads resume on reconnect. Drafts survive restarts and T3 Connect sign-out [remote] (`user/composer.md`).
- Long-press an assistant reply to cite it. Long-press a thumbnail to save or share media [local-core] (`user/composer.md`).
- Pull requests across environments, with cached lists and diffs for offline reading. "Work on PR" creates a worktree thread on the PR branch [remote] (`user/source-control.md`).
- Git sheet with "Other repositories" for multi-repo projects [remote] (`user/multi-repo-projects.md`).
- Device view above the composer, with tap-to-watch and interact [remote] (`user/devices.md`).
- On-device dictation (iOS 26+ or Android 12+) [local-core] (`user/voice-input.md`).
- Push notifications, Live Activities (iOS), Android Live Updates, an Agent Activity widget, and a Subscription usage widget [t3-cloud] (`user/mobile-notifications.md`, `user/usage.md`).
- Android Material You theming (Android 12+). Mobile does not follow environment themes [local-core] (`user/appearance.md`).
- Startup crash reports, plus optional crash and connection-trace reporting [t3-cloud] (`user/diagnostics.md`, `user/telemetry.md`).
- Hardware keyboard shortcuts on iPad and Android (section 4) [local-core] (`user/keybindings.md`).
- Tool-call display mode and Zen mode are per device [local-core] (`user/activity-log.md`).
- Android split screen: drag images into the composer [local-core] (`user/composer.md`).

### 3.12 Secrets

- 1Password CLI integration. A provider is configured per environment. Secret references use `op://vault/item/field`. A verify button checks each reference. Reads happen on demand, with a 45-second timeout [local-core] (external 1Password) (`user/secrets.md`).
- Headless hosts use a 1Password service account (`OP_SERVICE_ACCOUNT_TOKEN`) or a Connect server (`OP_CONNECT_HOST` with `OP_CONNECT_TOKEN`), never both [local-core][remote] (`user/secrets-1password-service-account.md`, `user/secrets-1password-connect.md`).
- Secret references are accepted in provider environment variables, source-control tokens, usage keys and device-host tokens [local-core] (`user/secrets.md`).
- Agent secret requests: `request_secret` opens a private card in the thread. The user saves the value or declines. Values stay out of chat history [local-core] (`user/secrets.md`).
- Shell-command caveat: for shell commands, the value is written to a private temporary file that the agent's commands can read for about 24 hours [local-core] (`user/secrets.md`).
- Agents inherit the server's environment. Any vault the service account or Connect token can reach is readable by agents [local-core] (`user/secrets-1password-*.md`).
- Settings → Secrets is in preview and may not appear in every build [local-core] (`user/secrets.md`).
- MCP server secrets go to T3's secret store, not to `settings.json`. `${NAME}` references read environment variables [local-core] (`user/tools.md`).

### 3.13 Usage and limits

- Usage page (`mod+u`): token counts, cache hit rate, API-equivalent cost estimates, and subscription limits [local-core][provider-specific] (`user/usage.md`).
- Usage history is read from Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi and Muse Code. Each agent must be granted usage access first [local-core][provider-specific] (`user/usage.md`).
- Retention is 92 days by default (`usageHistoryRetentionDays`). Custom data directories are honoured (CODEX_HOME, CLAUDE_CONFIG_DIR and others) [local-core] (`user/usage.md`).
- Custom prices per million tokens; model mapping that merges aliases; `usageModelFilter` include and exclude rules [local-core] (`user/usage.md`).
- Subscription limits are pooled across environments and CLIProxyAPI hubs. Reset windows are shown. Banked Codex or Claude reset credits can be spent with "Use reset" [local-core][provider-specific] (`user/usage.md`).
- `/usage-limits` shows the current model's limit snapshot in chat without running the agent [local-core][provider-specific] (`user/usage.md`).
- HTTP quota source: a GET endpoint that returns the documented JSON (accounts, windows, `usedPercent`, `resetsAt`) [local-core] (`user/usage.md`).
- Mobile Subscription usage widget for Codex and Claude quotas [remote][provider-specific] (the data path is not documented) (`user/usage.md`).
- Estimates are API-equivalent, not the subscription bill. Pure API-key accounts usually report no subscription limits [local-core] (`user/usage.md`).

### 3.14 Settings and configuration

- Scope selector: "All environments" or a single project. Inheritance: project override, then environment setting, then `t3.json`, then built-in default. The layers icon shows the chain. "Reset all" [local-core] (`user/project-settings.md`).
- Device settings (Appearance, Keybindings, Chat options, Confirmations, Voice microphone order, Notifications) are separate from server settings (Threads, Worktrees, Source control, Providers, Scheduled tasks) [local-core] (`user/README.md`, `user/project-settings.md`).
- Settings sections named in the docs: General, Chat, Appearance, Browser, Threads, Worktrees, Source control & issues, Projects, Providers, Devices, Environments, Sharing & access, Scheduled tasks, Tools, Labs, Maintenance (with Diagnostics), Voice, Secrets, SnapShots, Keybindings, Keyboard, Diffs & pull requests, Archive, About [local-core] (various).
- Files: `<t3-home>/userdata/settings.json` (reloaded on save; agent sessions pick up changes at their next start), `keybindings.json`, `themes/`, `workflows/`, `service.env`, and the managed `policy.json` [local-core] (`user/tools.md`, `user/keybindings.md`, `user/appearance.md`, `user/background-service.md`).
- `t3.json` in the repo: up to 50 project actions, default thread mode, worktree options, icon, ignored repos, worktree layout, and a `$schema` for editor support [local-core] (`user/t3-json.md`).
- Projects: pin, archive (keeps threads and settings), icons (image, emoji, or monogram) [local-core] (`user/project-settings.md`).
- Per-project MCP servers and skill hiding through `projectSettingsOverrides` [local-core] (`user/tools.md`).
- Labs flags: Workflows, Linked environments, Guest links, MCP gateway, Suggest next prompt, Boring sidebar, Fast worktree checkout (macOS beta), Simlock device hosts (alpha), Agent feedback, and Skipped runs kept [local-core] (various).
- Environments: Load balancing, Pull request sharing, Local environment toggle, and "Add route" [remote] (`user/remote-access.md`, `user/source-control.md`).

### 3.15 Keybindings and keyboard focus

- Shortcuts are edited in Settings → Keybindings. A row can be unassigned or reset to default [local-core] (`user/keybindings.md`).
- `keybindings.json` (in `<t3-home>/userdata/`): rules with `key`, `command` and an optional `when`. Script rules use `script.{id}.run`. The last matching rule wins. Invalid rules are ignored. New defaults are merged in at startup without overwriting customized commands [local-core] (`user/keybindings.md`).
- Fourteen `when` context keys are available (section 4) [local-core] (`user/keybindings.md`).
- Keyboard focus: `F6` and `Shift+F6` cycle workspace areas. Arrow keys move through threads and Settings. `F2` renames a thread. `Shift+F10` opens the thread menu [local-core] (`user/keyboard-focus.md`).
- Desktop quit confirmation: Hold (default), Direct, or Double press [local-core] (`user/keybindings.md`).

### 3.16 Notifications and activity

- Activity log: expandable tool calls with live output, exit codes, and "Open diff" links [local-core] (`user/activity-log.md`).
- Tool-call display modes: Show all (default), Hide successful, Hide all, and Zen (also hides intermediate agent messages) [local-core] (`user/activity-log.md`).
- Screen-reader announcements: Status only, Status and messages, or Everything. Reasoning text is never read [local-core] (`user/activity-log.md`).
- Screen-reader window title prefix (Working, Needs approval, Needs your input). The title is visible in the taskbar and in shared screens [local-core] (`user/activity-log.md`).
- Health notices in the sidebar: "Low on memory", "Almost out of disk space", "Machine overloaded". Hideable per device until the problem clears, for an hour, or until tomorrow. Thread warning icons stay [local-core] (`user/background-service.md`).
- Mobile push alerts when an agent finishes, fails, or needs approval or input. Ordinary alerts are muted while the app is in the foreground. Needs T3 Connect sign-in on both devices and "Publish agent activity" on the host [t3-cloud] (`user/mobile-notifications.md`, `user/telemetry.md`).
- Mobile Live Activities, Android Live Updates, and widgets [t3-cloud] (`user/mobile-notifications.md`).
- Supported active threads resume automatically after an update, crash or reboot. Threads waiting on subagents or monitors are woken and told that background work stopped. Threads waiting for approval, an answer or a secret are not resumed [local-core] (`user/updating.md`).
- Desktop OS-level notifications are not described in the user docs [unverified].

### 3.17 Voice input

- Dictation into the composer, citation comments, diff and file annotations, PR comments, and browser annotations. Start or stop with `mod+shift+d`. Maximum recording length 5 minutes. `Esc` discards [local-core] (`user/voice-input.md`).
- Dictation shortcut behaviour: Auto, Hold, or Toggle [local-core] (`user/voice-input.md`).
- Transcription destinations: Apple Speech on macOS 26+ (local, macOS only); a connected environment's host (audio discarded after use); or cloud providers (OpenAI, Grok Voice Transcribe, OpenRouter) with an API key [local-core] / [remote] / external cloud (`user/voice-input.md`).
- Local transcription models: download one, reuse Handy or Hugging Face cache files, or use an existing file. Core ML, ONNX and MLX builds are not supported. GPU or CPU selection, streaming transcription, idle unload [local-core] (`user/voice-input.md`).
- Mobile transcribes on-device by default (iOS 26+, Android 12+), or on an environment or cloud provider [local-core] (`user/voice-input.md`).
- Personal and project dictionaries (100 combined entries). Silence skipping and filler removal [local-core] (`user/voice-input.md`).
- Transcript cleanup (off by default): sends the transcript and nearby draft text, never audio, to a text model. Spoken corrections such as "scratch that" can be honoured [local-core] (external text model) (`user/voice-input.md`).
- Microphone priority list. Test microphone (10-second local loopback). Test model (raw transcription preview) [local-core] (`user/voice-input.md`).
- Browser recording needs HTTPS or localhost [remote] (`user/voice-input.md`).

### 3.18 Other

Install, service and updates

- Install the `t3` command through `install.sh` or `install.ps1` into `~/.local/bin`, or run `npx t3@latest`. Desktop app from GitHub Releases, winget, scoop, Homebrew, apt, AUR or Nix [local-core] (`user/install.md`).
- The desktop app bundles `t3`, offers Add to PATH, and `t3 app <path>` opens a folder in the running app [local-core] (`user/install.md`).
- Background service: systemd user service on Linux (needs lingering), login item on macOS, Task Scheduler on Windows. Configured through `service.env`. Commands: `t3 service install | status | restart | uninstall | protect` [local-core] (`user/background-service.md`).
- LAN listening for the service through `t3 up --lan` [remote] (`user/background-service.md`).
- Linux out-of-memory protection through `t3 service protect` (Linux only) [local-core] (`user/background-service.md`).
- Updates: one Update button for desktop, servers and providers. Stable and Nightly tracks. `t3 update` for the CLI and service [local-core] (`user/updating.md`).
- "Continue threads after restarts" is on by default. After three consecutive crash recoveries of the same turn, the thread waits for the user [local-core] (`user/updating.md`).
- Maintenance: Balanced, Performance and Battery-saver profiles; keep the host awake while agents work; Git fetch interval; provider health-check intervals [local-core] (`user/diagnostics.md`).
- Diagnostics view: live logs, traces, CPU and memory history, child-process list with stop, and OpenTelemetry export [local-core] (`user/diagnostics.md`).
- `t3 trace summary` reads rotated local trace files [local-core] (`user/diagnostics.md`).
- `t3 doctor` reports database size and reclaims space (`--dry-run`, `--fix`). A Reclaim button appears when at least 1 GiB can be freed [local-core] (`user/background-service.md`).

Telemetry and feedback

- Product usage events go to `ingest.t3.codes` under hashed IDs. Prompts and file contents are not sent. Opt-out with `T3CODE_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1`. CI environments default to off. Managed policy can disable it [t3-cloud] (`user/telemetry.md`).
- Relay connection traces (T3 Connect) carry timings, request paths and IDs. They are disabled by the same opt-outs or by `T3CODE_OTEL_SDK_DISABLED` [t3-cloud] (`user/telemetry.md`).
- Agent feedback (Labs): Off (default), When I ask, or Automatic. Each report shows its exact payload on an approval card. The conversation is attached only if the user opts in (up to 16 KB). Paths and secrets are scrubbed. `t3 feedback list` shows local reports. The destination is not named in the docs [t3-cloud (inferred)] (`user/telemetry.md`).
- Publish agent activity: sends project and thread titles, model names and turn status to the T3 Connect relay for mobile alerts [t3-cloud] (`user/telemetry.md`).
- Triage: "Triage an issue" in the command palette, or `npx t3 triage`. An agent (Claude Code, Codex, or standalone Antigravity) investigates, asks before fixing, and drafts an issue [local-core][provider-specific] (`user/triage.md`).

Onboarding and migration

- Welcome page: detects installed agents, offers install and sign-in shortcuts, pairs a phone, and imports projects and conversations from Claude Code, Codex and Pi session folders (conversations active in the last 30 days; first prompt plus up to 200 recent messages) [local-core] (`user/welcome-page.md`).
- V1 to V2 migration: copies `state.sqlite` to `statev2.sqlite`. Threads, messages and metadata carry over. Live sessions, checkpoints, approvals and tool history do not [local-core] (`user/thread-migration.md`).
- Portable handoffs: conversation context carries over on provider switches, after a restart, and on forks. The history budget defaults to 16,000 tokens (`T3CODE_CONTEXT_HANDOFF_TOKEN_CAP`) [local-core][provider-specific] (`user/portable-handoffs.md`).
- Question attachments: files and images can be attached to an answer to an agent's question. Up to 100 files per answer set [local-core] (`user/question-attachments.md`).

Policy and admin

- Managed policy: a JSON file, an MDM profile, or Windows GPO or registry values. Locks settings, caps the permission mode, restricts clients and providers, and can disable T3 Connect, webhook tasks, cookie import, the preview tunnel, worktree layout commands, telemetry, or update channels [local-core] (`user/managed-policy.md`).
- `t3` CLI reference: running and connecting, service, threads, workflows, environments, auth, themes, policy, doctor, browser setup, traces, triage and feedback [local-core] (`user/cli.md`).

Appearance and themes

- Built-in themes. Light, dark, or system. Different themes can be paired with each mode. Theme picker shortcut [local-core] (`user/appearance.md`).
- Custom themes: palette editor, import of T3 or VS Code themes (VS Code syntax colours are used too), JSON export, and custom CSS with external loads blocked [local-core] (`user/appearance.md`).
- Environment themes: published from the server's `themes/` folder and applied to web and desktop clients. `t3 theme set | clear | show`. An agent in Full access on the same host can publish one [local-core] (`user/appearance.md`).
- Background image for the conversation area (up to 16 MB) [local-core] (`user/appearance.md`).
- LaTeX math rendering in messages and Markdown previews (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`, math fences) [local-core] (`user/appearance.md`).
- Panel animation duration (0 to 400 ms), with OS reduced motion respected [local-core] (`user/appearance.md`).

Tools and MCP

- MCP servers in `settings.json` under `mcpServers`: a command or a URL, headers, an OAuth client, `${NAME}` references, and an `enabled` switch [local-core][provider-specific]. Loaded by Claude, Codex, Grok Build, OpenCode and ACP agents. Muse Code and Pi are not supported (`user/tools.md`).
- "Found in your agents": copies MCP servers from the Claude, Codex, Grok Build, Kiro, Antigravity and fx configs into T3's list. T3 never edits those files [local-core] (`user/tools.md`).
- MCP gateway (Labs): T3 performs OAuth sign-in itself and gives agents access through T3 [local-core] (`user/tools.md`).
- Skill hiding with `disabledSkills`. Applied only by Claude, Codex and OpenCode [provider-specific] (`user/tools.md`).
- Agents can add MCP servers on request. A private card collects the keys [local-core] (`user/tools.md`).

Prompt links and sharing

- Prompt links (`app.t3.codes/new?prompt=…`, with optional `repo`, `provider`, `model` and `pr` parameters) open a prefilled draft. They never send or change permissions [t3-cloud] (`user/prompt-links.md`).
- Thread links (`app.t3.codes/threads/<environment>/<thread>`) open in desktop, web or mobile. Only someone connected to the host can view the thread [t3-cloud] (`user/prompt-links.md`).

Licensing

- Open-source license viewer in Settings → About [local-core] (`user/open-source-licenses.md`).
- Source code under the MIT License. Trademarks, names and logos are excluded [local-core] (`user/faq.md`).

---

## 4. Keyboard shortcuts

`mod` means Cmd on macOS and Ctrl on Windows and Linux (`user/keybindings.md`).

### 4.1 Table A: from `user/keybindings.md`

| # | Action | Default | Command ID (if documented) | Notes |
|---|---|---|---|---|
| 1 | Start or finish dictation | `mod+shift+d` | not stated | `Esc` discards (`user/voice-input.md`) |
| 2 | Opposite queue / steer action | `mod+Enter` | not stated | Uses the non-default follow-up behaviour while a turn runs |
| 3 | Start thread in background | `mod+Alt+Enter` | not stated | `mod+Enter` also works in a new thread; a fresh draft opens at once |
| 4 | Send first queued message | `mod+Shift+Enter` | `thread.steerQueuedMessage` | Steers if a turn runs; starts a turn if stopped (`user/composer.md`) |
| 5 | Pick model | `mod+shift+m` | not stated | `mod+shift+up` / `mod+shift+down` switch provider inside the picker |
| 6 | Pick host / environment | `mod+shift+h` | "Composer: Cycle Host" (bindable) | Binding the command steps without a menu |
| 7 | Pick effort | `mod+shift+e` | "Increase/Decrease Effort" (bindable) | Binding these steps without a menu |
| 8 | Pick permissions | `mod+shift+a` | not stated | |
| 9 | Pick workspace mode | `mod+shift+x` | not stated | `mod+shift+l` reuses the previous worktree directly |
| 10 | Pick Git branch | `mod+shift+g` | not stated | |
| 11 | Copy PR URL (or thread chip link if no PR is open) | `mod+shift+c` | "Copy Link or Thread" | |
| 12 | Copy PR number | `mod+shift+k` | "Copy Number" | |
| 13 | Find in current thread | `mod+f` (outside terminals and previews) | `chat.find` | `Enter` / `Shift+Enter` step through matches; `Esc` closes |
| 14 | Find in a diff or PR Code tab | `mod+f` | not configurable | Very large uncommitted diffs search only loaded files |
| 15 | Find on a page in a desktop browser tab | `mod+f` | `preview.find` | Not in web clients or streamed tabs; if the page takes `mod+f`, use the browser's menu |
| 16 | Open first nine visible threads (iPad) | `Cmd+1` to `Cmd+9` | not stated | Hardware keyboard on iPad |
| 17 | Command palette (iPad) | `Cmd+K` | not stated | Prefix `>` to show actions only |
| 18 | Cycle host on a new thread (iPad) | `Cmd+Shift+H` | not stated | |
| 19 | Send / newline / opposite follow-up (iPad) | `Return` / `Shift+Return` / `Cmd+Return` | not stated | Android uses `Ctrl` in place of `Cmd`; the on-screen Return always inserts a newline |
| 20 | Stop running turn | unbound | `thread.stop` | |
| 21 | Regenerate focused thread's title | unbound | `thread.regenerateTitle` | |
| 22 | Undo recent sidebar action | `mod+z` | `thread.undo` | Covers unpin, settle, snooze, archive and discard within 5 seconds, including consecutive actions of the same kind |
| 23 | Navigate back | `mod+[` | `navigation.back` | |
| 24 | Navigate forward | `mod+]` | `navigation.forward` | |
| 25 | New thread with your defaults | `mod+alt+n` | `chat.new` | Also `chat.newLocal` and `chat.newWithoutProject` |
| 26 | Close focused terminal, or selected right-panel tabs (desktop) | `mod+w` | `terminal.close`, `rightPanel.close` | Web browsers take `mod+w`; a suggested rebinding is `alt+w` |
| 27 | Reopen last closed panel tab | `mod+shift+t` | not stated | Reopens files, diffs, PRs, browsers, devices; browser tabs reopen as fresh sessions |
| 28 | Toggle sidebar | not stated | `sidebar.toggle` | Ignores `Ctrl+B` inside terminals so tmux keeps its prefix; `Cmd+B` still works on macOS. Default key inferred (unverified) |
| 29 | Jump to thread 1 to 9 | `mod+1` to `mod+9` | not stated | Default condition is `isDesktop`; remove the condition in Settings to use it on web |
| 30 | Quit the desktop app | `Cmd+Q` / `Ctrl+Q` | not stated | Default Hold mode: hold 1.2 s, or press twice within 500 ms. Settings → General → Confirmations → Quit shortcut can set Direct or Double press. The application menu quits at once |
| 31 | Model picker navigation | `Left` / `Shift+Tab` | not stated | Moves to provider list. `Right` returns to search or effort. `Up`, `Down`, `Enter` select |

### 4.2 Table B: shortcuts documented in other files

| Action | Default | Source |
|---|---|---|
| Stash draft, or restore the stash in an empty composer | `Cmd+S` / `Ctrl+S` | `user/composer.md` (Prompt stash) |
| Recall earlier prompts (empty composer) | `ArrowUp` (older), `ArrowDown` (newer) | `user/composer.md` (Recall) |
| Edit the most recently queued message | `Option+Up` / `Alt+Up` at the start of the composer (`thread.editQueuedMessage`) | `user/composer.md` (Send while working) |
| Accept or dismiss suggested next prompt | `Tab` / `Escape` | `user/composer.md` (Suggested next prompt) |
| Paste inline (skip the large-paste attachment) | `Cmd+Shift+V` / `Ctrl+Shift+V` | `user/composer.md` (Limits) |
| Newline in the composer | `Shift+Enter` (always) | `user/composer.md`; `user/keybindings.md` |
| Send-on-Enter behaviour | `Enter` sends, or `mod+Enter` if configured | Settings → Chat → Send shortcut (`user/keybindings.md`) |
| In lists and quotes: continue or exit; indent or outdent | `Shift+Enter`; `Tab` / `Shift+Tab` | `user/composer.md` (Formatting) |
| In code blocks: keep indentation; indent selection; exit | `Enter`; `Tab` / `Shift+Tab`; closing fence then `Enter` (or two blank lines) | `user/composer.md` (Formatting) |
| Start or stop dictation (also Esc to discard) | `mod+shift+d` | `user/voice-input.md` |
| Command palette | `Cmd/Ctrl+K` | `user/thread-sidebar.md`, `user/source-control.md`, `user/outside-agents.md` |
| Open the Usage page | `mod+u` (outside terminals) | `user/usage.md` |
| In Usage: cost, tokens, limits | `C`, `T`, `L` | `user/usage.md` |
| In Usage: time ranges | `mod+shift+1` (24 h), `2` (7 d), `3` (30 d), `4` (90 d) | `user/usage.md` |
| In Usage: back | `Esc` | `user/usage.md` |
| Pin highlighted project | `mod+shift+p` | `user/project-settings.md` |
| Theme picker | `Cmd+Option+A` / `Ctrl+Alt+A` | `user/appearance.md` |
| Cycle System / Light / Dark | `Cmd+Option+Shift+A` / `Ctrl+Alt+Shift+A` | `user/appearance.md` |
| Open subagent, side chat or linked thread in main view | `Cmd/Ctrl`-click or middle-click | `user/thread-sidebar.md`, `user/subagents.md` |
| Start thread in the current project (the "New thread" control) | `Shift`-click | `user/thread-sidebar.md` |
| Select several models for a multi-model run | `Shift`-click in the model picker | `user/thread-sidebar.md` |
| Drag to settle a contiguous range | press and drag from a Settle, Un-settle, or Wake button; `Esc` cancels | `user/thread-sidebar.md` |
| Drag-close several GitHub PRs | hold `Shift` in the PR list; `Esc` cancels | `user/source-control.md` |
| Terminal: scroll one page | `Shift+PageUp` / `Shift+PageDown` (all platforms) | `user/terminal.md` |
| Terminal: jump to start or latest output | `Cmd+Shift+Home` / `Cmd+Shift+End` (macOS); `Ctrl+Shift+Home` / `Ctrl+Shift+End` (Windows, Linux) | `user/terminal.md` |
| Terminal: select all retained output | `Cmd+A` (macOS); `Ctrl+Shift+A` (Windows, Linux; `Ctrl+A` stays shell home) | `user/terminal.md` |
| Terminal: next / previous terminal | `Cmd+Shift+]` / `Cmd+Shift+[` (macOS); `Ctrl+Alt+]` / `Ctrl+Alt+[` (Windows, Linux) | `user/terminal.md` |
| Cycle workspace areas | `F6` / `Shift+F6`; in a web browser use `mod+F6` / `mod+Shift+F6` | `user/keyboard-focus.md` |
| Sidebar: move, open, collapse or expand, rename, open menu | `Up` / `Down`; `Enter`; `Left` / `Right`; `F2`; `Shift+F10` or the Context Menu key | `user/keyboard-focus.md` |
| SnapShot capture of a desktop window | both `Shift` keys together (macOS, Windows default; customizable) | `user/snap-shot.md` |
| Desktop browser tab: find | `mod+f` (`preview.find`) | `user/browser.md` |

### 4.3 `when` context keys for `keybindings.json`

`terminalFocus`, `terminalOpen`, `previewFocus`, `previewOpen`, `rightPanelOpen`, `modelPickerOpen`, `usagePageOpen`, `composerFocus`, `draftThreadRoute`, `turnRunning`, `composerEmpty`, `editableFocus`, `isWeb`, `isDesktop`. Unknown keys evaluate to `false`. Operators: `!`, `&&`, `||`, parentheses (`user/keybindings.md`).

---

## 5. Composer feature list (`user/composer.md`)

### 5.1 Input and formatting

- Message limit: 120,000 characters. Quoted text and comments count toward it.
- Large paste: 32 KiB or more (or any paste that would exceed the limit) becomes a text-file attachment. Inline paste uses `Cmd/Ctrl+Shift+V`.
- Live Markdown: formatting renders as you type, and raw markers appear when the cursor enters styled text. The agent receives the exact Markdown.
- Formatting triggers: `- `, `1. `, `- [ ] `, `> `, `# `, `---`, and a fenced code block.
- Settings → Chat → Rich text composer turns off live styling, list continuation and nesting, and wrapping of selected text.
- Send shortcut: `Enter` sends, or `mod+Enter` if configured. `Shift+Enter` always adds a newline.
- Recall earlier prompts with `ArrowUp` in an empty composer (web and desktop). Recall restores mentions too. Editing a recalled prompt makes it a normal draft.
- Remembered defaults for provider, model and options. A project's model overrides them. Unset reasoning or service tier uses the provider default.
- Custom models per provider instance (Settings → Providers → Models; not for Antigravity). Built-in model names can be renamed through `providerInstances.<id>.config.customModels` in `settings.json`.

### 5.2 Attachments and media

| Item | Limit or behaviour |
|---|---|
| Files per message | 100 |
| Images | 10 MiB each, 80 MiB total per message. HEIC/HEIF converted to JPEG. Oversized photos resized |
| Other files, including video | 50 MiB each (environment limits also apply). Video passes a file path. Antigravity sends supported video natively to Gemini |
| Folder (desktop, local environment) | Adds the folder path. Nothing is uploaded and there is no size limit |
| Upload timing | Files upload to the environment's machine as soon as attached. All uploads must finish before sending |
| Mobile | Pick files, share from the system share sheet, or drag images in Android split screen |
| Stash uploads | Expire after 24 hours. Stashes with uploads restore only in their original environment |
| Question answers | Up to 100 files per answer set (`user/question-attachments.md`) |
| Guest messages | 4 files and 10 MB per message; 20 MB pending in total (`user/guest-links.md`) |

- Preview any file chip: syntax-highlighted code and JSON; rendered or raw Markdown, HTML, CSV and TSV; audio playback; ZIP folder browsing up to 50 MB. Large text files are truncated.
- Password-protected files: web and desktop can unlock PDF, ZIP, Office and OpenDocument. Mobile unlocks ZIP (iOS) and PDF (Android). DRM ebooks need a compatible reader.
- Images show a thumbnail shelf above the composer. Videos and links can be previewed. Right-click (desktop, web) or long-press (mobile) to save or copy a path.
- File links point at the file on the environment's machine. Moving or deleting the original breaks the preview.
- Files outside the workspace open read-only.
- HTML and PDF files open rendered on web and desktop (HTML sandboxed). Mobile opens PDFs in the native viewer.

### 5.3 Context references

- Chips: files, terminal excerpts, diff and file review comments, preview annotations, PRs, threads and projects. Click a chip to inspect or open its source. Chips survive copy-paste and stashing.
- `#` PR picker (web and desktop): lists recent PRs in the current repo, linked PRs first. Digits match by number, words search by text.
- `@` thread reference: same-server threads, or threads on a linked machine when Linked environments is enabled. Drag a thread from the sidebar or paste a thread link. The prompt carries only a reference. A thread from an unlinked environment is attached as a snapshot transcript file.
- `@` project reference: inserts the project's folder path. Projects on the thread's machine appear even outside the current workspace. The thread's workspace does not change, and file-access permissions still apply.
- `@` model reference (for example `@opus` or `@opus:opencode`): names a model in the prompt, for example for delegation, without changing the thread's model.
- Quote an assistant reply: select text in an assistant message or an expanded proposed plan and click "Cite in composer". Add a comment with the pencil on the chip. Mobile: long-press, select, Cite.
- Inline review comments from the diff and the workspace file viewer also become chips (`user/diffs.md`).

### 5.4 Slash commands and skills

Rules: a provider command must start the message. T3 commands and `$` skills work on any line. Skills also appear in the `/` menu unless Settings → Chat → "Show skills in slash menu" is off.

| Command | What it does | Source |
|---|---|---|
| `/compact` | Reduces context where the provider supports it (Claude, OpenCode, Kiro, Antigravity named) | `user/composer.md`, provider docs |
| `/clear` | Starts a fresh provider session in the same thread; earlier messages stay above a "New session" divider | `user/composer.md`; Antigravity also documents it |
| `/model` | T3 command for model selection | `user/composer.md` |
| `/goal <criteria>` | Keeps the agent working across turns until the criteria are met. See 5.6 | `user/composer.md` |
| `/side <question>` or `/btw <question>` | Starts a side chat that inherits the thread's context | `user/thread-sidebar.md` |
| `/usage-limits` | Shows the current model's limit snapshot without running the agent | `user/usage.md` |
| `/feedback <description>` | Codex: uploads the conversation and logs to OpenAI | `user/providers-codex.md` |
| `/plan` | Antigravity: planning mode | `user/providers-antigravity.md` |
| `/logout` | Antigravity: stops sessions and removes the saved login (keeps history) | `user/providers-antigravity.md` |
| `/context` | Named in composer.md as a slash command that waits for the turn to finish; its behaviour is not described (unverified) | `user/composer.md` |

- Slash commands wait for the current turn to finish rather than steering into it. `/goal` is the exception.
- After adding or changing skills, plugins or MCP servers, run "Restart agent session" from the command palette.
- Agent slash commands from ACP agents appear under "Provider" in the `/` menu (`user/providers-acp.md`).
- `$` opens the skills menu for the selected environment and provider. Muse Code's skills do not appear in it (`user/providers-muse.md`).

### 5.5 Follow-ups while the agent works

- Default follow-up behaviour per client: Queue (held on the server for the next turn) or Steer (injected into the running turn, where the provider supports it).
- Opposite action: `mod+Enter` uses the non-default behaviour. Send first queued: `mod+Shift+Enter`. Edit most recent queued: `Alt+Up` / `Option+Up`.
- Queued messages appear at the end of the thread (web and desktop) or above the composer (mobile). Each can be sent now (steers a running turn, or moves a slash command to the front), edited (keeps the draft), or removed.
- On stop or server restart, queued messages pause in order. "Resume" in an empty composer continues them. Where the provider supports native continuation, Resume does not send a new prompt.
- Mobile keeps drafts and queued messages offline. They survive restarts and T3 Connect sign-out.

### 5.6 Goals

- Supported on Codex, Claude, and OpenCode 2.2.5+. Antigravity supports `/goal <objective>` when its runtime does.
- `/goal` shows the current goal. `/goal clear` removes it. Codex and OpenCode also support `/goal pause` and `/goal resume`. Stopping pauses the goal on those two providers.
- On Claude, stopping ends the current turn but keeps the goal active for the next message.
- Sending a new goal or `/goal resume` while working interrupts the turn unless the message is queued. `/goal clear` and `/goal pause` interrupt only when the agent is actively pursuing the goal.
- Antigravity: `pause`, `resume` and `clear` are not supported. Stop, then tell the agent to stop pursuing the goal.

### 5.7 Editing, rewinding and suggestions

- "Edit from here" (web and desktop) rewinds the thread to before a sent message and returns it to the composer. Two modes: keep changes (rewinds the conversation only), or "Revert files too" (restores workspace files to the checkpoint before that message). The second mode is for worktree threads only, and only when no other thread or active session shares the directory. Rewinding needs provider support, and it cannot undo external actions or a provider's separate memory.
- Suggested next prompt (Labs): after a Claude or Codex turn, a predicted next message appears in the empty composer. Tab accepts, Escape dismisses. Each suggestion costs one cached request. Claude skips the first turn and near usage limits. Codex needs CLI 0.165+.

### 5.8 Stash

- `Cmd+S` / `Ctrl+S` stashes the draft and its attachments (wait for uploads first). The same key in an empty composer restores the stash, or opens the stash menu when there are several.
- Up to 100 stashes in browser storage. Stashes are never deleted automatically.

### 5.9 Voice

- `mod+shift+d` dictates into the composer. Details in 3.17.

---

## 6. Permission modes (`user/permission-modes.md`)

Set per thread from the composer (`mod+shift+a`, or the model picker's Permissions menu). The default for new threads is Full access. It is set in Settings → Threads → New threads → Permissions. Projects can override it. Managed policy can cap it.

### 6.1 The four modes

| UI name | Managed-policy ID (`user/managed-policy.md`) | Runs without asking | Still asks |
|---|---|---|---|
| Supervised | `approval-required` (mapping inferred) | Reads and searches (fx, Pi and ACP reads proceed) | Commands and file changes |
| Auto-accept edits | `auto-accept-edits` | File edits (Pi: verified workspace edits by its built-in edit and write tools; ACP: edits inside the thread's folders) | Commands and other actions |
| Auto | `auto` | Routine actions, as judged by the provider's automatic review | Risky actions the review leaves open |
| Full access | `full-access` | Commands and edits | Provider's own settings can still require approval (see 6.2); Git pre-push hooks no longer prompt in this mode |

Other points from the doc:

- Clarifying questions are never blocked by any mode.
- Subagent approval requests appear in the parent conversation with the subagent's name.
- Git push hooks (`pre-push`, `reference-transaction`, `hook.<name>.command`): when an agent below Full access pushes through T3's built-in PR tool, T3 prompts every time, naming the branch and the hook files or commands. Declining cancels. There is no always-allow. Plan mode also prompts. Providers that cannot show this prompt push without running hooks and tell the agent.
- Direct shell commands (`git push`, `gh pr create`) follow the provider's normal command-approval rules.
- Delegated subagents never exceed the parent's mode. Guest messages run in the thread's current mode after the owner's approval. Linked-environment agents below Full access can only modify threads they started and skip project setup scripts.
- Agents below Full access do not run agent-initiated worktree setup scripts (`runOnWorktreeCreate`). Agents cannot approve `worktreeLayout` commands and need Full access to trigger them.

### 6.2 Provider support matrix (from the provider docs and `user/permission-modes.md`)

"Not called out" means the docs do not state the behaviour for that mode.

| Provider | Supervised | Auto-accept edits | Auto | Full access | Notes |
|---|---|---|---|---|---|
| Codex | yes | not called out | yes | yes | Full access skips dangerous-command prompts. Managed network restrictions can still prompt |
| Claude | yes | not called out | yes (Claude's native auto mode; off if `disableAutoMode` is set) | yes | Claude's own settings can still require approval or block dangerous removals. A typed reply while an approval is pending declines it with feedback |
| Grok Build | yes (SDK sandbox on) | cannot start on Windows | yes (on Windows, no filesystem isolation when the SDK Auto-review is on) | yes (SDK sandbox off) | No filesystem sandbox on Windows |
| Antigravity | yes | not called out | yes, account-dependent; falls back to Supervised | yes, but native approval prompts may still appear | |
| fx | yes (reads proceed) | not supported; falls back to Supervised | yes | yes (fx 0.0.14+) | fx does not forward subagent prompts, so use Auto or Full access |
| OpenCode | yes | not called out | falls back to asking (like Supervised) | follows the mode (not detailed) | Reading `.env` or `.env.local` asks in restricted modes; `.env.example` is allowed |
| Pi | yes (asks for commands, edits and extension tools) | yes, for verified workspace edits only | not supported; behaves as Supervised | yes | Permissions govern Pi tool calls; this is not an OS sandbox |
| Kiro | yes (asks to review turn file changes at the end) | not supported; falls back to Supervised | not supported; falls back to Supervised | yes (Autopilot on) | |
| Muse Code | yes | not supported; falls back to Supervised | not supported; falls back to Supervised | yes | |
| ACP Registry agents | approvals shown in chat | auto-approves edits inside the thread's folders; asks for the rest | auto-approves | auto-approves | Reads and searches never wait for approval. T3 answers each request by the selected mode |

---

## 7. Windows 11 notes

Only items the docs state explicitly. Anything not listed here is unverified for Windows.

- Install: `irm https://t3.codes/install.ps1 | iex` installs the `t3` command to `~/.local/bin`. The desktop app comes from `winget install T3Tools.T3Code` or `scoop install extras/t3code` (`user/install.md`).
- The desktop app's Settings → About → t3 command offers Add to PATH (`user/install.md`).
- WSL: choose a WSL distro in Settings → Sharing & access to run agents and projects inside WSL. Provider CLIs must be installed inside that distro. Claude in Chrome is not supported on WSL (`user/install.md`, `user/providers-claude.md`).
- Terminal shell: `T3CODE_TERMINAL_SHELL` can point at Git Bash, for example `C:\Program Files\Git\bin\bash.exe`. Use `bin\bash.exe`, not `git-bash.exe`. Restart T3 after setting it (`user/terminal.md`).
- Background service: runs windowless through Task Scheduler (task name `t3code-<domain>-<user>`), auto-restarts on exit, and runs only while the user is signed in. Lock the screen instead of signing out for unattended use (`user/background-service.md`).
- Managed policy: file at `C:\Program Files\T3Code\policy.json`, or the registry value `Policy` (REG_SZ) under `HKLM\SOFTWARE\Policies\T3Tools\T3Code`. GPO templates are generated with `t3 policy templates` (`user/managed-policy.md`).
- Browser import: Firefox, Zen and Helium profiles only, with standard encryption. Other Chromium browsers use app-bound encryption and cannot be imported (`user/browser-import.md`).
- SnapShots: supported on Windows with no extra permissions. Default shortcut: both Shift keys together (`user/snap-shot.md`).
- Grok Build: the Cursor SDK has no filesystem sandbox on Windows. Auto and Supervised run without filesystem isolation when the SDK Auto-review is on. Auto-accept edits cannot start on Windows (`user/providers-grok.md`).
- Antigravity: managed runtime supports Windows x64 and ARM64 (`user/providers-antigravity.md`).
- Kiro: Windows install with `irm 'https://cli.kiro.dev/install.ps1' | iex` (`user/providers-kiro.md`).
- Keyboard: `mod` is `Ctrl`. Quit is `Ctrl+Q` in Hold mode by default. Terminal scroll and terminal-switch keys are the Windows and Linux rows in section 4.2 (`user/keybindings.md`, `user/terminal.md`).
- Telemetry opt-out on Windows is set as a user environment variable (`user/telemetry.md`).

Not on Windows, or not stated for Windows:

- Devices: iOS Simulators need macOS and Xcode (`user/devices.md`). Android Emulator setup is described generically. The docs say to set `ANDROID_HOME` for custom SDK paths. Windows-specific steps are not described.
- Desktop-managed SSH hosts: runtime deployment is documented only for Linux and Apple Silicon macOS hosts (`user/remote-access.md`). Windows hosts are not listed (unverified whether they are unsupported).
- Stop-server button in thread details: macOS and Linux only (`user/thread-sidebar.md`).
- Default browser for links and HTML files: macOS only (`user/default-browser.md`).
- Apple Speech dictation: macOS 26+ only. The local transcription model path is not restricted by OS in the doc (`user/voice-input.md`).
- Linux out-of-memory protection: Linux only (`user/background-service.md`).
- Tailscale operator permission: Linux only (`user/remote-access.md`).

---

## 8. Scope notes for Chorus (inference, not T3 documentation)

ASSUMPTION: these notes are for Chorus planning. They are not claims about how T3 works internally.

- Closest documented overlap with Chorus's model: per-thread provider and model choice; a worktree per thread for isolation; `delegate_task` to another provider inside an isolated worktree; permission modes; turn diffs; PR watching; usage tracking across providers (sections 3.1, 3.4, 3.6, 3.13).
- Cross-provider review is not a documented T3 feature. Review guides require Codex or Claude, not any other provider (`user/source-control.md`, `user/text-generation.md`, "Limitations").
- Features that depend on T3 Connect, the hosted web app, app stores, or telemetry: guest links, mobile push, prompt links, public webhook URLs, the ChatGPT MCP path, and telemetry. A local-first Chorus would have to add these on purpose.
- Labs, beta, alpha and private-beta features: workflows, linked environments, Boring sidebar, Working section, review guides, guest links, Simlock device hosts, the MCP gateway, TanStack Source, Suggest next prompt, agent feedback. Treat them as unstable reference points.
- T3 has no automatic account switching. Multiple accounts are separate provider instances (`user/faq.md`).
- Integration style differs by provider as documented: Grok Build runs through the Cursor SDK (`user/providers-grok.md`); Antigravity and ACP agents use ACP (`user/providers-antigravity.md`, `user/providers-acp.md`); the other providers are driven through their CLI or runtime (`user/install.md`). The protocol details are not in the user docs. They would be in T3's internal docs or source, which were out of scope for this reading.

---

## 9. Unverified items and gaps in the docs

- Everything above reflects the docs as written. Nothing was checked against T3 source code or a running app. No live runs were made.
- The T3 release or version the docs describe is not stated.
- Desktop OS notifications are not described in the user docs.
- The destination of agent feedback reports is not named. The tag `[t3-cloud (inferred)]` is an inference.
- The data path for the mobile Subscription usage widget is not described.
- The default key for `sidebar.toggle` is not stated. Its default is inferred from a note in `user/keybindings.md`.
- The `/context` slash command's behaviour is not described.
- The default follow-up behaviour (Queue or Steer) is not stated.
- Auto-accept edits support for Codex, Claude, Antigravity and OpenCode is not called out.
- The mapping from UI mode names to managed-policy IDs (`approval-required` to Supervised) is inferred.
- "Plan mode" is mentioned in `user/permission-modes.md` but not defined in the user docs.
- `tanstack_source` is documented as private beta. Its behaviour is not verified.
- Windows support for desktop-managed SSH host runtimes is not stated.
- The initial Windows default shell for terminals is not stated.
- The `docs/user/images/` folder was not read. Only the Markdown files were in scope.
