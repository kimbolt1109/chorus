import type { TeamMessage, TeamRun } from "@chorus/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TeamFeed } from "./TeamFeed";

const model = { profileId: "claude", model: "opus-5.5" };

function aRun(status: TeamRun["status"]): TeamRun {
  return {
    id: "run-1",
    projectId: "p1",
    goal: "Clean the text files",
    status,
    options: {
      conductor: model,
      routing: {
        easy: [model],
        medium: [model],
        hard: [model],
        hardest: [model],
        reviewers: [model],
        judges: [model],
      },
      maxParallel: 3,
      reviewersPerTask: 1,
      maxReviewRounds: 3,
      passScore: 80,
      requirePlanApproval: true,
      requireFinalApproval: true,
      checkCommand: null,
      usageCutoffPercent: 85,
    },
    plan: null,
    feedback: [],
    conductorThreadId: null,
    baseRef: null,
    baseBranch: "main",
    integrationBranch: null,
    summary: null,
    failure: null,
    createdAt: "2026-12-06T10:00:00.000Z",
    updatedAt: "2026-12-06T10:20:00.000Z",
  };
}

function show(message: Partial<TeamMessage>, status: TeamRun["status"] = "running") {
  const said: TeamMessage = {
    id: "m1",
    runId: "run-1",
    from: { role: "user", label: "User", threadId: null },
    to: "all",
    text: "Use tabs",
    at: "2026-12-06T10:10:00.000Z",
    ...message,
  };
  render(
    <TeamFeed
      run={aRun(status)}
      tasks={[]}
      messages={[said]}
      busy={false}
      onPost={vi.fn(async () => true)}
    />,
  );
}

afterEach(cleanup);

describe("a message to the team", () => {
  it("says that it waits until an agent has been given it", () => {
    show({ deliveredTo: [] });
    expect(screen.getByText("Waiting for the next agent")).toBeTruthy();
  });

  it("says how many agents have it", () => {
    show({ deliveredTo: ["th-1"] });
    expect(screen.getByText("Given to 1 agent")).toBeTruthy();
    cleanup();
    show({ deliveredTo: ["th-1", "th-2"] }, "completed");
    expect(screen.getByText("Given to 2 agents")).toBeTruthy();
  });

  it("does not go on promising an agent once the run is over", () => {
    show({ deliveredTo: [] }, "completed");
    expect(screen.getByText("No agent was given this")).toBeTruthy();
  });

  it("says nothing of the kind on notes and on messages from before this was kept", () => {
    show({});
    expect(screen.queryByText(/agent$/)).toBeNull();
  });
});
