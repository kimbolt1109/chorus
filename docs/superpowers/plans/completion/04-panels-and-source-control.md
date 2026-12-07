# Stream 04: Right Panel Expansion & Source Control (Local Preview, PR Detail, Diff Comments & Scopes, Workspace File Editor)

**Scope:** Expand the right panel to `Diff`, `Files`, `Pull request`, `Preview`, and `Terminal`; add additional diff scopes (`uncommitted`, `changes`, `commit`) and inline diff/file review comments sent back to the thread composer; add a permission-checked workspace file editor + rich Markdown/HTML/CSV preview; add a Pull Request detail panel via `gh`; and add a localhost-only Preview panel with viewport presets, zoom, and annotations sent back to the thread.
**Depends on:** Stream 03
**SQLite migrations:** None (paired device permissions live in existing `kv["auth.devices"]` JSON with safe defaults)

---

## Existing Files to Read First

- **Core:**
  - `packages/core/src/protocol/rpc.ts`
- **Server:**
  - `apps/server/src/domain/auth/authPort.ts`
  - `apps/server/src/domain/auth/authService.ts`
  - `apps/server/src/api/wsSession.ts`
  - `apps/server/src/api/rpcRouter.ts`
  - `apps/server/src/api/httpServer.ts`
  - `apps/server/src/infrastructure/files/workspaceFiles.ts`
  - `apps/server/src/domain/projects/projectPorts.ts`
  - `apps/server/src/domain/projects/projectService.ts`
  - `apps/server/src/domain/git/workspaceGit.ts`
  - `apps/server/src/infrastructure/git/gitWorkspace.ts`
  - `apps/server/src/infrastructure/git-snapshots/gitDiffs.ts`
  - `apps/server/src/infrastructure/github/githubCli.ts`
  - `apps/server/src/domain/threads/threadGitActions.ts`
  - `apps/server/src/index.ts`
- **Web:**
  - `apps/web/src/features/panel/Panel.tsx`
  - `apps/web/src/features/panel/Panel.css`
  - `apps/web/src/features/panel/DiffTab.tsx`
  - `apps/web/src/features/panel/FilesTab.tsx`
  - `apps/web/src/features/panel/GitActionsBar.tsx`
  - `apps/web/src/ui/display/Diff.tsx`
  - `apps/web/src/features/thread/Composer.tsx`
  - `apps/web/src/features/settings/PairingSection.tsx`

---

## Part A: `@chorus/core` Contract Changes

### A.1 `packages/core/src/protocol/rpc.ts`

1. **Device write permission scope (backward-compatible default):**
   Extend `DeviceSchema`:
   ```ts
   export const DevicePermissionsSchema = z.object({
     filesystemWrite: z.boolean().default(true),
   });
   export type DevicePermissions = z.infer<typeof DevicePermissionsSchema>;
   ```
   Add to `DeviceSchema`:
   ```ts
   permissions: DevicePermissionsSchema.default({ filesystemWrite: true }),
   ```
   Add RPC `"devices.updatePermissions"`:
   `{ deviceId: id, permissions: DevicePermissionsSchema }` → `DeviceSchema`.
2. **Expanded Diff & Commit RPCs:**
   - Extend `"git.diff"` params:
     ```ts
     z.object({
       threadId: id,
       scope: z.enum(["run", "thread", "uncommitted", "changes", "commit"]),
       runId: id.optional(),
       commitSha: z.string().min(4).max(64).optional(),
       hideWhitespace: z.boolean().optional(),
     });
     ```
   - Add `"git.commits"`:
     `{ projectId: id.nullable(), threadId: id.optional(), limit: z.number().int().min(1).max(100).default(100) }`
     → `z.array(z.object({ sha: z.string(), shortSha: z.string(), subject: z.string(), author: z.string(), at: z.string() }))`
