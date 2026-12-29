import type { TeamRun, TeamTask } from "@chorus/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TaskDialog } from "./TaskDialog";

const HOUR = 60 * 60_000;

afterEach(cleanup);

function openWaiting(canStartAnyway: boolean) {
  const opensAt = new Date(Date.now() + 2 * HOUR).toISOString();
  const task = {
    id: "t1",
    planned: {
      id: "t1",
      title: "Strip the marks",
      brief: "b",
      dependsOn: [],
      kind: "implement",
      difficulty: "easy",
      topology: "solo",
      acceptance: [],
    },
    status: "ready",
    assignee: null,
    workerThreadIds: [],
    activeThreadId: null,
    branch: null,
    result: null,
    verdicts: [],
    escalation: null,
    parked: { profileId: "claude", until: opensAt, opensAt, canStartAnyway },
  } as unknown as TeamTask;
  const onRetry = vi.fn(() => Promise.resolve(true));
  render(
    <TaskDialog
      task={task}
      run={{ status: "running", options: { passScore: 8 } } as unknown as TeamRun}
      providers={[]}
      busy={false}
      onClose={vi.fn()}
      onAssign={() => Promise.resolve(true)}
      onRetry={onRetry}
      onSkip={() => Promise.resolve(true)}
    />,
  );
  return onRetry;
}

describe("the dialog of a task that waits for quota", () => {
  it("offers to use an account that is only held back", () => {
    const onRetry = openWaiting(true);
    expect(screen.getByText(/Waits for claude, which opens at/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use it anyway" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("offers to look again when the account has nothing left", () => {
    openWaiting(false);
    expect(screen.getByRole("button", { name: "Try now" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use it anyway" })).toBeNull();
  });
});
