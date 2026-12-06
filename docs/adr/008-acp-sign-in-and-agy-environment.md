# ADR 008: ACP adapter leaves sign-in and the agy environment to the CLI

Date: 2026-12-06
Status: accepted

## Context

The agy research (`docs/research/agy-acp-protocol.md`, section 13) lists two things T3 does that
Chorus could copy, and records two Chorus decisions that the adapter now departs from or
interprets:

- Item 3: T3 calls `authenticate` before `session/new` (method `oauth-personal`); the Chorus
  decision there reads "not needed when already signed in; implement for first-run".
- Item 9: T3 isolates the profile with `GEMINI_HOME`, `AGY_ACP_FORCE_FILE_STORAGE=1` and an
  `SSH_CONNECTION` trick, and removes Google/Gemini variables; the Chorus decision is "only for
  the private-profile permission setup; do not copy the credential tricks". The build brief (A3)
  says Chorus never sets those three variables.

Chorus's hard product rule: it never reads, copies, refreshes or forwards CLI credentials. It
only spawns the official CLI and speaks its supported protocol. Section 16 of the research lists
`authenticate`, `agy acp --login` and the signed-out behaviour as not verified live.

## Decision

1. No eager `authenticate`. The adapter never sends it. When the agent is not signed in, the
   handshake fails with an `auth` failure (a `-32000` answer, a "No browser is available" error,
   or the sign-in link agy prints on stdout) whose message tells the user to sign in with the
   CLI's own login command. The link itself is never logged or put in a message.
2. The adapter does not set, and does not remove, `GEMINI_HOME`, `AGY_ACP_FORCE_FILE_STORAGE` or
   `SSH_CONNECTION`. The child gets the user's environment as `AdapterDeps.env` carries it, plus
   `AGY_CLI_DISABLE_AUTO_UPDATE=true`. The private profile is selected only by `--gemini-dir`
   and `--app-data-dir`.

## Why

- `authenticate` starts an interactive OAuth flow (a browser, a callback) inside a headless
  worker. Its behaviour is unverified, a wrong guess could hang the 90 s startup window, and a
  first-run sign-in is a user action that belongs in the product UI, not in an adapter that
  opens sessions on behalf of a team run. The adapter reports the state; it does not drive it.
- Stripping variables from a user's real environment changes where agy looks for its sign-in
  (a deliberate `GEMINI_HOME`, an SSH session). The research says not to set them, not to
  remove them, so removal was an unrecorded deviation. Leaving them alone is the smaller step.

## Consequences

- A first-run sign-in is a separate piece of product work: a UI flow that runs the CLI's login
  command and then retries the open. Until it exists, an unsigned agy fails to open with `auth`.
- Unverified: whether agy lets `GEMINI_HOME` in the environment override `--gemini-dir`. If it
  does, the private profile's `toolPermission` setting would not apply for a user who has
  `GEMINI_HOME` set. A live check (open a session with `GEMINI_HOME` set and see which
  `settings.json` it reads) should confirm this before the permission modes are relied on.
