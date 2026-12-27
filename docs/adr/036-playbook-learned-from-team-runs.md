# ADR 036: Uriel learns lessons from its own team runs, and keeps only the ones that measurably help

Date: 2026-12-23
Status: accepted

## Context

Uriel's team engine started every run from the same fixed prompts. What reviewers found, which checks
failed and what the owner sent back was stored with the run and never used again.

Three published harnesses show how to use it, and where it goes wrong:

- **Harness²** (Google, [arXiv 2610.14224](https://arxiv.org/abs/2610.14224)) leaves the model alone and
  edits the text around it: propose one general and one domain edit, probe them against a reference on
  the same task, compose what worked, and carry lessons to later tasks. Its authors list two gaps:
  results move with run-to-run noise, and the library is never pruned.
- **RRSI** (Google, [arXiv 2609.24972](https://arxiv.org/abs/2609.24972)) shows that such loops overfit
  the tasks they learned from. It limits how much may change at once, screens edits that carry
  task-specific detail, measures the noise first and remembers rejected ideas.
- **Cortex** ([arXiv 2610.14216](https://arxiv.org/abs/2610.14216)) keeps a rule for a coding agent only
  after comparing runs with and without it, and credits a rule only where it was really in the prompt.

Those systems replay benchmark tasks many times. Uriel's owner has a subscription limit and real work,
so the comparison has to come out of the runs that happen anyway.

A second gap made any measurement weak: reviewers were told which checks passed by the worker itself.

## Decision

- **A lesson is one instruction** of at most 240 characters for the planner or the builders, for one
  project or for all of them. It is text in a prompt and nothing else.
- **The measure stays out of reach.** Reviewers, judges, check commands, pass scores, permissions and
  approval gates cannot be changed by a lesson, and neither reviewers nor judges are told that lessons
  exist. A loop that could edit its own judge would learn to please it.
- **Proposing:** when a run reaches its final gate or fails, and a task failed its first review, its
  check failed or the owner sent the run back, one read-only turn on the run's lead model gets the
  stored facts and answers with at most two lessons: any project, this project. It runs in an empty
  folder. A clean run costs nothing, and the same evidence is never paid for twice.
- **Screening** (`lessonScreen.ts`) refuses a lesson that weakens a test, check or review, reports
  success, reaches the network, names a task, commit or path of this run, or repeats a known one,
  retired ones included. Lesson text comes from a model that read other agents' output, so it is
  treated as untrusted.
- **Trying:** a lesson on trial goes to one side of a comparison. Solo, debate and pipeline tasks are
  assigned in balanced pairs; the attempts of a best-of-N task alternate, so the judge compares the
  same task with and without it. A task passes when every first-round reviewer passes it with a high
  enough score and Uriel's own check did not fail.
- **Deciding** is arithmetic, not a model: with 6 or more results on each side, keep at 98.5%
  probability that the pass rate is higher and drop at 30% or below. At 30 on each side the trial
  ends: keep at 95%, else drop. Looking after every task finds false winners, so the rule was
  computed exactly: a useless lesson is kept less than 9% of the time; one that drops the pass rate
  from 50% to 45% is kept 5% of the time, and from 50% to 35% less than 2%; one that lifts it from
  50% to 90% is kept in 96% of trials, and from 50% to 70% in 49%.
- **A best-of-N contest gives one result.** One attempt winning means the others lost. Counting every
  attempt kept useless lessons 21% of the time. It is recorded after the winner's first review and
  check, and counts as passed only if the winner passed them, so a judge cannot be won by a better
  report alone. The judge reads each attempt's diff and Uriel's check result, anonymised and in a
  seeded order. A failing check rules an attempt out only when another attempt passes it and the
  failure is not the one its starting commit already has (see below), because what an agent happened
  to install in its own folder must not pick the winner.
- **Who decides:** `preferences.playbookMode`. `suggest` (default) waits for the owner. `auto` starts
  trials for builder lessons about one project. A lesson for every project always waits, because it
  carries text from one repository into all the others. So does a planner lesson: a run makes one plan,
  so there is nothing to compare it with.
- **Limits:** three trials at once where they overlap, eight lessons in use per prompt, 200 lessons kept.
- **The check command runs before each review round** on the task's worktree. Reviewers get the result,
  and it is stored on the task. It informs the review and does not replace it, because a check that was
  already broken would send every task back. `checkBeforeReview: false` turns it off for a run.
- **When a task fails the check**, Uriel also runs it on the commit that task branched from, in a
  fresh folder, once per commit and command; a result that timed out is not kept. A task is excused
  only when it fails **the same way** (`failsTheSameWay` in core): with colours, folder names, timings
  and clocks taken out, every line of its output that names a failure must be in the base output at
  least as often, and when no line names one the two outputs must be equal. Reviewers are told it was
  already failing only then. A base that fails differently is reported as such, with the failure left
  on the task: the fresh folder has no installed dependencies, so its failing alone proves nothing. A
  task's already-there failure is not scored and is left out of reflection, so that one broken test
  does not score every side of every trial zero; every other result is scored, a pass included.
- **Two gates need no reviewer.** The round runs with `reviewersPerTask: 0` too, so the check still
  runs, and an implementation task whose branch holds no change fails the round without a reviewer.
  That second gate applies to the first round, and later only while the worker gives no reason in
  `openQuestions`. A stated reason goes to the reviewers, since some tasks rightly need no change;
  with no reviewers it passes.
- **Storage** is the existing key-value table. A task records which lessons each worker thread got.
  `apps/server/src/domain/playbook` implements `LessonGuidePort` from the team engine, and an error in
  it is logged and never reaches a run.

## Amended 2026-12-27: where a trial stops

The first rule kept at 97.5%, dropped at 10% and stopped at 20 on each side. It found the lesson that
lifts the pass rate from 50% to 70% in 40% of trials and the one from 50% to 90% in 89%. The new
numbers cost nothing in useless lessons kept (8.4% at most, over every base rate from 1% to 99%) and
find more of both, because a hopeless trial now ends early and a promising one runs on. A useless
lesson still takes about 31 tasks on average at a 60% pass rate; the longest trials take 60 tasks.

A looser rule (97.5%, 30% and 90% at the end) would gain more if a useless lesson costs only its place
in the prompt, but it keeps about 13% of them. The 9% limit is a choice, not a result.

Settled lessons keep the decision they were given. A running trial at 30% or below settles at its next
result.

## Consequences

- With no lessons, every prompt is byte for byte what it was.
- "The same way" is a comparison of text, built to err towards "not the same": output with random
  values in it (ports, temporary folders) reads as a different failure, and is then scored. A check
  that fails with no output at all reads as the same.
- A project with a check command now runs it once more per review round. That costs time on slow suites,
  and a suite that cannot run twice at once may fail when several tasks finish together: run fewer
  tasks at once, or turn the check off for the run.
- A trial needs 12 matching tasks at least, and a lesson with a small effect usually ends as "no clear
  difference" or "unlikely to help". That is the price of not keeping lessons that only seem to help.
- A lesson kept by a trial is not measured again. Retire it by hand when the project outgrows it.
- "Passed review the first time" trusts the reviewers. A lesson can still win by making work look better
  to them, which is why the check result counts too.
- Not built: replaying a finished task on purpose to test a lesson faster (Harness²'s probe). Worker
  threads store their base commit, so it is possible; it would spend the owner's quota on work already
  done. Ordinary threads neither teach nor receive lessons.
- Verified with scripted agents through real Git worktrees, and with the built server and both apps.
  Not verified: the quality of lessons that a real model writes (HUMAN_WORK_LIST.md).
