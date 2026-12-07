# 014. Local preview is a loopback-only authenticated proxy, and writes are sandboxed

Date 2026-12-07

Status accepted

Amended 2026-12-08 (hardening review; see "Hardening")

## Context

The right panel shows a local development server, lets the user edit workspace files, reviews a
pull request, and sends anchored notes back into the thread composer. Two of those are security
boundaries: a preview proxy could be turned into an SSRF gadget against the host or its metadata
service, and an arbitrary file write could escape the project. Chorus also runs as a local app a
phone can drive when remote access is on, so a paired device is not automatically trusted to write.

## Decision

- **Preview proxy:** `preview.open` accepts only `http:` or `https:` URLs on a loopback host. The
  host must be exactly `127.0.0.1`, `localhost`, `::1` or `[::1]`; the port must be explicit and
  must not be one of Chorus's own ports (its HTTP port, the remote-access listener and the
  dedicated preview listener below). Credentials in the URL and numeric/hex IP forms are rejected.
  Upstream redirects are fetched with `redirect: "manual"`; a `Location` is rewritten under
  `/api/preview/:sessionId/` only when it resolves to the session's own target origin or to
  another loopback spelling of the same server (same scheme and port, `127.0.0.1`, `localhost` or
  `[::1]`, and never a Chorus port). Any other target answers `502`.
- **Preview authentication:** every proxied request is authenticated, and the caller's Chorus
  `Authorization` header and cookies are never forwarded to the local server. The proxy strips
  `X-Frame-Options` and frame-ancestors CSP so the preview can render in the sandboxed iframe, and
  adds `X-Content-Type-Options: nosniff`. A request authenticates with a Bearer token, a `?token=`
  query, or a signed preview cookie described under Hardening. A `token` query parameter is removed
  before the request is forwarded upstream only when it is the Chorus token that authenticated the
  request; any other `token` parameter belongs to the previewed app and passes through, and the
  rest of the query string is forwarded byte for byte.
- `preview.listLocalServers` only inspects loopback listening ports on Windows
  (`netstat -ano -p TCP` and `-p TCPv6`, `shell: false`), excludes all of Chorus's own ports and
  privileged ports, and returns at most 20 candidates. A port that listens only on `[::1]` is
  offered as `http://[::1]:<port>`; a port on both loopback addresses is offered on `127.0.0.1`. A
  failing command returns an empty list rather than crashing.
- **File writes:** `files.write` requires a caller with `filesystemWrite` permission. The host
  session token always has it; a paired device has it only while the user keeps "Can edit files"
  enabled in Settings. The permission is read from the store on every write, not at WebSocket
  connect time, and a device the store no longer knows has no permission. Reviewers and judges
  (read-only team roles) can never write. `WorkspaceFiles.writeFile` caps the text at 2 MiB,
  rejects NUL bytes, absolute paths and `..` escapes, resolves the parent directory and any
  existing target through `realpath`, refuses a symlink that points outside the root, and refuses a
  write whose `expectedMtimeMs` no longer matches. It writes atomically, keeps the existing file's
  permission bits (0644 for a new file), and returns the fresh `mtimeMs`.
- **Preview content in the panel:** the Files tab renders HTML in an iframe with `sandbox=""` only
  (no scripts and no same-origin) and Markdown/CSV as inert rendered/table content. The Preview
  tab's iframe is sandboxed as described under Hardening.
- **Pull requests:** `gh` is optional. A missing CLI, a signed-out account or a non-GitHub
  `origin` yields `{ available: false, reason, items: [] }`; the panel shows an empty state
  instead of a crash. Diff commits accept only a hex SHA (`4-64` characters); a root commit diffs
  against the empty tree.
- **Diff scopes:** `run` and `thread` keep their existing checkpoints; `uncommitted` diffs `HEAD`
  (the empty tree before the first commit) to the worktree; `changes` diffs the thread's base (or
  the merge base with the upstream) to the worktree; `commit` diffs `${sha}^` to `${sha}`.
  `hideWhitespace` appends `-w`. The Diff panel starts from the `diffLayout` and
  `diffHideWhitespace` preferences and follows them live: changing either preference updates an
  open panel, and a toggle in the panel stays in effect until the preference changes again.
- Notes from a diff line, a file line or a preview annotation never edit the code: they become
  removable chips on the thread composer and are formatted into the message text the user sends.

## Hardening (2026-12-08)

A review of the first implementation replaced the original preview authentication, which put the
session token in the iframe URL and shared Chorus's origin with the previewed page. Where this
section and the Decision differ, this section is current.

- **A dedicated preview listener.** The server opens a second HTTP listener on `127.0.0.1` with an
  ephemeral port (`listen(0, "127.0.0.1")`) once the main server is listening. It serves only
  `/api/preview/:id/*`; every other path, including the SPA, the WebSocket, pairing, attachments
  and webhooks, answers `404`. It is closed during shutdown before the main server, and a bind
  still in flight is awaited so the listener cannot outlive shutdown. If it cannot bind, the server
  logs a warning and previews stay on the main origin, without the isolation below. The main
  server still serves `/api/preview/:id/*` for clients that cannot reach the loopback listener,
  such as a paired phone.
- **A single-use bootstrap grant.** When the listener is bound, `preview.open` returns the session
  with `previewOrigin` and a `grant`: 24 random bytes in base64url, held in memory for 60 seconds,
  usable once, and bound to the session id and to the device that opened the preview (`null` for the
  host). The browser loads `<previewOrigin>/api/preview/:id/_auth?grant=...`. The listener consumes
  the grant, requires the device to be active, sets the cookie, and answers `302` to
  `/api/preview/:id/<initialPath>` with `Cache-Control: no-store`, so the address bar and the
  upstream request never carry a credential. A reused, expired or wrong-session grant answers
  `401`. Closing a session drops its grants.
