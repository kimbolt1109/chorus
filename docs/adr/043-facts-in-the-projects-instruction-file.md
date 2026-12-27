# ADR 043: Facts live in the project's own instruction file

Date: 2026-12-27
Status: accepted

## Context

What the owner says in one conversation ("the dev port is 4173") is gone in the next one. Uriel could
keep a memory of its own and add it to every prompt. That would be a second set of rules next to the
one the project already has, invisible in the repository, unknown to a CLI started without Uriel, and
in need of its own way to age.

Every CLI already reads a file: Claude Code reads `CLAUDE.md`, Codex and most others `AGENTS.md`. But
what stands there steers every agent in every session, so a wrong or planted line does more harm
there than anywhere else.

## Decision

**A fact is one line in that file**, under the heading "Project facts", with the day it was written
down: `- The dev port is 4173. (2026-12-27)`. Uriel keeps no copy.

**One file takes the facts.** The one that exists; of two, the one the other imports; without an
import, the one that already has the heading, else `AGENTS.md`, and Uriel says which CLI misses the
line. With no file, Uriel offers to make `AGENTS.md`. It never adds an import by itself.

That choice can change when the files do, so the list shows the facts of both files, and a removal
goes to the file that holds the fact. When one file imports the other, a line that stands in either is
not written again, because whoever follows the import reads both. Without an import some CLIs read
only one of them, and each file may need the line.

**Nothing is written that was not shown.** A change is worked out first and answered with its exact
lines, their place and a revision. The revision is a digest of the file's name and its bytes before
and after. Writing needs that revision and works the change out again: if anything differs, the file,
the choice of the file or the day, nothing is written and the new change is shown. The file is read
once more right before it is replaced in one step.

**Only the owner's own words are offered.** The server marks a message sent by a client that may
write files as the owner's. It does not mark a prompt of a schedule, a webhook, a workflow or a team,
a decision of a council that starts a thread, or a message as a CLI repeats it, which can hold more
than was typed. Quoted lines and code blocks of a message are left out. Messages from before this
change have no mark and are not offered.

**The text is screened** like a lesson ([ADR 037](037-lesson-screen-and-owner-held-lessons.md)): one
line of 15 to 240 characters that does not weaken a check, claim success, reach out of the computer
or hand on secrets. A local address such as `http://localhost:4173` is allowed, because ports are
what such facts are often about. Text that looks like a key or password is refused, as are comment
marks and a bare `@name`, which would hide text or load another file. Characters nobody can see are
taken out.

**Only a plain file at the top of the project is read or written.** A symbolic link, a hard link, a
folder or a file over 512 KB is refused, and so is a file whose encoding is not certain. Encoding,
byte order mark, line endings and every other byte stay as they are.

**Facts age.** The list in the project's menu marks a fact after 60 days. Removing works like adding.

Proposing and writing need write access. A device without it sees the list.

## Consequences

- A fact is part of the repository: it shows in a diff, is reviewed and shared like other changes, and
  works in a CLI that Uriel did not start.
- A running session does not see a new fact, and a worktree sees it after it is committed.
- Reverting a turn restores the files of the project, so it also takes back a fact written since.
- The server cannot tell whose words a client sends. The rule about the owner's own words is kept by
  the two apps; the screen, the confirmation and write access hold for every client.
- A line can be refused although it is harmless. The owner sees why and can word it differently.
- `.claude/CLAUDE.md`, `CLAUDE.local.md` and `AGENTS.override.md` are not considered.