3. **Pull Request RPCs:**
   Define schemas (export from `@chorus/core`):
   - `PullRequestSummarySchema`: `{ number: number, title: string, state: string, draft: boolean, url: string, headRefName: string, baseRefName: string, author: string, updatedAt: string }`
   - `PullRequestCheckSchema`: `{ name: string, status: string, conclusion: string | null, url: string | null }`
   - `PullRequestCommentSchema`: `{ id: string, author: string, body: string, createdAt: string, path: string | null, line: number | null }`
   - `PullRequestDetailSchema`: extends summary with `{ body: string, mergeable: string | null, additions: number, deletions: number, changedFiles: number, checks: PullRequestCheck[], comments: PullRequestComment[], commits: Array<{ sha: string, message: string, author: string }>, files: DiffFile[] }`
     Add RPC methods:
   - `"git.listPullRequests"`: `{ projectId: id.nullable(), threadId: id.optional(), state: z.enum(["open", "closed", "all"]).default("open") }` → `z.object({ available: z.boolean(), reason: z.string().nullable(), items: z.array(PullRequestSummarySchema) })`
   - `"git.getPullRequest"`: `{ projectId: id.nullable(), threadId: id.optional(), number: z.number().int().positive() }` → `PullRequestDetailSchema`
   - `"git.commentPullRequest"`: `{ projectId: id.nullable(), threadId: id.optional(), number: z.number().int().positive(), body: z.string().min(1).max(20_000) }` → `Ok`
   - `"git.mergePullRequest"`: `{ projectId: id.nullable(), threadId: id.optional(), number: z.number().int().positive(), method: z.enum(["merge", "squash", "rebase"]).default("squash") }` → `Ok`
   - `"git.linkPullRequest"`: `{ threadId: id, pullRequest: LinkedPullRequestSchema.nullable() }` → `ThreadSchema`
4. **Workspace File Read/Write RPCs:**
   - Extend `"files.read"` result with optional `mtimeMs: z.number().optional()` (for optimistic conflict detection).
   - Add `"files.write"`:
     `{ projectId: id.nullable(), threadId: id.optional(), path: z.string().min(1), text: z.string(), expectedMtimeMs: z.number().optional() }`
     → `z.object({ ok: z.literal(true), mtimeMs: z.number() })`
5. **Local Preview RPCs:**
   - `LocalPreviewSessionSchema`: `{ id: string, targetOrigin: string, initialPath: string, proxyBaseUrl: string, createdAt: string }`
   - `"preview.listLocalServers"`: `Empty` → `z.array(z.object({ port: z.number().int().min(1).max(65535), url: z.string(), label: z.string() }))`
   - `"preview.open"`: `{ url: z.string().min(1) }` → `LocalPreviewSessionSchema`
   - `"preview.close"`: `{ sessionId: id }` → `Ok`

---

## Part B: `apps/server` Implementation

### B.1 Caller Context & File-Write Permission Enforcement

1. **Auth & WS caller context (`authPort.ts`, `authService.ts`, `wsSession.ts`, `rpcRouter.ts`, `httpServer.ts`):**
   - Extend `AuthServicePort.authenticateToken(token)` return type to:
     `{ deviceId: string | null; permissions: DevicePermissions } | null`
     (Host `sessionToken` returns `{ deviceId: null, permissions: { filesystemWrite: true } }`; paired device returns its persisted `device.permissions` defaulting to `{ filesystemWrite: true }`).
   - Add `updateDevicePermissions(deviceId, permissions)` to `AuthService` (and persist in `kv["auth.devices"]`).
   - Define `export interface RpcCallerContext { deviceId: string | null; permissions: DevicePermissions }` in `rpcRouter.ts`.
   - Pass caller context from `httpServer.ts` → `attachWsSession` → `rpc.dispatch(method, params, caller)`. (For tests calling `rpc.dispatch(method, params)` without 3rd arg, default to host `{ deviceId: null, permissions: { filesystemWrite: true } }` so zero existing tests break!)
   - **CRITICAL LIVE CHECK:** On `files.write`, check `auth.getDevicePermissions(caller.deviceId)` dynamically (not just the snapshot from WS connect time!) so disabling `filesystemWrite` on a paired device takes effect immediately without requiring reconnect!
   - Also reject `files.write` with `ConflictError("Read-only reviewer and judge threads cannot edit workspace files")` if `threadId` refers to a thread with `isReadOnlyTeamRole(thread.team?.role)`.

