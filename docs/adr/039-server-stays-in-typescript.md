# ADR 039: Uriel's server stays in TypeScript

Date: 2026-12-27
Status: accepted

## Context

The owner asked whether Uriel should move to Rust. The answer already stands in two places: the
[harness research](../research/harness-research-2026-12-26.md) found a full rewrite not supported by
the measurements, and the [plan of rounds 1 to 3](../superpowers/plans/2026-12-26-harness-rounds.md)
says to add Rust only where a measurement says it wins. This record adds the numbers and says what
would reopen the question.

Small Rust prototypes were compared with today's code on 2026-12-26, on generated data and a busy PC:

| Part                              | TypeScript today   | Rust prototype | What moving it would give                                 |
| --------------------------------- | ------------------ | -------------- | --------------------------------------------------------- |
| Idle server, private memory       | 74-75 MB           | 1 MB           | At most 73 MB, once; a full Claude Code session is 691 MB |
| The same with 50 clients          | 85-87 MB           | 9.5 MB         | The same                                                  |
| First scan of 1 GB of transcripts | 5.8-9.0 s CPU      | 1.6-2.0 s CPU  | Seconds, once per data folder                             |
| Reading one agent at 100 lines/s  | 1% of a core       | not measured   | Nothing: Node would still wake for each line              |
| MCP shim from stdio to HTTP       | 28-29 MB a session | 1.0 MB         | Nothing today: the team bridge is HTTP (ADR 009)          |

The server prototype had health, WebSocket, a token check and one table, so 73 MB is a ceiling. A
rewrite would touch about 55,000 lines of code and 71,000 lines of tests, and the schemas shared with
the web and terminal apps would exist twice.

## Decision

- The server stays in TypeScript.
- Rust is used where it wins by a measurement or Node cannot do the job: the desktop shell
  ([ADR 018](018-tauri-shell.md)) and `apps/server/native/uriel-launcher`.
- **The launcher** starts agent CLIs and check commands on Windows inside a job object, which Node
  cannot create. When a CLI crashes, fails or has to be killed, or the server dies, Windows ends
  everything the CLI started. What a CLI left running when it ended in order stays, also after the
  server has ended: a development server must survive a thread that is put to rest. The exit code
  alone does not tell which it was, because Claude Code ends with code 1 when its last turn was
  interrupted or failed. So the server tells the launcher when it asks a session to end. A CLI that
  runs once and gets no input (a check command, Hermes, a terminal bridge with the prompt in its
  arguments) is never asked, and its end is in order only with code 0. The launcher costs about
  0.6 MB of private memory for each running CLI. Each start took 12 to 50 ms longer (medians of five
  measurements on a busy PC).
- Without the launcher (no Rust toolchain in a checkout, or another system) CLIs start directly, as
  before.

## What would reopen it

1. A client that accepts only stdio MCP servers. Then the shim is worth writing, in Rust.
2. More than 5 s of CPU a day spent parsing appended transcript bytes: a pass with a day's appended
   data minus a pass over the same files unchanged. Then a Rust scanner behind the existing usage
   reader port is worth it. The 5 s are a judgement, for the owner to confirm.

## Dropped on purpose

A thread pool of two threads for Node. It lowered committed memory from 73.5 to 58 MB, but not the
memory in use.
