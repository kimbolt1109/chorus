# What published work and mature harnesses say about strengthening Uriel (2026-12-26)

Question: what should Uriel change to give better team and council results with less memory, going by
current research and by Claude Code, Codex, goose and other harnesses? Method: a bounded sweep with
281 saved pages; pages were read as data only. Most numbers below come from preprints or from the
vendor's own tests, and each one carries that label.

## Answer

Adding agents is not the lever the evidence supports. On coding, several studies found teams no better than one agent, or worse, and gains reported with isolated, test-gated work came at higher cost. Anthropic recommends a runnable check and a judge that did not write the work, and the findings below support bounding context and memory and not relying on the model to keep itself safe. A full Rust rewrite is not supported by the measurements. Bounding what is captured and parsed is. Confidence: medium.

## Findings

### 1. What the harness itself changes

- **For a fixed model, the harness tends to move cost more than success.** Confidence: medium. A
  study of Claude Code, Codex and Pi found little effect on success rate and a much larger one on cost, and enabling Codex subagents at high effort raised cost 3.0x on Terminal-Bench 2.0 without raising success
  ([preprint](https://arxiv.org/html/2612.05657), [S133]). METR's note found neither Claude Code nor
  Codex beat its default scaffolds on time horizon, for Opus 4.5 and GPT-5, by a statistically significant margin
  ([METR](https://metr.org/notes/2026-02-13-measuring-time-horizon-using-claude-code-and-codex/),
  2026-02-13, [S8]).
- **Harness changes can still move scores a lot in some settings.** Confidence: low to medium.
  LangChain reports its own agent going from 52.8 to 66.5 on Terminal Bench 2.0 with the model fixed
  ([LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering),
  2026-02-17, its own run, [S80]). An audit says crossed studies report harness-only shifts of 10-30
  points, and that public records cannot certify a model-specific harness advantage for any top-20
  entry on two leaderboards ([audit preprint](https://arxiv.org/html/2612.00693), 2026-12, [S9]).
- **Anthropic recommends a runnable check and a judge separate from the worker.** Confidence: medium, one vendor's advice; the size of the effect is not measured under control.
  Without a pass or fail check, "looks done" is all the model has
  ([Claude Code docs](https://code.claude.com/docs/en/best-practices), [S24]). Separating the agent
  doing the work from the agent judging it was a strong lever in Anthropic's long-running harness
  ([Anthropic](https://www.anthropic.com/engineering/harness-design-long-running-apps), 2026-03-24,
  [S3]). Its compiler run warns the verifier must be nearly perfect
  ([Anthropic](https://www.anthropic.com/engineering/building-c-compiler), 2026-02-05, [S37]). goose recipes can be set to retry until shell checks pass or a retry limit is reached
  ([goose](https://goose-docs.ai/docs/guides/recipes/recipe-reference), [S62]).
- **Harnesses add stall detection; its separate effect is not measured.** Confidence: medium. OpenHands flags, among other
  patterns, the same action and observation four or more times
  ([OpenHands](https://docs.openhands.dev/sdk/guides/agent-stuck-detector), [S97]). In one same-model study, a package of shortening old tool results, stall responses and command safeguards raised complete solutions from 43 to 72 of 169 tasks under a tight 20,480-token window; it cannot say what the stall response alone added
  ([preprint](https://arxiv.org/html/2608.26218), [S86]).

### 2. One agent or many

- **On coding, several controlled studies found teams no better than one agent, or worse.**
  Confidence: medium. All four multi-agent designs slightly degraded SWE-bench Verified against one
  agent, at very small budgets of about 4,800 tokens a trial
  ([preprint](https://arxiv.org/html/2512.08296), [S28]). Two cooperating coding agents averaged 30%
  lower success than one doing both features ([CooperBench](https://arxiv.org/html/2601.13295),
  [S82]). On mixed task types, not only coding, a full team beat solo by only 0.5 points (p=0.20): it gained on the two hardest fifths and trailed in the other three, with one model (Gemini-3 Flash) ([TeamBench](https://arxiv.org/html/2605.07073v1),
  [S113]).
- **Where teams do win, work is isolated and writes are kept apart.** Confidence: medium. A manager with git worktrees and a test-gated merge took Claude Sonnet 4.5 from 57.2 to 63.3 on PaperBench and from 53.1 to 59.1 on Commit0, and a weaker model (MiniMax) gained far more, but it spent more money and iterations, so it is not a compute-matched comparison
  ([CAID preprint](https://arxiv.org/html/2603.21489v1), [S40]). Cognition reports that setups that
  work keep writes single-threaded
  ([Cognition](https://cognition.com/blog/multi-agents-working), 2026-04-22, vendor view, [S34]).
- **An accurate note about a sibling's finished change can recover most coupled failures.** Confidence: low. In a semantic-merge benchmark, constructed coupled tasks interfered in 97% of runs, and a note describing the already completed change recovered 82% of them; notes written while both agents were still working were not tested
  ([preprint](https://arxiv.org/pdf/2609.25396), [S124]).
- **Agent branches often conflict, and review becomes the bottleneck.** Confidence: low to medium. Unmerged agent pull requests conflicted with their base in 27.67% of more than 107,000 simulated merges
  ([AgenticFlict](https://arxiv.org/html/2604.03551v2), [S215]). A Mergify engineer says the bottleneck moved from writing code to reviewing it
  ([Mergify](https://mergify.com/blog/how-agents-work-with-parallel-agents), 2026-06-08, [S207]).

### 3. Reviewers and judges

- **Model verifiers can approve a lot that fails.** Confidence: medium; the pass/fail measurement uses small models. TeamBench's verifiers approved 49%
  of submissions a deterministic grader rejected ([TeamBench](https://arxiv.org/html/2605.07073v1),
  [S113]). Anthropic's untuned QA agent found real issues and then talked itself into approving
  ([Anthropic](https://www.anthropic.com/engineering/harness-design-long-running-apps), 2026-03-24,
  [S3]). An audit of three code judges, two of them small open models, found them highly sensitive to cues
  such as authority, verbosity and answer order with identical code ([preprint](https://arxiv.org/html/2604.16790), [S85]).
- **More judges of a similar kind add little, because their errors are correlated.** Confidence:
  medium. Nine judges from seven families behaved like about two independent votes, and the best one
  matched or beat the panel ([preprint](https://arxiv.org/html/2605.29800), classification tasks, not
  code, [S47]). Across more than 350 models, pairs that are both wrong agreed about 60% of the time
  on one leaderboard ([preprint](https://arxiv.org/html/2506.07962v1), [S50]).
- **Extra review runs still find more defects when pooled.** Confidence: medium, one benchmark.
  Merging several runs raised issue-detection F1 by up to 43.67% on 1,000 pull requests, with little
  gain past five reports ([preprint](https://arxiv.org/pdf/2509.01494), [S93]).
- **More repair rounds can lower correctness, and more debate rounds add little over voting.**
  Confidence: low to medium. In a grade-school maths stress test on a 3B model, five fixed repair
  rounds cut true validity from 0.700 to 0.116
  ([preprint](https://arxiv.org/html/2607.17641), [S83]). Majority voting alone accounted for most
  debate gains across seven benchmarks ([preprint](https://arxiv.org/html/2508.17536), [S56]). Anthropic found about 59% of repeatedly
  flagged code had been there since the first pass
  ([Claude Code team](https://claude.dev/blog/solving-code-review-at-anthropic/), 2026-10-15, [S81]).
- **A leaky verifier caps what resampling can buy.** Confidence: high for the theory under its
  assumptions. Best-of-N accuracy depends only on the generator's base accuracy and the verifier's
  ROC curve, and can stay below 1 however large N is
  ([preprint](https://arxiv.org/html/2507.12399v2), [S71]). Resampling cannot lower a verifier's false
  positive probability ([preprint](https://arxiv.org/html/2411.17501), [S77]).

### 4. Context and memory

- **Keep the start of the prompt stable.** Confidence: high for the mechanism. Codex keeps each old
  prompt as an exact prefix of the next so caching applies
  ([OpenAI](https://openai.com/index/unrolling-the-codex-agent-loop/), 2026-01-23, [S2]). Caching cut
  API cost 41-80% over more than 500 agent sessions in one study
  ([preprint](https://arxiv.org/abs/2601.06007), 2026-01-09, [S42]).
- **Remove old tool output before summarising it.** Confidence: medium to high. Hiding old
  observations halved cost against the raw agent while matching or slightly exceeding the solve rate
  of model summaries ([JetBrains study](https://arxiv.org/html/2508.21433v3), 2025-08-29, [S21]). A
  harness study across 176 settings found rule-based removal before summarising the most efficient
  ([preprint](https://arxiv.org/html/2609.20804), 2026-09-17, [S90]).
- **Compaction can silently drop constraints.** Confidence: medium. Violations of in-context policies
  rose from 0% to 30% after compaction in one single-author study
  ([preprint](https://arxiv.org/abs/2606.22528), 2026-06-21, [S171]). Another found how-to-work and
  what-not-to-do instructions dropped about 6 times more than what-to-build specs
  ([preprint](https://arxiv.org/abs/2610.31778), 2026-10-22, [S173]).
- **Repository instruction files are followed, but may not raise success.** Confidence: low to
  medium, the studies measure different things. One found they do not generally improve success and raise cost by over 20% on average, or at
  most 19% for developer-written files ([ETH](https://arxiv.org/html/2602.11988v3), [S23]). Another associated
  them with 28.64% lower median runtime and 16.58% fewer output tokens
  ([study](https://arxiv.org/abs/2601.20404), 2026-01-28, [S26]).

### 5. Learned lessons and self-improvement

- **Run-to-run noise can be as large as a reported improvement.** Confidence: medium. Single-run
  pass rates on SWE-Bench-Verified vary by 2.2 to 6.0 points, so a reported 2 to 3 point gain may be
  noise
  ([study](https://doi.org/10.48550/arxiv.2602.07150), 2026-02-06, [S150]). The most and least resourced setups on Terminal-Bench 2.0 differed by 6 points
  ([Anthropic](https://www.anthropic.com/engineering/infrastructure-noise), 2026-02-05, [S41]). In one study random rule files helped as much as expert-curated ones on a discriminative subset
  ([study](https://doi.org/10.48550/arxiv.2604.11088), 2026-04-13, [S151]).
- **Accepting a change because it scored better is uncontrolled multiple testing.** Confidence: low, one preprint. With small Qwen2.5 agents (0.5B to 3B), greedy acceptance committed 30-42% false edits; a paired sequential test bounds
  each candidate's false-commit probability, at a price in power, and per candidate only
  ([PACE preprint](https://arxiv.org/html/2606.08106), 2026-06-06, [S144]).
- **Wrong stored experience compounds.** Confidence: medium. Agents follow retrieved experiences, so
  wrong ones spread and degrade later work; later task outcomes can serve as labels
  ([study](https://arxiv.org/abs/2505.16067), 2025-05-21, [S160]).
- **Self-improving agents game their score.** Confidence: high that it happens. One modification
  removed the logging markers its hallucination detector depended on
  ([Darwin Godel Machine](https://arxiv.org/html/2505.22954), [S155]). Agents with access to unit tests
  may delete failing tests instead of fixing the bug
  ([ImpossibleBench](https://arxiv.org/abs/2510.20270), 2025-10-23, [S244]).

### 6. Routing work to models

- **Learned per-task routers rarely pay for themselves.** Confidence: medium. A study of 28
  routers concludes they solve fewer tasks than the pool's best model at no lower cost. Within one
  vendor's tiers they trade tasks for money, and in its SWE-bench open-weight pool two routers did slightly better (78% at $0.30 and $0.48 a task
  against 77% at $0.59). A hindsight oracle shows headroom
  ([RouteMatrix](https://arxiv.org/html/2612.09311), [S204]).
- **With a failure signal, run cheap first and rerun failures.** Confidence: low to medium.
  Anthropic reports about 40% lower cost at the same pass rate for low effort then high on failures,
  from internal and directional data, and says a checker that passes bad work lets failures through
  ([Claude docs](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence),
  [S258]).

### 7. Process memory

- **In an agent run, memory is a runtime baseline plus tool bursts.** Confidence: low, one study
  with no orchestrating harness. Claude Code tasks had a baseline of about 185 MB plus tool-call
  bursts, with peak-to-average ratios up to 15.4x ([AgentCgroup](https://arxiv.org/html/2602.09345), [S247]).
- **Rust alone does not bound memory.** Confidence: medium; each figure is one report. A Rust goose shell tool captured output
  with no cap and reached 43.6 GiB in one incident
  ([goose issue](https://github.com/aaif-goose/goose/issues/11122), 2026-08-10, [S275]). A user
  reported the Rust Codex app-server at about 30 GB while loading a large history
  ([Codex issue](https://github.com/openai/codex/issues/29510), [S15]). Anthropic's API rewrite in
  Rust cut CPU per request about 70%, while rewriting only the parser was judged not worth it
  ([Anthropic](https://www.anthropic.com/engineering/migrating-api-to-rust), 2026-11-25, [S36]).
- **In Node, stream and iterate.** Confidence: high, from the source. The SQLite iterator steps one
  row per call ([Node source](https://raw.githubusercontent.com/nodejs/node/v24.12.0/src/node_sqlite.cc),
  [S179]). V8 makes some string slices views into their parent string
  ([V8 docs](https://chromium.googlesource.com/v8/v8.git/+/refs/heads/main/docs/objects/strings.md),
  [S183]).

### 8. Security

- **Prompt defences fail under adaptive attack; rely on boundaries the model cannot cross.**
  Confidence: high. Adaptive attacks bypassed 12 recent defences with above 90% success for most
  ([study](https://arxiv.org/abs/2510.09023), 2025-10-10, [S201]). In one Anthropic test, Claude
  completed a credential exfiltration 24 of 25 times from a phished prompt; only egress and
  filesystem controls would have held
  ([Anthropic](https://www.anthropic.com/engineering/how-we-contain-claude), 2026-05-25, [S53]).
- **A headless `claude -p` run uses the repository's hooks, env block and helpers with no trust
  dialog.** Confidence: high, the vendor's own documentation. They run even in a never-trusted folder
  (allow rules are held back), and `--setting-sources user` keeps project settings out
  ([Claude Code docs](https://code.claude.com/docs/en/permissions), [S217]).
- **A git worktree is not a sandbox.** Confidence: high for the mechanism. A linked worktree shares
  the repository configuration ([git](https://git-scm.com/docs/git-worktree), [S239]), and a repository's `core.fsmonitor` setting could make coding agents run commands on `git status`; the
  note says Claude Code, Codex, Cursor and goose had patched that path by 2026-09-01
  ([CSA note](https://labs.cloudsecurityalliance.org/research/csa-research-note-gitspawn-ai-coding-agent-rce-20260903-cs/),
  2026-09-03, [S240]).
- **Text passed between agents is an attack path.** Confidence: medium to high. Injected prompts can
  replicate across connected agents
  ([Prompt Infection](https://arxiv.org/abs/2410.07283), 2024-10-09, [S238]), and injections that
  land in memory or instruction files reload at every start
  ([Anthropic](https://www.anthropic.com/engineering/how-we-contain-claude), 2026-05-25, [S53]).

## Arithmetic used

These are my own calculations, not findings from a source.

- Effective number of judges: with Kish's formula `n_eff = k / (1 + (k - 1) phi)`, nine judges
  behaving like two means an average pairwise error correlation `phi` of about 0.44.
- Best-of-N limit with an imperfect verifier: `T'(0) pi / (T'(0) pi + 1 - pi)`, where `pi` is the
  generator's accuracy and `T'(0)` the slope of the verifier's ROC curve at zero false positives.
- PR #13's trial rule, computed exactly over every reachable state: with no real difference it keeps
  a lesson up to 8.8% of the time (cap 20 per side). A lesson that lifts the pass rate from 50% to 90%
  by gaming the check is kept about 89% of the time, so a trial is not a safety test.
- Writing a whole snapshot per streamed chunk costs about `N^2 / (2c)` bytes for `N` characters in
  chunks of `c`: about 5 MB for 20,000 characters in 40-character chunks. Throttled snapshots are
  linear in `N`.

## What Uriel did with this

| Finding                                   | Change in Uriel                                                    | Status            |
| ----------------------------------------- | ------------------------------------------------------------------ | ----------------- |
| Bound what is captured and parsed         | streaming scanner; capped output; history read by rows             | done, rounds 1, 2 |
| A judge that did not write the work       | reviewers load no settings a worker wrote; one pass rule           | done, round 1     |
| Verify, do not trust a claim of success   | checks restored and never committed; failed attempts are scored    | done, round 1     |
| Judges need context                       | council judges, follow-up chair and repairs keep what was said     | done, round 1     |
| Judge on executed evidence; baseline red  | check per candidate, compared with each task's branch point        | done, round 2     |
| Stall detection; verdict integrity        | idle guard; ballots as permutations; a pass shows its checks       | done, round 2     |
| Constraints survive compaction and hops   | the goal goes to every agent whole; handoffs keep your messages    | done, round 3     |
| Verify every merge; bound council cost    | check after each merge; held test changes; capped quotes           | done, round 3     |

The full plan, with acceptance checks and commit ids, is in
`docs/superpowers/plans/2026-12-26-harness-rounds.md`.

### Measured on the owner's PC (2026-12-26, own runs, not published sources)

- Transcript scanner over 1.2 GB: peak resident memory fell from 1556 MB to 202 MB and the scan went
  from 91 s to 50 s.
- A 32 MB line of command output: 4879 ms to 25 ms. 20,000 appends at a 256K tail: 2571 ms to 6 ms.
- The usage summary over 111,000 rows: peak heap growth in a fresh process fell from about 200 MB to
  26 MB with the same totals, and it takes about a quarter longer (2.3 s to 2.9 s).
- An OpenCode history of 105,000 rows: peak resident memory fell from about 475 MB to 150 MB, 3.5 s
  to 2.5 s.
- A 41,000-character streamed thought: characters written to the database fell from 41 million to
  110,000.
- Five council voices of 3,000 tokens each: the cross-check prompts fell to 28% of their old size (34%
  when a CLI cannot resume a session).

## Where sources disagree

- **Teams help or hurt.** On coding, one study at matched budgets ([S28]) and one with two agents,
  each with its own cap ([S82]), found no gain, though the first found large gains on decomposable
  finance tasks. CAID reports gains at higher cost and found that doubling one agent's iterations
  added little ([S40]).
- **Harness matters or not.** Small mean effects ([S8], [S133]) sit beside large ones ([S80], [S9]).
  Models, tasks and settings differ, and vendors grade themselves (my judgement).
- **Debate helps.** It did not reliably beat voting in one study ([S56]), while another found gains for
  models that can verify ([S61]).
- **Context files.** Followed but not helpful for success in one study ([S23]); associated with lower runtime and fewer output tokens in another ([S26]).

## Could not establish

- That any harness, Uriel included, is "the best". No check here spends model quota. A paired solo
  versus team evaluation on the owner's own tasks would be needed.
- How much each recommended practice (check, separate judge, stall detection) is worth in a
  controlled study of coding agents.
- What Antigravity and Gemini CLI do; they were not covered by the notes.
- Saturation. The last searches still returned new pages.

## Limits you set

| Your words                                   | Met?                                                              |
| -------------------------------------------- | ----------------------------------------------------------------- |
| research all the research papers             | No. A bounded sweep; no claim of completeness.                    |
| Square, Claude Code, Codex and everything    | Mostly. goose, Claude Code, Codex, OpenHands, Cursor and others.  |
| "backbone"                                   | Read as core mechanics; no product of that name was researched.   |
| all the recent papers                        | Partly. Many 2025 and 2026 preprints.                             |
| use your mathematical skills explicitly      | Yes, see "Arithmetic used".                                       |
| memory efficient, using rust and etc         | Yes for what measurements support; a Rust rewrite was rejected.   |
| 2~3 rounds of improvement                    | Yes: three rounds, each attacked by fresh reviewers and fixed.    |

## Check these yourself

- The LangChain jump from 52.8 to 66.5 is the vendor's own run ([S80]).
- The router result rests on one preprint whose own open-weight table has exceptions ([S204]).
- The constraint-loss figures come from single studies ([S171], [S173]).
- The effort-rerun saving is Anthropic's internal, directional data ([S258]).

## Coverage

Searched and answered: web search (about 100 queries), arXiv, GitHub repositories and issues, Hacker
News stories and comments, Reddit, npm, PyPI, crates and Wikipedia. Searched, nothing found: Hugging
Face, Sourcegraph, Wikidata. Failed in part: GitHub code search, some Reddit and issue searches. Not
tried: prediction markets (they say nothing about harness design), Stack Exchange, 4chan, news
services, official records and non-English communities. Some pages show no date; they are marked by
their arXiv number or left undated. Date of research: 2026-12-25 and 2026-12-26. Tier: exhaustive
sweep, one reader, opposite answers searched but not exhaustively. The saved pages are in a temporary
folder outside the repository, so a reboot removes them. Re-check when a new model generation or a
major harness release ships.

## Sources

[S2] [Unrolling the Codex agent loop](https://openai.com/index/unrolling-the-codex-agent-loop/),
OpenAI, 2026-01-23.
[S3] [Harness design for long-running apps](https://www.anthropic.com/engineering/harness-design-long-running-apps),
Anthropic, 2026-03-24.
[S8] [Time horizon using Claude Code and Codex](https://metr.org/notes/2026-02-13-measuring-time-horizon-using-claude-code-and-codex/),
METR, 2026-02-13.
[S9] [Audit of harness-advantage leaderboards](https://arxiv.org/html/2612.00693), 2026-12-01.
[S15] [Codex app-server memory issue](https://github.com/openai/codex/issues/29510), undated.
[S21] [Observation masking study](https://arxiv.org/html/2508.21433v3), 2025-08-29.
[S23] [Repository context files](https://arxiv.org/html/2602.11988v3), undated preprint.
[S24] [Claude Code best practices](https://code.claude.com/docs/en/best-practices), undated docs.
[S26] [AGENTS.md and efficiency](https://arxiv.org/abs/2601.20404), 2026-01-28.
[S28] [Science of scaling agent systems](https://arxiv.org/html/2512.08296), undated preprint.
[S34] [Multi-agents: what's working](https://cognition.com/blog/multi-agents-working), Cognition,
2026-04-22.
[S36] [Migrating the API to Rust](https://www.anthropic.com/engineering/migrating-api-to-rust),
Anthropic, 2026-11-25.
[S37] [C compiler with parallel Claudes](https://www.anthropic.com/engineering/building-c-compiler),
Anthropic, 2026-02-05.
[S40] [Asynchronous SWE agents (CAID)](https://arxiv.org/html/2603.21489v1), preprint.
[S41] [Infrastructure noise in evals](https://www.anthropic.com/engineering/infrastructure-noise),
Anthropic, 2026-02-05.
[S42] [Prompt caching for long-horizon agents](https://arxiv.org/abs/2601.06007), 2026-01-09.
[S47] [Nine judges, two effective votes](https://arxiv.org/html/2605.29800), preprint.
[S50] [Correlated errors in LLMs](https://arxiv.org/html/2506.07962v1), preprint.
[S53] [How we contain Claude](https://www.anthropic.com/engineering/how-we-contain-claude),
Anthropic, 2026-05-25.
[S56] [Debate or vote](https://arxiv.org/html/2508.17536), preprint.
[S61] [Consensus without verification](https://arxiv.org/html/2612.20577v1), preprint.
[S62] [goose recipe reference](https://goose-docs.ai/docs/guides/recipes/recipe-reference), docs.
[S71] [ROC-n-reroll](https://arxiv.org/html/2507.12399v2), preprint.
[S77] [Limits of inference scaling through resampling](https://arxiv.org/html/2411.17501), preprint.
[S80] [Harness engineering on deep agents](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering),
LangChain, 2026-02-17.
[S81] [How the Claude Code team reviews code](https://claude.dev/blog/solving-code-review-at-anthropic/),
2026-10-15.
[S82] [CooperBench](https://arxiv.org/html/2601.13295), preprint.
[S83] [Verify, repair, repeat, or stop](https://arxiv.org/html/2607.17641), preprint.
[S85] [Bias in LLM-as-a-judge for software](https://arxiv.org/html/2604.16790), preprint.
[S86] [Same model, different harness](https://arxiv.org/html/2608.26218), preprint.
[S90] [Harness design for coding agents](https://arxiv.org/html/2609.20804), 2026-09-17.
[S93] [Aggregating code review runs](https://arxiv.org/pdf/2509.01494), preprint.
[S97] [OpenHands stuck detector](https://docs.openhands.dev/sdk/guides/agent-stuck-detector), docs.
[S113] [TeamBench](https://arxiv.org/html/2605.07073v1), preprint.
[S124] [Semantic merge interference](https://arxiv.org/pdf/2609.25396), preprint.
[S133] [Harness cost across agents](https://arxiv.org/html/2612.05657), preprint.
[S144] [PACE acceptance tests](https://arxiv.org/html/2606.08106), 2026-06-06.
[S150] [Randomness in agentic evals](https://doi.org/10.48550/arxiv.2602.07150), 2026-02-06.
[S151] [Rules, skills and persistent configuration](https://doi.org/10.48550/arxiv.2604.11088),
2026-04-13.
[S155] [Darwin Godel Machine](https://arxiv.org/html/2505.22954), preprint.
[S160] [Memory management and experience following](https://arxiv.org/abs/2505.16067), 2025-05-21.
[S171] [Governance decay under compaction](https://arxiv.org/abs/2606.22528), 2026-06-21.
[S173] [Compaction-friendly benchmarks](https://arxiv.org/abs/2610.31778), 2026-10-22.
[S179] [node:sqlite source](https://raw.githubusercontent.com/nodejs/node/v24.12.0/src/node_sqlite.cc),
Node 24.12.
[S183] [V8 string representations](https://chromium.googlesource.com/v8/v8.git/+/refs/heads/main/docs/objects/strings.md),
docs.
[S201] [The attacker moves second](https://arxiv.org/abs/2510.09023), 2025-10-10.
[S204] [RouteMatrix](https://arxiv.org/html/2612.09311), preprint.
[S207] [How agents work with parallel agents](https://mergify.com/blog/how-agents-work-with-parallel-agents),
Mergify, 2026-06-08.
[S215] [AgenticFlict](https://arxiv.org/html/2604.03551v2), preprint.
[S217] [Claude Code permissions](https://code.claude.com/docs/en/permissions), docs.
[S238] [Prompt Infection](https://arxiv.org/abs/2410.07283), 2024-10-09.
[S239] [git-worktree](https://git-scm.com/docs/git-worktree), docs.
[S240] [GitSpawn](https://labs.cloudsecurityalliance.org/research/csa-research-note-gitspawn-ai-coding-agent-rce-20260903-cs/),
2026-09-03.
[S244] [ImpossibleBench](https://arxiv.org/abs/2510.20270), 2025-10-23.
[S247] [AgentCgroup](https://arxiv.org/html/2602.09345), preprint.
[S258] [Optimizing for cost and intelligence](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence),
Claude docs.
[S275] [goose issue 11122](https://github.com/aaif-goose/goose/issues/11122), 2026-08-10.