### B.2 Sandboxed `WorkspaceFiles.writeFile` (`workspaceFiles.ts` + `projectService.ts`)

1. Add `writeFile(rootDir: string, relativePath: string, text: string, options?: { expectedMtimeMs?: number }): Promise<{ mtimeMs: number }>` to `WorkspaceFilesPort` and `WorkspaceFiles`:
   - Enforce `MAX_WRITE_BYTES = 2 * 1024 * 1024` (2 MiB) — throw `ValidationError` if larger.
   - Reject null bytes (`\0`) or absolute paths or `..` escapes.
   - Resolve `realRoot = await safeRealpath(resolve(rootDir))` and validate parent directory + existing target `realpath` stay strictly inside `realRoot` (symlink-safe!). Reject symlinks pointing outside `realRoot`.
   - If file exists and `expectedMtimeMs !== undefined`: compare `Math.floor(info.mtimeMs)` against `Math.floor(expectedMtimeMs)` — if mismatched, throw `ConflictError("File changed on disk since it was opened. Reload before saving.")`.
   - Write UTF-8 text atomically (write temp file in same directory or `writeFile`, then `stat` to return fresh `mtimeMs`).
2. Add `readFile` `mtimeMs` return value (`Math.floor(info.mtimeMs)`).
3. In `ProjectService.writeFile(params, caller)`:
   - Check `caller.permissions.filesystemWrite` (throw `ConflictError("This paired device does not have filesystem:write permission")` when false).
   - If `params.threadId` is given, check read-only team role lock.
   - Resolve `cwd = this.resolveCwd(params.projectId, params.threadId)` and call `this.files.writeFile(...)`.

### B.3 Expanded Diff Scopes, Commits, and Pull Request Detail

1. **Diff scopes (`gitDiffs.ts`, `gitCommits.ts`, `workspaceGit.ts`, `threadGitActions.ts`):**
   - Add `hideWhitespace?: boolean` to `DiffOptions` (when `true`, append `"-w"` to `DIFF_FLAGS`).
   - Add `listCommits(cwd: string, limit: number)` (`git log -n <limit> --format=%H%x1f%h%x1f%s%x1f%an%x1f%aI`).
   - Add `baseBranchRef(cwd: string)` (finds merge-base with upstream or `origin/HEAD` or `main`/`master` fallback).
   - In `ThreadGitActions.gitDiff`:
     - `"uncommitted"`: diff `HEAD` → `"worktree"`.
     - `"changes"`: diff `thread.worktree?.baseRef ?? (await git.baseBranchRef(cwd)) ?? (await git.headCommit(cwd))` → `"worktree"`.
     - `"commit"`: require `params.commitSha` (validate hex `/^[0-9a-f]{4,64}$/i`, reject `-`-prefixed refs!), diff `${sha}^` → `${sha}` (handle root commit with empty tree `4b825dc642cb6eb9a060e54bf8d69288fbee4904`).
     - `"run"` and `"thread"`: keep existing behavior intact, passing `{ hideWhitespace }`.
2. **Pull Request operations (`githubCli.ts`, `workspaceGit.ts`, `threadGitActions.ts`):**
   - Extend `GithubCli` with:
     - `listPullRequests(cwd, state)`: runs `gh pr list --state=${state} --limit=30 --json=number,title,state,isDraft,url,headRefName,baseRefName,author,updatedAt`. If `gh` is missing, not signed in, or `origin` is not GitHub, return `{ available: false, reason: "...", items: [] }` (never throw a raw crash!).
     - `getPullRequest(cwd, number)`: runs `gh pr view ${number} --json=number,title,body,state,isDraft,url,headRefName,baseRefName,author,updatedAt,mergeable,additions,deletions,changedFiles,statusCheckRollup,comments,commits` plus `gh pr diff ${number}` parsed through `diffParser.ts`!
     - `commentPullRequest(cwd, number, body)`: runs `gh pr comment ${number} --body=${body}`.
     - `mergePullRequest(cwd, number, method)`: runs `gh pr merge ${number} --${method}`.
   - Auto-link helper: when `listPullRequests` returns an open PR whose `headRefName === status.branch`, the UI (or explicit `"git.linkPullRequest"`) can link it onto `thread.linkedPr` so `ThreadSchema.linkedPr` stays synced.

