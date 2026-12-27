import { openQuestionsSection, type TeamRun, type TeamTask } from "@chorus/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FinalGate } from "./Gates";
import { TaskDialog } from "./TaskDialog";

const QUESTION = "OWNER-DECISION: may alpha.txt drop the BOM? I assumed yes.";

function makeTask(id: string, title: string, openQuestions: string[]): TeamTask {
  return {
    runId: "run-1",
    id,
    planned: {
      id,
      title,
      brief: "Do it.",
      dependsOn: [],
      area: [],
      kind: "implement",
      difficulty: "easy",
      topology: "solo",
      acceptance: ["It works"],
    },
    status: "merged",
    assignee: null,
    workerThreadIds: [],
    activeThreadId: null,
    branch: null,
    attempts: 1,
    reviewRound: 1,
    result: { summary: "Done.", filesChanged: [], checks: [], openQuestions },
    verdicts: [],
    escalation: null,
    updatedAt: "2026-12-06T10:10:00.000Z",
  };
}

const model = { profileId: "claude", model: "opus-5.5" };
const run: TeamRun = {
  id: "run-1",
  projectId: "chorus",
  goal: "Clean the text files",
  status: "awaiting_final_approval",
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
  integrationBranch: "chorus/run-1/integration",
  summary: "All merged. Open risks: None recorded.",
  failure: null,
  createdAt: "2026-12-06T10:00:00.000Z",
  updatedAt: "2026-12-06T10:20:00.000Z",
};

afterEach(cleanup);

describe("a worker's open questions", () => {
  function openDialog(task: TeamTask) {
    render(
      <TaskDialog
        task={task}
        run={run}
        providers={[]}
        busy={false}
        onClose={vi.fn()}
        onAssign={() => Promise.resolve(true)}
        onRetry={() => Promise.resolve(true)}
        onSkip={() => Promise.resolve(true)}
      />,
    );
  }

  function openFinalGate(tasks: TeamTask[], feedback: string[] = [], summary = run.summary) {
    render(
      <FinalGate
        run={{ ...run, feedback, summary }}
        tasks={tasks}
        providers={[]}
        busy={false}
        onFinish={() => Promise.resolve(true)}
        onFeedback={() => Promise.resolve(true)}
      />,
    );
  }

  it("stand in the task dialog", () => {
    openDialog(makeTask("t1", "Strip the marks", [QUESTION]));
    const list = screen.getByRole("list", { name: "Open questions" });
    expect(within(list).getByText(QUESTION)).toBeTruthy();
  });

  it("leave no empty heading in the dialog of a task without any", () => {
    openDialog(makeTask("t1", "Strip the marks", ["  "]));
    expect(screen.queryByText("Open questions")).toBeNull();
  });

  it("are listed per task at final approval, before the owner merges", () => {
    openFinalGate([
      makeTask("t1", "Strip the marks", [QUESTION]),
      makeTask("t2", "Sort the lines", []),
      { ...makeTask("t3", "Rename the files", ["Which names?"]), status: "skipped" },
      { ...makeTask("t4", "Split the files", ["How many parts?"]), status: "cancelled" },
    ]);
    const section = screen.getByRole("region", { name: "Questions the agents left open" });
    expect(within(section).getByText("Strip the marks")).toBeTruthy();
    expect(within(section).getByText(QUESTION)).toBeTruthy();
    expect(within(section).queryByText("Sort the lines")).toBeNull();
    // Skipped and cancelled work is not in the branch, so its questions no longer matter.
    expect(within(section).queryByText("Which names?")).toBeNull();
    expect(within(section).queryByText("How many parts?")).toBeNull();
  });

  it("are not listed a second time in the summary above them", () => {
    const tasks = [makeTask("t1", "Strip the marks", [QUESTION])];
    openFinalGate(tasks, [], `All merged.\n\n${openQuestionsSection(tasks)}`);
    expect(screen.getByText("All merged.")).toBeTruthy();
    expect(screen.getAllByText("Questions the agents left open")).toHaveLength(1);
    expect(screen.getAllByText(new RegExp(QUESTION.slice(0, 12)))).toHaveLength(1);
  });

  it("are not called unanswered once the owner has sent feedback", () => {
    const tasks = [makeTask("t1", "Strip the marks", [QUESTION])];
    openFinalGate(tasks);
    expect(screen.queryByText(/feedback may have settled/)).toBeNull();
    cleanup();

    openFinalGate(tasks, ["About alpha.txt: no, keep the BOM."]);
    const section = screen.getByRole("region", { name: "Questions the agents left open" });
    expect(within(section).queryByText(/Nobody has answered/)).toBeNull();
    expect(within(section).getByText(/feedback may have settled some of these/)).toBeTruthy();
    expect(within(section).getByText(QUESTION)).toBeTruthy();
  });

  it("fold away after the first five of a task", () => {
    const questions = Array.from({ length: 7 }, (_, index) => `Question ${index + 1}?`);
    openFinalGate([makeTask("t1", "Strip the marks", questions)]);
    const more = screen.getByText("2 more").closest("details");
    if (more === null) throw new Error("expected the rest to be folded away");
    expect(more.open).toBe(false);
    expect(within(more).queryByText("Question 5?")).toBeNull();
    expect(within(more).getByText("Question 6?")).toBeTruthy();
  });

  it("add nothing to final approval when there are none", () => {
    openFinalGate([makeTask("t1", "Strip the marks", [])]);
    expect(screen.queryByText("Questions the agents left open")).toBeNull();
  });
});
