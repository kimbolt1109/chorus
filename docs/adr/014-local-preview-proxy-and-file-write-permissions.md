# 014. Local preview is a loopback-only authenticated proxy, and writes are sandboxed

Date 2026-12-07

Status accepted

## Context

The right panel shows a local development server, lets the user edit workspace files, reviews a
pull request, and sends anchored notes back into the thread composer. Two of those are security
boundaries: a preview proxy could be turned into an SSRF gadget against the host or its metadata
service, and an arbitrary file write could escape the project. Chorus also runs as a local app a
phone can drive when remote access is on, so a paired device is not automatically trusted to write.

## Decision

- **Preview proxy:** `preview.open` accepts only `http:` URLs (and `https:` only for a loopback
  host). The host must be exactly `127.0.0.1`, `localhost`, `::1` or `[::1]`; the port must be
  explicit and must not be Chorus's own port. Credentials in the URL and numeric/hex IP forms are
  rejected. Upstream redirects are fetched with `redirect: "manual"`; a `Location` is validated
  again before it is rewritten under `/api/preview/:sessionId/`, and an off-loopback target
  answers `502`.
- The preview proxy requires authentication: a Bearer token, a `?token=` query, or an HttpOnly
  `chorus_preview` cookie set on the initial authenticated load so relative `<script>` and
  `<link>` requests inside the iframe also load. It never forwards the caller's Chorus
  `Authorization` header or cookies to the local server, strips `X-Frame-Options` and
  frame-ancestors CSP so the preview can render in the sandboxed iframe, and adds
  `X-Content-Type-Options: nosniff`.
- `preview.listLocalServers` only inspects loopback listening TCP ports on Windows
  (`netstat -ano -p TCP`, `shell: false`), excludes Chorus's own port and privileged ports, and
  returns at most 20 candidates; a failing command returns an empty list rather than crashing.
- **File writes:** `files.write` requires a caller with `filesystemWrite` permission. The host
  session token always has it; a paired device has it only while the user keeps "Can edit files"
  enabled in Settings, and the permission is checked on every write, not at WebSocket connect
  time. Reviewers and judges (read-only team roles) can never write.
  `WorkspaceFiles.writeFile` caps the text at 2 MiB, rejects NUL bytes, absolute paths and `..`
  escapes, resolves the parent directory and any existing target through `realpath`, refuses a
  symlink that points outside the root, and refuses a write whose `expectedMtimeMs` no longer
  matches. It writes atomically and returns the fresh `mtimeMs`.
- **Preview content in the panel:** `FilesTab` renders HTML in an iframe with `sandbox=""` only —
  no scripts and no same-origin — and Markdown/CSV as inert rendered/table content.
- **Pull requests:** `gh` is optional. A missing CLI, a signed-out account or a non-GitHub
  `origin` yields `{ available: false, reason, items: [] }`; the panel shows an empty state
  instead of a crash. Diff commits accept only a hex SHA (`4-64` characters); a root commit diffs
  against the empty tree.
- **Diff scopes:** `run` and `thread` keep their existing checkpoints; `uncommitted` diffs `HEAD`
  to the worktree; `changes` diffs the thread's base (or the merge base with the upstream) to the
  worktree; `commit` diffs `${sha}^` to `${sha}`. `hideWhitespace` appends `-w`.
- Notes from a diff line, a file line or a preview annotation never edit the code: they become
  removable chips on the thread composer and are formatted into the message text the user sends.

## Consequences

- A local preview server that binds only `0.0.0.0` cannot be previewed until it also accepts
  loopback; that is the security trade the loopback-only rule makes.
- The preview cookie is scoped to the host and is derived from the session token; changing the
  session token invalidates old preview cookies.
- Editing through a paired phone requires an explicit opt-in per device and can be revoked while
  the phone is connected.
- The `gh`-backed PR panel is read-mostly and degrades without `gh`; merging still requires the
  account's own permissions.

## Verification

- `workspaceFiles.test.ts` covers a valid write, `../` traversal, symlink escape, optimistic
  `expectedMtimeMs`, and the 2 MiB cap.
- `previewService.test.ts` and `loopbackProxy.test.ts` cover loopback/localhost acceptance and
  block external hosts, link-local/metadata IPs, private ranges, `0.0.0.0`, the self-port and an
  external redirect.
- `githubCli.test.ts` covers mocked `gh pr list/view/diff/comment/merge` and the missing-`gh`
  degradation.
- `panelsAndPermissions.test.ts` pairs a device, revokes `filesystemWrite` and verifies the write
  is refused, then re-enables it and verifies the file changes; it also covers diff scopes,
  commits, and a real ephemeral local preview server through the proxy.
- The browser test edits and saves a file across a reload, adds a diff comment and a preview
  annotation that reach the Replay echo, and checks the PR panel's graceful empty state.