### B.4 Localhost-Only Preview Proxy (`apps/server/src/domain/preview/` + `api/previewRoutes.ts`)

Create:

- `apps/server/src/domain/preview/previewService.ts` (pure domain logic + session map, max 16 sessions)
- `apps/server/src/api/previewRoutes.ts` (HTTP proxy route `/api/preview/:sessionId/*` using Node 24 built-in `fetch` or `node:http` — wait: keep `api/` clean of `infrastructure/`, or put the HTTP fetcher behind a `PreviewProxyPort` in `domain/preview/previewPort.ts` implemented in `infrastructure/http/loopbackProxy.ts` so `conventions.test.ts` stays 100% pure!)

**Mandatory SSRF & Security Invariants (tested explicitly!):**

1. **`assertLoopbackUrl(rawUrl: string): URL`:**
   - Accept ONLY `http:` protocol (`https:` optional ONLY for `localhost`/`127.0.0.1`/`[::1]`).
   - Hostname MUST be strictly one of `"127.0.0.1"`, `"localhost"`, `"::1"`, `"[::1]"` (reject `0.0.0.0`, `10.x`, `169.254.x`, `192.168.x`, external domains, credentials `user@host`, or numeric/hex IP tricks like `2130706433`).
   - Port MUST be explicit integer `1..65535` and MUST NOT equal Chorus's own HTTP server port (prevent self-proxy loop!).
2. **Redirect safety:**
   - Pass `redirect: "manual"` to the loopback HTTP client. If upstream returns `3xx` with `Location`, resolve it and run `assertLoopbackUrl` on the target before rewriting `Location` back under `/api/preview/:sessionId/...`; if `Location` points off-loopback, return `502` JSON error `"Preview blocked redirect to non-loopback host"`.
3. **Auth & Framing:**
   - Require valid auth token on `/api/preview/:sessionId/*` (via Bearer header, `?token=` query param, OR an HttpOnly `chorus_preview=<sessionToken-scoped-hmac>` cookie set on initial authenticated load of `/api/preview/:sessionId/` so relative `<script src="/app.js">` and `<link href="/style.css">` inside the iframe load seamlessly!).
   - Strip upstream `X-Frame-Options` and frame-ancestors CSP so the preview renders inside Chorus's sandboxed `<iframe>`, and inject `X-Content-Type-Options: nosniff`.
   - Never forward Chorus's `Authorization` header or cookies to the upstream local dev server.
