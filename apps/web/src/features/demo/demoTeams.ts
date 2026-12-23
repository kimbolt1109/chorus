import type { ModelRef, TeamRun, TeamSnapshot, TeamTask } from "@chorus/core";

export function demoTeams(at: (offset: number) => string): TeamSnapshot[] {
  const claude = { profileId: "claude", model: "opus-5.5" };
  const codex = { profileId: "codex", model: "gpt-6.2-sol" };
  const agy = { profileId: "agy", model: "gemini-4-neon-high" };
  const roster = [claude, codex, agy];
  const options = {
    conductor: claude,
    routing: {
      easy: [agy],
      medium: roster,
      hard: [codex, claude],
      hardest: [claude, codex],
      reviewers: roster,
      judges: [codex, claude],
    },
    maxParallel: 3,
    reviewersPerTask: 2,
    maxReviewRounds: 3,
    passScore: 80,
    requirePlanApproval: true,
    requireFinalApproval: true,
    checkCommand: "pnpm run test",
    usageCutoffPercent: 85,
  };

  function createTeam(
    id: string,
    goal: string,
    status: TeamRun["status"],
    titles: string[],
    completed: number,
  ): TeamSnapshot {
    const started = at(-25 * 60_000);
    const tasks = titles.map((title, index): TeamTask => {
      const taskId = "task-" + (index + 1);
      const assignee: ModelRef | null =
        status === "running" ? (roster[index % roster.length] ?? null) : null;
      return {
        id: taskId,
        runId: id,
        planned: {
          id: taskId,
          title,
          brief: title + " in the Uriel workspace.",
          dependsOn: [],
          area: [],
          kind: "implement",
          difficulty: "medium",
          topology: "solo",
          acceptance: ["Workspace checks pass"],
        },
        status:
          index < completed ? "merged" : index === completed && assignee ? "running" : "pending",
        assignee,
        workerThreadIds: [],
        activeThreadId: null,
        branch: null,
        attempts: index < completed ? 1 : 0,
        reviewRound: 0,
        result: null,
        verdicts: [],
        ...(index < completed
          ? {
              checks: [
                {
                  command: "pnpm run test",
                  passed: false,
                  tail: "FAIL src/replay/cursor.test.ts\n  expected 41 to be 42\n\nTests  1 failed | 212 passed",
                  round: 1,
                },
                { command: "pnpm run test", passed: true, tail: "Tests  213 passed", round: 2 },
              ],
            }
          : {}),
        escalation: null,
        updatedAt: started,
      };
    });
    const run: TeamRun = {
      id,
      projectId: "chorus",
      goal,
      status,
      options,
      plan: { summary: goal, tasks: tasks.map((task) => task.planned), risks: [] },
      feedback: [],
      conductorThreadId: null,
      baseRef: null,
      baseBranch: null,
      integrationBranch: null,
      summary: null,
      failure: null,
      createdAt: started,
      updatedAt: at(-60_000),
    };
    return { run, tasks, messages: [] };
  }

  return [
    createTeam(
      "event-stream",
      "Resume and backpressure for the event stream",
      "running",
      [
        "Replay cursor",
        "Snapshot window",
        "Reconnect behavior",
        "Slow subscribers",
        "Schema validation",
        "Process cleanup",
        "Integration tests",
      ],
      2,
    ),
    createTeam(
      "routing-cutoffs",
      "Usage cutoffs in the routing table",
      "awaiting_plan_approval",
      [
        "Read quota",
        "Choose threshold",
        "Route requests",
        "Handle rollover",
        "Review failures",
        "Document defaults",
      ],
      0,
    ),
  ];
}
