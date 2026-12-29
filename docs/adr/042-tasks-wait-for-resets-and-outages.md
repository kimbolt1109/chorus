# ADR 042: A task waits for a reset or an outage, and leaves some quota to its owner

Date: 2026-12-27
Status: accepted
Amends [ADR 004](004-scheduler-test-layout-and-liveness.md) and
[ADR 011](011-cross-provider-review.md)

## Context

A team runs for hours, often while nobody looks. Three things that end by themselves used to stop it:

- **No quota left.** A task was handed to its owner at once, also when the provider had said when it
  would have quota again. A worker that ran into its limit lost its session, and the retry its review
  rounds and verdicts.
- **A provider that is down.** An error was tried again once, seconds later. An outage of ten minutes
  gave every running task up.
- **One number for every window.** "Stop at 90%" holds a team back six minutes before the week ends,
  and lets it use 89% on the first day. A full week of Opus also closed the account for Sonnet and
  Haiku.

## Decision

### Waiting for a reset

**The scheduler is told the time** and never reads a clock. For the accounts a step may use, it knows
one of three things: one is open, the first one opens at a time, or nobody can say. A window whose
reset has passed counts as open until the next reading.

**With a known time the task is parked, not escalated.** `parked` on the task says until when, for
which account, and whether only the run's own limit is in the way. The task keeps its status, its
rounds and its verdicts. It holds no session slot and no files, and goes on only when nobody else has
its files. The same rule holds for a worker, a judge, a stage of a pipeline and a reviewer, and for a
task that needs more workers than the open accounts can field. A round is not closed without a
reviewer that ran out of quota.

**It wakes one minute after the reset, at the earliest five minutes from now.** The quota is read,
then the scheduler is asked. If the account is still closed, the task waits again. After three waits
without a turn between them it goes to the owner. No promise is held for hours: the time is stored
with the task, so a restart changes nothing.

**A limit hit during a turn** is remembered beside the readings, because a reading can be ten minutes
old. The work so far is committed. If another account is open, a fresh session there goes on from the
branch with the rounds and verdicts so far. If none is, the same session goes on after the reset.

**When such a limit ends.** If the provider names no end, the quota is read. A window at 100% is waited
for to its reset. One at 90% or more is waited for an hour at most, because too many requests within
seconds look the same. Otherwise the end is unknown, which counts for one hour. A limit is over early
when a window that read as full until its end has room again. A reading with room is no proof by
itself: it may be old, or the limit may be one that the provider does not list. When the owner tries a
task again, all limits of its account are forgotten, and a turn finds out.

**The owner is still told at once**, once for each account and reset, with what they can do: use the
account anyway if only the run's own limit is in the way, give the task to another account, skip it,
or stop the run. A wait of more than six hours has the weight of an escalation.

**Without a time nothing changes**: the task goes to the owner. It then carries
`escalationCode: "no_quota"`, so that programs need not read the English text. The team experiment
uses it. It counts a parked task as "no quota" too, stops and voids the pair, and never sits in a wait.

### Waiting for a provider

**An outage is what the provider says is one**: Claude's 500, 502, 503, 504 and 529, Codex's own
kinds for an overloaded or unreachable server, and the connection that Codex says it lost. Only such a
failure closes the account for others. A turn that went silent is none; it keeps its single retry.

**The turn is tried again** after 10 seconds, 1 minute, every 5 minutes for two hours and every 15
minutes up to eight, each give or take 20%. Then the task goes to the owner. Any other error ends the
series, and a usage limit moves the task to the rule above. The first retry sends the message again.
Later ones only ask the session to go on, if it has the message already.

**One turn asks for all.** The others on the account start when it gets through. From the 1-minute
wait on a waiting turn gives its slot back. The owner is told at the first 5-minute wait.

**A turn that fails although the account answers others is no outage.** After an answer to somebody
else each waiting turn tries once at once. One that fails again waits by itself, by its own count and
its own eight hours, and holds up nobody. The owner is told once more, about that turn. If everybody
has left the line, for example because the run was stopped, a turn that begins then tries at once.

**An agent that stops by itself is no outage** (amended 2026-12-28). A command-line tool that dies, or
that Uriel loses touch with, fails with a retryable `transport_error` that nobody marked as an outage.
It used to count as one, so a tool that died at every start of one task closed the account for the
whole run, for up to eight hours. Now that turn waits by itself: 10 seconds, 1, 5, 10 and 15 minutes,
each give or take 20%. Then it is given up, after six tries in about half an hour, because waiting
seldom mends a broken tool. It closes no account and ends no outage of others. Its slot goes back from
the 1-minute wait on, and the owner is told once, at the 5-minute wait, that this agent stopped. A turn
in which somebody waits for the answer keeps its single retry.

**A merge that was cut short is only made again** (amended 2026-12-28). When a conflict resolver ran out
of quota, waited in an outage, or git failed, the task was marked as one that cannot be merged, and a
retry threw its reviewed work away. Now a retry merges the same commit again, with a resolver of the
account the owner picked or of one that is open. With a note, a worker goes on from the branch. A task
starts over only when a resolver finished its turn and the conflict was still there.

### Leaving some to the owner

`usageReserve: "auto"` stands beside `usageCutoffPercent`. With `share` the part of the window that is
still ahead and `n` the team sessions on the account, a new task starts while

| Window  | used percent is below  |
| ------- | ---------------------- |
| Weekly  | 98 - 35 x share - 0.7n |
| 5 hours | 95 - 20 x share - 4n   |

- It is for tasks that start. A review or a fix of work in progress is held back only at the number,
  which is 90 beside the reserve.
- A window without a reset time or of another length follows the number.
- A window of which less than 1% is used is never closed.
- If the reserve holds a task back, the task waits for the moment the line reaches it. If only the
  sessions that run hold it back, it waits for one of them to end.
- Accounts of the same tool with the same model and effort are used in the order of what would be
  lost first: the most percent left for each hour to the reset. Other models keep the owner's order.
  A task stays on the account it began on.

**A week for one model family holds back only that family.** Its name is in the id of the window. An
entry such as Claude's "default" counts as the model it stands for now. A model whose family nobody
can tell is held back by the week of every family.

**Who has it.** Only new groups and teams that nobody has set up. A saved group, a saved run and a
number in a request mean exactly that number, as before, and their accounts are used in the order of
the list. The owner turns the reserve on or off in the team's options.

## Why a second field

The brief asked for a cutoff that is a number or `"auto"`. Clients of an earlier version read the
cutoff as a number and would refuse the whole run. They skip a field they do not know, and still show
the number that applies to work in progress.

## What changed in earlier decisions

- ADR 004 said that a ready task whose accounts have no quota is escalated. Now this holds only when
  nobody can say when quota comes back. The scheduler stays live in a wider sense: every idle run
  with a ready task has an action or a stored time at which it is asked again.
- ADR 011 said that a task escalates when all its reviewers are out of quota. Now it waits for the
  first reset. Reviewers still have to come from another provider.

The reason is what the owner loses. An escalation at night costs the hours until they look, although
the only thing to do is wait.

## Limits

- The numbers of the reserve are a judgement, not a measurement. Uriel does not learn how fast its
  owner uses an account.
- A conductor that runs out of quota while it plans still fails the run. ADR 040 lets it go on.
- Merge helpers and the run's learning do not wait. They are not tasks and act as before.
- The attempts a judge compares are kept in memory, so a restart while a judge waits for quota makes
  the task start again, as it did before.
- Tools whose errors name no kind of failure keep the single retry.
- An accepted wait is as good as the provider's reset time. If it is wrong three times, the task goes
  to the owner.