4. **Local server discovery (`listLocalServers`):**
   - Implement a port `LocalServerScanner` in `domain/preview/previewPort.ts` + `infrastructure/process/localServerScanner.ts` (on Windows: inspect listening loopback TCP ports via `netstat -ano -p TCP` with `shell: false`, excluding Chorus's own port and privileged ports `< 1024`, returning up to 20 candidate `http://127.0.0.1:<port>` URLs; gracefully returns `[]` if command fails).

---

## Part C: `apps/web` UI Implementation

### C.1 Shared Per-Thread Composer Reference Bus (`apps/web/src/features/thread/composerDraftBus.ts`)

Create a tiny reactive store keyed by `threadId` so right-panel tabs (`DiffTab`, `FilesTab`, `PreviewTab`) can attach structured review items straight into the active thread's `Composer`:

```ts
export type ComposerReference =
  | {
      id: string;
      kind: "diff_comment";
      file: string;
      line: number;
      side: "old" | "new";
      snippet: string;
      comment: string;
    }
  | {
      id: string;
      kind: "file_comment";
      file: string;
      line: number;
      snippet: string;
      comment: string;
    }
  | {
      id: string;
      kind: "preview_annotation";
      url: string;
      viewport: string;
      selector?: string;
      note: string;
    };
```

- `addComposerReference(threadId: string, ref: Omit<ComposerReference, "id">): void`
- `removeComposerReference(threadId: string, id: string): void`
- `clearComposerReferences(threadId: string): void`
- `useComposerReferences(threadId: string): ComposerReference[]`
- `formatReferencesForMessage(refs: readonly ComposerReference[], userText: string): string` — formats each chip cleanly into a deterministic Markdown block (e.g. `> Review comment on \`src/foo.ts:42\`:\n> ...`) prepended to `userText` on send!
- In `Composer.tsx`:
  - Render removable reference chips above the textarea (using `.user-attachments` / `.pill` styling; allow sending when `references.length > 0` even if `text` is empty!).
  - On successful `threads.send`, clear the thread's references.

### C.2 Expanded `Panel.tsx` (5 Tabs)

Update `PanelTab = "diff" | "files" | "pr" | "preview" | "terminal"` in `Panel.tsx` and wire all 5 tabs:

1. **DiffTab (`DiffTab.tsx` + `ui/display/Diff.tsx`):**
   - Expand Scope `<Select>` to: `Whole thread` (`thread`), `Last turn` (`run`), `Uncommitted` (`uncommitted`), `Changes vs base` (`changes`), `Commits` (`commit`).
   - When `scope === "commit"`, fetch `"git.commits"` and render a Commit `<Select>` showing `<shortSha> — <subject>`.
   - Add `"Hide whitespace"` toggle button (`aria-pressed`).
   - Extend `DiffView` with optional `onAddComment?: (info: { line: number; side: "old" | "new"; text: string }) => void`: clicking `+` on any diff line opens a compact inline comment input right under that row; clicking `"Add to thread"` calls `addComposerReference(threadId, { kind: "diff_comment", ... })` and shows a success toast `"Comment added to composer"`.
2. **FilesTab (`FilesTab.tsx` + `FileEditor.tsx`):**
   - Keep existing search + code viewer.
   - Add toolbar buttons on open text files:
     - `"Edit"` (disabled for binary or truncated files): switches to a monospace `<textarea aria-label="File editor">` with `"Save"` (`Mod+S`), `"Cancel"`, and dirty indicator; calls `"files.write"` with `expectedMtimeMs`; displays clear `.notice.notice--danger` on permission denial (`filesystem:write`) or conflict error!
     - `"Preview"` (shown for `.md`, `.html`, `.htm`, `.csv`, `.tsv`): renders Markdown via `renderProse`, CSV/TSV as an HTML `<table>`, or HTML inside `<iframe sandbox="" srcDoc={open.text}>` (strictly sandboxed — NO `allow-scripts`, NO `allow-same-origin`!).
     - `"Comment on line"`: compact line-number + note input that calls `addComposerReference(threadId, { kind: "file_comment", ... })`.
3. **PullRequestTab (`PullRequestTab.tsx`):**
   - Calls `"git.listPullRequests"` when active; if `!available`, renders `<EmptyState title="Pull requests unavailable" description={reason} icon="git-pull-request" />`.
   - Lists open PRs (with `"Link to thread"` / `"Unlink"` button calling `"git.linkPullRequest"`).
   - Clicking a PR loads `"git.getPullRequest"` and renders: header (number, state badge, branch `head → base`, external URL link), Checks list (`check` / `x` / `clock`), Comments list + `"Add comment"` form (`"git.commentPullRequest"`), Commits list, Changed files (`<DiffView>`), and `"Merge PR"` button with method selector (`squash` / `merge` / `rebase`) + confirm dialog.
4. **PreviewTab (`PreviewTab.tsx`):**
   - URL input (default `http://127.0.0.1:...`) + `"Detect local servers"` refresh button calling `"preview.listLocalServers"` + `"Open"` button calling `"preview.open"`.
   - Viewport toolbar: presets (`Fill`, `Desktop 1280×800`, `Tablet 768×1024`, `Phone 390×844`), `"Rotate"` button, Zoom `<Select>` (`75%`, `100%`, `125%`), Color scheme toggle (`Dark`/`Light`), `"Reload"` button.
   - Renders `<iframe title="Local preview" src={session.proxyBaseUrl + session.initialPath} sandbox="allow-scripts allow-forms allow-popups allow-modals allow-same-origin" />` inside a sized viewport stage.
   - `"Annotate for thread"` expandable drawer: optional CSS selector / area label + note textarea + `"Attach to thread"` button → calls `addComposerReference(threadId, { kind: "preview_annotation", url, viewport, selector, note })` and shows toast.
5. **PairingSection (`PairingSection.tsx`):**
   - Add a `"Can edit files"` `<Switch>` next to each paired device calling `"devices.updatePermissions"`.

---

## Part D: Tests & Acceptance Criteria

### Required Automated Tests

1. **Server unit & security tests:**
   - `workspaceFiles.test.ts`: writes valid relative file, rejects `../` traversal, rejects symlink escaping root, enforces `expectedMtimeMs` optimistic conflict, rejects files > 2 MiB.
   - `previewService.test.ts` + `loopbackProxy.test.ts`: allows `http://127.0.0.1:<port>` and `http://localhost:<port>`; **blocks** `http://example.com`, `http://169.254.169.254`, `http://10.0.0.1`, `http://0.0.0.0:3000`, self-port, and `302` redirect to external host!
   - `githubCli.test.ts`: parses mocked `gh pr list`, `gh pr view`, `gh pr diff`, `gh pr comment`, `gh pr merge`, and degrades cleanly when `gh` is missing.
2. **Server integration tests (`apps/server/tests/integration/panels/panelsAndPermissions.test.ts`):**
   - Boots `createChorusApp()`.
   - **Test 1 (file editor & device permissions):** Pair a device, revoke its `filesystemWrite` via `devices.updatePermissions`, connect as that paired device and verify `"files.write"` returns `conflict` error; re-enable `filesystemWrite` and verify `"files.write"` succeeds and updates the file on disk. Verify read-only reviewer thread cannot call `"files.write"`.
   - **Test 2 (diff scopes & commits):** Commit file A, modify file B uncommitted; verify `git.diff` with `"uncommitted"`, `"changes"`, and `"commit"` + `git.commits` return exact expected files.
   - **Test 3 (local preview proxy):** Start a real ephemeral `node:http` test server on `127.0.0.1:0` serving HTML; call `"preview.open"`, fetch `proxyBaseUrl` with auth token, verify HTML body is proxied and `X-Frame-Options` is stripped; verify non-loopback URL is rejected by `"preview.open"`.
3. **Playwright E2E test (`apps/web/tests/e2e/panels.spec.ts`):**
   - Start an ephemeral local `node:http` server inside the test serving `<h1>Hello Local Preview</h1>`.
   - Open app, add temp Git repo, create Replay thread, run `"show me everything"` (creates `replay-demo.md`).
   - **Diff comments & scopes:** Open Right Panel → Diff, switch scope to `"Uncommitted"`, add an inline diff comment on a line of `replay-demo.md`, verify the comment chip appears in `Composer`, send message, and verify the Replay echo in the transcript contains the formatted file/line comment!
   - **File editor:** Switch to Files tab, open `README.md`, click `"Edit"`, append a line, click `"Save"`, reload page, re-open `README.md`, and verify the edit persisted on disk.
   - **Preview panel:** Switch to Preview tab, enter the local test server URL, click `"Open"`, confirm the iframe loads `"Hello Local Preview"`, add a preview annotation, verify the annotation chip appears in `Composer`, send it, and verify the Replay echo contains the annotation!
   - **Pull request panel:** Switch to Pull request tab and verify graceful `"Pull requests unavailable"` empty state for the local-only temp Git repo (no crash or unhandled rejection).

### Lead Review Focus Points

- Audit `loopbackProxy.ts` and `previewService.ts` line-by-line for SSRF bypasses (IPv6 mapped IPv4 `::ffff:169.254.169.254`, DNS rebinding, redirect to external host, self-port recursion, auth header leakage).
- Audit `files.write` for Windows path canonicalization, symlink escape on parent directories, and immediate enforcement when `filesystemWrite` is toggled off on an already-connected paired device.
- Audit `FilesTab` HTML preview `<iframe>` — MUST use `sandbox=""` (no `allow-scripts`, no `allow-same-origin`).
- Confirm all unit, integration, and Playwright E2E tests pass green.