- **Signed cookies, one per listener, checked on every request.** A preview cookie holds a base64url
  JSON payload (session id, device id or `host`, audience, expiry) and an HMAC-SHA256 signature
  keyed by the Chorus session token. The main listener uses `chorus_preview` and the isolated
  listener uses `chorus_preview_iso`. Cookies are scoped to a host, not a port, so the two
  listeners share one cookie jar on `127.0.0.1`; the cookie name is part of the signed text and the
  audience is in the payload, so each listener rejects a cookie minted for the other. Both are
  `HttpOnly`, `SameSite=Lax`, scoped to `Path=/api/preview/<id>` and live 8 hours. Each request
  re-verifies the signature in constant time, that the session id matches the URL, that the
  audience matches, that the cookie has not expired, and that the device is still active, so
  revoking a paired device ends its preview access on its next request. A cookie minted for one
  preview session is rejected on another.
- **The iframe sandbox depends on the origin.** The web client loads the preview from the isolated
  origin, with `allow-scripts allow-forms allow-popups allow-modals allow-same-origin`, only when
  the session has a `previewOrigin` and a `grant` and the page's own hostname equals the preview
  origin's hostname (`127.0.0.1`). On any other hostname the isolated origin is a different site,
  so its `SameSite` cookie would be dropped, and `localhost` may resolve to `::1` while the
  listener binds only `127.0.0.1`. Every other case, a remote device, a page on another loopback
  name, or a server without the listener, loads the preview through the main origin with the same
  flags minus `allow-same-origin`.
- **A main-origin preview document always has an opaque origin.** Every response the main listener
  proxies carries a `Content-Security-Policy` header with the `sandbox` directive and the flags
  `allow-scripts`, `allow-forms`, `allow-popups` and `allow-modals`, appended to any CSP the
  upstream sent. The iframe flag alone would not hold when the previewed URL is opened top-level
  or in a popup, where the document would otherwise run on Chorus's origin with its storage and
  session token. The isolated listener does not add it.
- **The proxy bounds the upstream response.** The body is read incrementally and the request fails
  once it passes 16 MiB; a declared `Content-Length` over the cap is rejected before any of the
  body is read. The response is then returned whole, not streamed to the browser.
- **Device-management RPCs are restricted.** `devices.createPairingCode` and
  `devices.updatePermissions` refuse a paired device, so a device cannot mint a pairing code or
  grant itself `filesystemWrite`. `devices.revoke` lets a paired device revoke only itself; the
  host may revoke any device. `devices.list` is open to any caller.
- **Closing a preview closes its session.** The Preview tab closes its session when the panel
  unmounts, when a new one replaces it, and from a Close button.

## Consequences

- A local preview server that binds only `0.0.0.0` cannot be previewed until it also accepts
  loopback; that is the security trade the loopback-only rule makes.
- A preview cookie is signed with the session token and scoped to one preview session and one
  listener, so changing the session token, closing the session, or an eight-hour expiry
  invalidates it.
- On the isolated origin the previewed page runs with `allow-same-origin`, so it can use its own
  cookies and storage. All previews share that one origin, so the isolation is from Chorus's
  origin, not between previews.
- A remote device, or a browser opened on `localhost`, sees the preview without
  `allow-same-origin`, so a dev server that needs its own storage or cookies may not work there.
- Editing through a paired phone requires an explicit opt-in per device and can be revoked while
  the phone is connected. Only the host session can grant or withdraw it.
- "Can edit files" governs `files.write` only. A paired device otherwise has the same control as
  the host over threads, terminals, workflows and the rest of the RPC surface, apart from the
  device-management limits above, so pairing a device means trusting it.
- The `gh`-backed PR panel is read-mostly and degrades without `gh`; merging still requires the
  account's own permissions.

## Verification

- `workspaceFiles.test.ts` covers a valid write, `../` traversal, symlink escape, optimistic
  `expectedMtimeMs`, and the 2 MiB cap.
- `previewService.test.ts` and `loopbackProxy.test.ts` cover loopback/localhost acceptance and
  block external hosts, link-local/metadata IPs, private ranges, `0.0.0.0`, the self-port and an
  external redirect. `previewService.test.ts` also covers a same-port loopback redirect and a
  same-port redirect that lands on a Chorus port.
- `previewRoutes.test.ts` covers each listener rejecting the other's cookie, the cookie each
  listener mints, the sandbox CSP on main-listener responses (appended after an upstream policy,
  absent on the isolated listener), token stripping that leaves other `token` parameters and the
  query encoding alone, and closing the listener while it binds, after it bound, twice, and when
  it never bound.
- `previewIsolation.test.ts` (web) covers which origin and sandbox flags the client chooses.
- `authService.test.ts` covers `isDeviceActive` and that an unknown device has no write permission.
  `rpcRouter.test.ts` covers the host revoking any device and a paired device revoking only itself.
- `githubCli.test.ts` covers mocked `gh pr list/view/diff/comment/merge` and the missing-`gh`
  degradation.
- `panelsAndPermissions.test.ts` pairs a device, revokes `filesystemWrite` and verifies the write
  is refused, then re-enables it and verifies the file changes without a reconnect; it checks that a
  paired device cannot update permissions or create a pairing code, and covers diff scopes and
  commits. Its preview test uses a real ephemeral local server and covers the grant exchange and
  its replay, a `404` for other paths on the preview listener, the self-port refusal, `?token=`
  stripping, a cookie rejected on another session, a revoked device's cookie rejected at once,
  upstream headers without Chorus credentials, and the blocked redirect.
- The browser test edits and saves a file across a reload, adds a diff comment and a preview
  annotation that reach the Replay echo, and checks the PR panel's graceful empty state.
