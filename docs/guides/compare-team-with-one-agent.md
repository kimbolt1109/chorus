# Does a team beat one agent on your tasks?

`scripts/compare-team.mjs` gives the same tasks to a team and to its lead model working alone, and
counts who solves more. A check that neither side sees decides what is solved. The script runs from
the source folder, after `pnpm run build`. Nothing starts by itself: only `run` uses your quota, and it
asks first.

## 1. Write the tasks

Take 20 or more real tasks that you have already solved in Git. For each one you need:

- **base**: the commit before the work.
- **reference**: a commit that solves it.
- **goal**: what you would ask an agent to do. Say everything the hidden check looks for. A name or a
  format that only the check knows tests luck.
- **hidden check**: a command that fails on the base and passes on the reference, such as the tests you
  wrote with the solution. List its files under `hiddenFiles` and they are taken from the reference.
  Files of your own go into `hidden/<task id>/` in the experiment folder, laid out as in the project.
- **setup** (optional): run in each side's copy and again before grading, such as `npm ci`.
- **project check** (optional): the command both sides may run. The agents of a team work in fresh Git
  worktrees without the setup, so it must install what it needs, as in `npm ci && npm test`.

Write all tasks before the first run. Do not add or drop one because of who solved it. Choose tasks one
agent solves about half of the time: where both sides always win or always lose, you learn nothing.

Make a folder outside every project and put this `plan.json` in it:

```json
{
  "version": 1,
  "name": "daily team",
  "seed": "2026-12",
  "group": {
    "id": "daily",
    "name": "Daily team",
    "members": [
      {
        "id": "lead",
        "ref": { "profileId": "claude", "model": "opus", "effort": "high" },
        "seats": ["lead", "builder"],
        "strength": "heavy",
        "lens": null
      },
      {
        "id": "reviewer",
        "ref": { "profileId": "codex", "model": "gpt-6.2-sol" },
        "seats": ["reviewer", "judge"],
        "strength": "heavy",
        "lens": null
      }
    ],
    "policy": {
      "maxParallel": 2,
      "reviewersPerTask": 1,
      "maxReviewRounds": 3,
      "passScore": 80,
      "usageCutoffPercent": 85,
      "requirePlanApproval": false,
      "requireFinalApproval": false,
      "reviewIsolation": "allow_isolated",
      "budget": { "maxAgentTurns": null, "maxMinutes": null }
    },
    "advancedRouting": null
  },
  "tasks": [
    {
      "id": "retry-404",
      "repo": "C:/work/shop",
      "base": "4f1c2aa",
      "reference": "9be07d3",
      "goal": "fetchWithRetry must not retry a 404. It returns the response at once.",
      "setup": "npm ci",
      "projectCheck": "npm ci && npm test",
      "hiddenCheck": "npx vitest run src/retry.test.ts",
      "hiddenFiles": ["src/retry.test.ts"]
    }
  ]
}
```

The one agent is the member with the `lead` seat. Other settings, with their defaults: `passes` (4, how
often each task is done), `pairs` (80, the most pairs), `minutesPerSide` (60), `minutesPerCheck` (10),
`giveUp` (`"not_ahead"`; `"level"` also looks for a team that is worse, and needs more than 60 pairs), `prices` for models without a
known price and `profiles` for accounts that differ from Uriel's defaults. Never put a key in the file.

## 2. Run it

```powershell
node scripts/compare-team.mjs prepare "D:\experiments\daily"
node scripts/compare-team.mjs run "D:\experiments\daily" --dry-run --limit 2
node scripts/compare-team.mjs run "D:\experiments\daily"
node scripts/compare-team.mjs report "D:\experiments\daily"
```

`prepare` tries every check and locks the plan. The dry run plays both sides with made-up answers and
no model; its results say nothing about teams. Start `run` again after a stop and it goes on with the
next pair. After the first pair the plan cannot be changed; a changed plan is a new experiment in a new
folder.

A run stops by itself in these cases, besides Ctrl+C:

- An account reaches the group's usage cutoff. A pair with a finished team is still completed.
- An account's used quota cannot be read. If a tool never reports it, set `usageCutoffPercent` to 100
  before the first pair; then nothing is held back.
- The setup of a task fails before a side has started.
- A quota is used up, or a task of the team waits for one. The pair does not count and runs again.
- An error of a provider or the network comes back after a pause of 15 minutes. Such an error makes
  the pair run again, twice at most. The third one counts as not solved for the side it hits, so
  start again only when the trouble is over.

The agents run without asking, with the rights of your user account, as in a thread in Full mode. They
work in temporary copies, but nothing stops one from leaving its folder. The script looks through what
they opened: a side that opened the original project, its web address or the experiment did not solve
the task. It finds plain cases, not an agent that hides them.

## 3. What it costs

A pair is one run of one agent and one team run, and a team run starts several agents. At a guess of
four one-agent runs for each team run, 80 pairs use as much as 400 one-agent runs. A run stops early
when it can: after about 44 pairs on average when the team is 20 points better. `run` shows the numbers
for your plan before it asks, and uses the measured cost once it has one. API keys in your environment
are not passed on, so the tools use your plans.

## 4. Read the result

- **The team is better**: if there were no difference, a wrong winner on either side would come up in
  fewer than 5 of 100 experiments. The gain shown is usually too large after an early stop.
- **The team is not clearly ahead** or **Not settled**: use one agent, because it is cheaper. This is
  no proof that both are as good. `--keep-going` goes on after the first of the two.
- **One agent is better**: rare, because the experiment gives up first. With `"giveUp": "level"` a team
  that is 20 points worse is found in 88 of 100 experiments instead of 24. That takes a
  plan of more than 60 pairs: the rule for smaller ones always gives up half way.

With 80 pairs a team that is 20 points better is found about 9 times in 10, one that is 10 points better
about 3 times in 10. A gain of 5 points cannot be shown. These numbers hold when the sides differ on a
quarter of the pairs.

Better is not yet worth it. The report gives the price of one more solved task as a range, in runs of
one agent. Use the team for tasks that are worth more than that to you.

A result holds for these tasks, models and versions. Tokens, value and minutes are shown but not tested.
Uriel's playbook and lean team agents are off on both sides. A team whose own project check fails at the
end has delivered nothing, while one agent gets one more turn and is then graded either way.
