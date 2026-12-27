import { core } from "./core.mjs";
import { changedFiles, fileInCommit } from "./git-trees.mjs";

const REPLAY_MODEL = "replay-fast";
/** What each made-up turn uses, so that a team costs more than one agent here too. */
const TOKENS = { type: "tokens", inputTokens: 1000, outputTokens: 200, cachedInputTokens: 400 };

/** The same plan on made-up models: every account keeps its kind, but the replay provider answers. */
export function toDryPlan(plan) {
  const { group } = plan;
  const toReplay = ({ profileId }) => ({ profileId, model: REPLAY_MODEL });
  return {
    ...plan,
    profiles: [],
    prices: {},
    group: {
      ...group,
      members: group.members.map((member) => ({ ...member, ref: toReplay(member.ref) })),
      policy: { ...group.policy, usageCutoffPercent: 100 },
      advancedRouting: null,
    },
  };
}

/**
 * Plays the agents of a dry run. A side that is meant to solve its pair writes the files of the
 * reference commit; the other one writes a file that no check looks at.
 *
 * @param {{ seed: string, commits: Record<string, { base: string, reference: string }>,
 *   rates: Record<"team" | "one", number> }} options
 */
export function createDryRun({ seed, commits, rates }) {
  let pairIndex = 0;
  return {
    startPair: (index) => {
      pairIndex = index;
    },
    goalOf: (task) => `${task.goal}\n\n${markerOf(task)}`,
    scenarios: (task, side) => {
      const solves = core.drySolves(seed, pairIndex, side, rates[side]);
      const files = solves
        ? filesOfReference(task, commits[task.id])
        : [{ path: "dry-run-note.txt", content: "This side was meant to fail.\n" }];
      const paths = files.map(({ path }) => path);
      const work = { summary: "Dry run.", filesChanged: paths, checks: [], openQuestions: [] };
      return [
        answer("review", "chorus-verdict", [], "chorus-verdict", REVIEW),
        answer("plan", "chorus-plan", [], "chorus-plan", planOf(task, paths)),
        // The task's marker is also in the prompts of the judge and of the closing summary.
        answer(
          "work",
          `^(?![\\s\\S]*chorus-judge)(?![\\s\\S]*The team has finished)[\\s\\S]*${markerOf(task)}`,
          files.map((file) => ({ type: "file_change", ...file })),
          "chorus-result",
          work,
        ),
      ];
    },
  };
}

const REVIEW = { decision: "pass", score: 90, summary: "Dry run.", issues: [] };

/** One task, so that a dry run stays short; its brief carries the marker to the worker. */
function planOf(task, area) {
  const planned = {
    id: "work",
    title: "Do the work",
    brief: markerOf(task),
    dependsOn: [],
    area,
    kind: "implement",
    difficulty: "medium",
    topology: "solo",
    acceptance: ["The work is done"],
  };
  return { summary: "Dry run.", tasks: [planned], risks: [] };
}

function answer(id, match, steps, tag, value) {
  const text = `\`\`\`${tag}\n${JSON.stringify(value)}\n\`\`\``;
  return {
    id: `dry-run-${id}`,
    title: `Dry run ${id}`,
    match,
    steps: [...steps, TOKENS, { type: "text", text }],
  };
}

/** Ends in a word, so that `task-1` is not found in the prompts of `task-10`. */
function markerOf(task) {
  return `Dry run of the task ${task.id} only`;
}

/** Replay can only write text, so a deleted or binary file of the reference is left as it was. */
function filesOfReference(task, { base, reference }) {
  return changedFiles(task.repo, base, reference).flatMap(({ path, isDeleted }) => {
    const bytes = isDeleted ? null : fileInCommit(task.repo, reference, path);
    if (bytes === null || bytes.includes(0)) return [];
    return [{ path, content: bytes.toString("utf8") }];
  });
}
