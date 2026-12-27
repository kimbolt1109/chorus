# Decision rules, derived and checked (2026-12-26)

Uriel decides many things with fixed numbers: when to rest a session, how many agents to start, when a
lesson has proven itself, how many voices a council needs. This study asked of each number: is there a
better rule, how much would it gain, and what is the worst it could do?

## Method

- Seven areas. In each, one agent derived rules and computed today's and the proposed performance. A second
  agent then derived the same rules again with its own code, without trusting the first.
- A rule was accepted only if the gain is large enough to notice, the worst case under wrong assumptions is
  known, and the data it needs exists. The owner makes a few runs a week with 2 to 12 tasks each, so a rule
  that needs hundreds of samples was refused.
- "Exact" means enumeration or a closed formula. "Simulated" means drawn at random, with a standard error.
- Inputs such as turn lengths, message lengths and pass rates are assumptions unless a line says "measured".
  The results say how rules compare under those assumptions. They are not measurements of the owner's work.

Mathematics cannot show that Uriel is the best harness. It can show which of two rules is better under
stated assumptions, and it can design the experiment that would settle the rest (last section).

## Rules that change

| Rule | Today | New | Gain | Limit or worst case |
| --- | --- | --- | --- | --- |
| Short memory and a task that needs two agents | Handed to the owner for good | The two attempts run one after another | 41-48% of simulated runs that start with 2.0-2.8 GB free no longer stop for the owner | Slower only while memory stays short |
| Resting sessions nobody will use next | After the idle time | At once, and memory is read again every 30 s while work waits | Runs starting with 2.0-2.5 GB free end 4-25% sooner | No effect above 5 GB free |
| Council voices | Full sessions | Lean sessions | Five voices at 4 GB free: chance of running out falls from 50% to 0.0% | Voices lose the owner's own hooks, plugins and servers |
| Signs of life | Only normal events | Retry and thinking notices count too, for at most 60 minutes | Live turns stopped by mistake fall from 2.0 to 0.36 per 1,000 in the middle case | Limits of 30 and 120 minutes stay |
| Trial of a lesson | 6 to 20 per side, keep at 0.975, drop at 0.10 | 6 to 30 per side, keep at 0.985 (0.95 at the end), drop at 0.30 | Exact: a lesson that lifts 50% to 70% is kept 49% of the time instead of 40%; useless ones at most 8.4% instead of 8.8% | Good lessons at a 90% base rate take 47 tasks instead of 37 |
| Suggested models | A model without a score ranks last | It counts as a bare pass, 80 | One poor score no longer locks the others out; +0.5 to +5.8 points at best, less when scores sit near 90 | A reviewer's opinion, not proof of better work |
| A reviewer who fails to answer | The owner is called | If another reviewer already rejected the work, it goes back | At a 5% loss rate, owner calls fall by about a sixth with three reviewers | None: one more verdict cannot turn a rejection into a pass |
| Ranking after a lost ballot | Sum of points | Points per ballot | The voice whose ballot was lost no longer leads by accident; the best answer leads 14-19 points more often | No change when no ballot is lost |
| Default council size | 5 voices | 3 voices | 36% fewer turns | 0.5 to 2.1 points less accurate at the measured correlation between models |
| Seating reviewers | A round waits until all can sit | One by one | Runs end 5-11% sooner with three slots | Little effect from six slots up |
| A task counts as merged | After its check | After the merge; the check still runs | 2-5% sooner when checks take 2 to 10 minutes | A dependant may start on a red base, as other tasks already do |
| Overlapping tasks | Area released before the merge | Held until merged | No start on stale files | Needs the rule above, or it costs time |
| A new red check | Believed | Run once more if it took at most 4 minutes (2 before a review) | Mean regret about 0.7 minutes per red check, against 2.0 today | Longer checks as today |
| Output shown to reviewers and judges | The last 4,000 characters | The end plus the lines where failures begin | Measured on real build logs: the first failing line is visible 7.5 to 11 points more often | Shows where a failure begins, not all of it |
| Diffs shown to a judge | In path order until full | Every file up to a common limit | Measured on this repository: 24 to 34 points more of the changed files are visible | A few points fewer of all changed lines |
| Quota used up | The owner is called | The task waits for the reset | Exact, 5-hour window: 1.5 hours less standstill if the owner is away half the time, 2.9 if always | With the owner at the desk: nothing |
| Reserve kept for the owner | A fixed 85% or 90% | More at the start of a window, less near its end | About 3% more value from the quota; 8% if the owner's own use were known | Under heavy demand held-back team work waits 70 hours on average instead of 49 |
| Provider outage | One retry after 10 s | Retries for hours, further and further apart | Recovers 95% of recorded outages without the owner, if "recovering" counts as over | Depends on how the provider reports the end |

## Numbers that stay, and why

- **700 MB per agent and 1,500 MB in reserve.** An agent's own memory is far smaller, but the commands it
  runs are not. Charging the measured 178 to 350 MB would raise the chance of running out from 1-2% to 2-14%.
- **Rest after 5, 10 or 30 minutes.** The cost curve is flat around these values.
- **Eight lessons in a prompt, three on trial at once.** Neither limit binds at the owner's pace.
- **Two reviewers who must both pass.** The best rule in 97% of the cases tried when a missed defect costs
  five times a needless rework.
- **A check after every merge.** Batching saves runs only when merges queue up, and they do not.
- **Plan order for starting tasks.** Critical-path order gains up to 4-5% on wide plans only if difficulty
  predicts duration, and makes one run in five slower.
- **Always-valid sequential tests for lessons.** At the same error rate they do as well as the exact rule
  above, not better.

## Not built yet

- **One attempt at a time in best-of-N**: 21 to 37% less quota, but only safe when the project's check decides
  the task. Agents already run that check themselves, so passing it says little.
- **A stronger model for the last fix**: about 8 to 10% cheaper in the model, on evidence from one benchmark.
- **Opening a rested session while the owner types**: worth about a minute a day; the reopening time of each
  CLI has to be measured first.
- **Forecast of whether a run fits the quota**, **cross-check only on a split**: they need records that do not
  exist yet.

## Where the program differs from the derived rule

The rules above are built (round 4). They needed four changes that the model did not foresee:

- **The reserve is a field of its own** (`usageReserve`) beside the fixed percentage, and only new groups and
  runs have it. Older clients read the percentage as a number and would refuse the whole run otherwise.
- **A window of which less than 1% is used is never closed.** The formula can ask for that at the start of a
  window with many sessions, and a provider that reports nothing yet looks the same.
- **A limit hit during a turn is waited for to its reset only when the window reads 100%.** At 90% or more it
  is waited for an hour at most: too many requests within seconds look the same as an empty account.
- **Only what a provider itself calls an outage holds back the whole account.** An agent whose program keeps
  stopping is tried six times in about 31 minutes, by its own count, and blocks nobody. The study had treated
  both as one kind of failure.

## The experiment that would settle it

Whether a team beats one agent on the owner's own work can be measured:

- 20 tasks, each done by the default team and by its lead model alone, up to 4 passes, at most 80 pairs. Both
  sides start from the same commit in a copy without history. A hidden check decides.
- With `w` pairs only the team solved and `l` only the single agent solved: stop for the team when
  `w >= 2l + 8`, for the single agent when `l >= 2w + 8`. Give up at 30 pairs if `w <= l`, at 50 if `w <= l + 3`.
- The chance of a false winner is at most 4.26% in either direction, however long it goes on (exact).
- It finds a gain of 20 points about 85 to 90 times in 100, with 44 pairs on average. It will usually miss a gain
  of 10 points and cannot show 5.
- 44 pairs cost roughly 220 single-agent runs if a team costs four times as much; the full 80 pairs, 400.

## Sources

Read by the research agents unless marked "abstract only". They support the methods; the numbers above come from
our own computation.

- Sequential tests: [Ville's inequality and test martingales](https://arxiv.org/pdf/2210.01948),
  [paired e-processes for agents](https://arxiv.org/pdf/2606.08106),
  [fixed tests made valid at any time](https://arxiv.org/pdf/2501.03982)
- Evaluation design: [paired differences](https://arxiv.org/pdf/2411.00640),
  [tasks as clusters](https://arxiv.org/pdf/2612.17256),
  [how agents find the answer in a repository's history](https://cursor.com/blog/reward-hacking-coding-benchmarks)
- Councils: [error correlation between model families](https://arxiv.org/html/2605.29800),
  [ranking from incomplete ballots](https://arxiv.org/pdf/2204.05742)
- Best of N: [limits with an imperfect verifier](https://arxiv.org/html/2507.12399v2),
  [Weitzman's rule](https://business.columbia.edu/sites/default/files-efs/pubfiles/27374/Pandoras_box.pdf)
- Memory and admission: [chance constraints](https://arxiv.org/pdf/1705.09335),
  [caching and rental](https://arxiv.org/pdf/cs/0205033)
- Quota: [Littlewood's rule](https://zenodo.org/records/23128039/files/littlewood-home-battery.pdf),
  [recovery times of model APIs](https://arxiv.org/pdf/2501.12469)
- Build logs: [LogChunks](https://zenodo.org/records/3632351),
  [group testing](https://arxiv.org/pdf/2102.03652),
  [reruns at Google](https://doi.org/10.1109/icst57152.2023.00041) (abstract only)
- Fair shares: [max-min fairness](https://infoscience.epfl.ch/record/90817/files/mmf-ton.pdf)
