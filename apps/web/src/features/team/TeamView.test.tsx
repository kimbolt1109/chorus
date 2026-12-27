import type { TeamPlan, TeamTask } from "@chorus/core";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeSnapshot, mountTeam } from "./team.fixtures";

describe("TeamView", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders 4-phase stepper, switches By status / By agent / Graph, and shows accessible blockers & verdicts", async () => {
    const { user, client } = mountTeam(makeSnapshot("running"));
    try {
      const phasesNav = screen.getByRole("navigation", { name: "Run phases" });
      const steps = within(phasesNav).getAllByRole("listitem");
      expect(steps).toHaveLength(4);
      expect(steps[1]?.getAttribute("aria-current")).toBe("step");
      expect(steps[0]?.textContent).toContain("(completed)");
      expect(steps[1]?.textContent).toContain("(current)");

      expect(screen.getByLabelText("2 blockers")).toBeTruthy();
      expect(screen.getByText("best of 2")).toBeTruthy();

      const verdictMeter = screen.getByRole("meter", { name: /Claude review score/ });
      expect(verdictMeter.getAttribute("aria-valuenow")).toBe("71");
      expect(screen.getByText("api/wsHandler.slow.test.ts:44")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "By agent" }));
      expect(screen.getByRole("region", { name: "Tasks by agent" })).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "Graph" }));
      const dag = screen.getByRole("region", { name: "Task dependency graph" });
      expect(
        within(dag).getByRole("button", { name: /t2: Throttle integration test/ }),
      ).toBeTruthy();
    } finally {
      client.close();
    }
  });

  it("gates Cancel run behind a danger-solid confirmation dialog", async () => {
    const { user, frames, socket, client } = mountTeam(makeSnapshot("running"));
    try {
      await user.click(screen.getByRole("button", { name: "Cancel run" }));
      const dialog = screen.getByRole("dialog", { name: "Cancel team run?" });
      expect(frames.filter((f) => f.t === "req" && f.method === "teams.cancel")).toHaveLength(0);

      const confirm = within(dialog).getByRole("button", { name: "Cancel run" });
      expect(confirm.className).toContain("btn--danger-solid");
      await user.click(confirm);

      const req = frames.findLast((f) => f.t === "req" && f.method === "teams.cancel");
      expect(req?.t).toBe("req");
      if (req?.t === "req") {
        act(() => socket().receive({ t: "res", id: req.id, ok: true, result: { ok: true } }));
      }
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    } finally {
      client.close();
    }
  });

  it("supports PlanGate inline editing and Ctrl+Enter approval with edited plan", async () => {
    const { user, frames, socket, client } = mountTeam(makeSnapshot("awaiting_plan_approval"));
    try {
      expect(screen.getByText("Plan is ready for your approval.")).toBeTruthy();
      expect(screen.getByText("Task 2 modifies shared stream constants.")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "Edit plan" }));
      const titleInput = screen.getByLabelText("Title for t1");
      await user.clear(titleInput);
      await user.type(titleInput, "Add server drain guard");
      await user.click(screen.getByRole("button", { name: "Done editing" }));

      fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });

      const req = frames.findLast((f) => f.t === "req" && f.method === "teams.approvePlan");
      expect(req?.t).toBe("req");
      if (req?.t === "req") {
        const params = req.params as { runId: string; plan?: TeamPlan };
        expect(params.plan?.tasks[0]?.title).toBe("Add server drain guard");
        act(() => socket().receive({ t: "res", id: req.id, ok: true, result: { ok: true } }));
      }
    } finally {
      client.close();
    }
  });

  it("renders conductor summary in FinalGate and merges on Ctrl+Enter", async () => {
    const { frames, socket, client } = mountTeam(makeSnapshot("awaiting_final_approval"));
    try {
      expect(screen.getByRole("heading", { name: "Combined outcome" })).toBeTruthy();
      expect(screen.getByText("All tasks merged cleanly.")).toBeTruthy();
      expect(screen.getByText("streams.ts")).toBeTruthy();

      fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });

      const req = frames.findLast((f) => f.t === "req" && f.method === "teams.finish");
      expect(req?.t).toBe("req");
      if (req?.t === "req") {
        expect(req.params).toEqual({ runId: "run-1", action: "merge" });
        act(() =>
          socket().receive({
            t: "res",
            id: req.id,
            ok: true,
            result: { commit: "deadbeef123456", url: null },
          }),
        );
      }
      await waitFor(() => expect(screen.getByText("deadbeef1234")).toBeTruthy());
    } finally {
      client.close();
    }
  });

  it("enforces TaskDialog preconditions and preserves retry note & dialog on RPC error", async () => {
    const { user, frames, socket, client } = mountTeam(makeSnapshot("running"));
    try {
      const board = screen.getByRole("region", { name: "Tasks by status" });
      await user.click(within(board).getByRole("button", { name: /Add drain guard/ }));
      let dialog = screen.getByRole("dialog", { name: "Add drain guard" });
      expect(
        (within(dialog).getByRole("button", { name: "Assign" }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        (within(dialog).getByRole("button", { name: "Skip task" }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        (within(dialog).getByRole("button", { name: "Retry task" }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        within(dialog).getByRole("link", { name: "Open agent thread" }).getAttribute("href"),
      ).toBe("/t/th-w1");
      await user.click(within(dialog).getByRole("button", { name: "Close" }));

      await user.click(within(board).getByRole("button", { name: /Throttle integration test/ }));
      dialog = screen.getByRole("dialog", { name: "Throttle integration test" });
      const noteBox = within(dialog).getByLabelText(/Note for the agent/i);
      await user.type(noteBox, "Switch to vi.useFakeTimers");
      await user.click(within(dialog).getByRole("button", { name: "Retry task" }));

      const req = frames.findLast((f) => f.t === "req" && f.method === "teams.retryTask");
      expect(req?.t).toBe("req");
      if (req?.t === "req") {
        act(() =>
          socket().receive({
            t: "err",
            id: req.id,
            error: { code: "CONFLICT", message: "Worker busy" },
          }),
        );
      }
      await waitFor(() => expect(screen.getByText("Could not retry the task")).toBeTruthy());
      expect(screen.getByRole("dialog", { name: "Throttle integration test" })).toBeTruthy();
      expect((noteBox as HTMLTextAreaElement).value).toBe("Switch to vi.useFakeTimers");
    } finally {
      client.close();
    }
  });

  it("resumes a failed run from the notice that says why it failed", async () => {
    const snapshot = makeSnapshot("failed");
    snapshot.run.failure = {
      class: "provider_error",
      message: "You've hit your usage limit.",
      retryable: true,
    };
    const { user, frames, client } = mountTeam(snapshot);
    try {
      const notice = screen.getByRole("alert");
      expect(notice.textContent).toContain("You've hit your usage limit.");
      await user.click(within(notice).getByRole("button", { name: "Resume" }));

      const sent = frames.findLast((f) => f.t === "req");
      expect(sent).toMatchObject({ method: "teams.resume", params: { runId: snapshot.run.id } });
    } finally {
      client.close();
    }
  });

  it("offers no Resume while a run with a failure notice waits at the final gate", () => {
    const snapshot = makeSnapshot("awaiting_final_approval");
    snapshot.run.failure = { class: "provider_error", message: "No new plan.", retryable: true };
    const { client } = mountTeam(snapshot);
    try {
      expect(screen.getByRole("alert").textContent).toContain("No new plan.");
      expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    } finally {
      client.close();
    }
  });

  it("includes the selected route and effort in the roster even for an offline profile", async () => {
    const snapshot = makeSnapshot();
    snapshot.run.options.conductor = {
      profileId: "opencode",
      model: "opencode-go/muse-ember-1.1-free",
      effort: "max",
    };
    const { user, client } = mountTeam(snapshot);
    try {
      const lead = screen.getByRole("button", { name: /Conductor.*opencode-go.*muse-ember.*max/i });
      expect(lead.getAttribute("title")).toMatch(/muse-ember.*max/i);
      await user.click(lead);
      const roster = screen.getByRole("list", { name: "Run agents" });
      expect(roster.textContent).toMatch(/opencode-go\/muse-ember-1\.1-free.*max/i);
    } finally {
      client.close();
    }
  });

  it("supports expandable roster links, recipient selection, IME guard, and draft preservation in TeamFeed", async () => {
    const { user, frames, socket, client } = mountTeam(makeSnapshot("running"));
    try {
      await user.click(screen.getByRole("button", { name: /Details/ }));
      const rosterList = screen.getByRole("list", { name: "Run agents" });
      const threadLinks = within(rosterList).getAllByRole("link", { name: "Open thread" });
      expect(threadLinks.map((link) => link.getAttribute("href"))).toContain("/t/th-w1");
      expect(threadLinks.map((link) => link.getAttribute("href"))).toContain("/t/th-rev-1");

      const textarea = screen.getByLabelText("Message the team") as HTMLTextAreaElement;
      fireEvent.keyDown(document.body, { key: "m", ctrlKey: true, shiftKey: true });
      expect(document.activeElement).toBe(textarea);

      const recipient = screen.getByLabelText("Recipient");
      await user.selectOptions(recipient, "th-w1");

      await user.type(textarea, "Keep t1 minimal");

      fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
      expect(frames.filter((f) => f.t === "req" && f.method === "teams.post")).toHaveLength(0);

      await user.click(screen.getByRole("button", { name: "Send" }));
      const req = frames.findLast((f) => f.t === "req" && f.method === "teams.post");
      expect(req?.t).toBe("req");
      if (req?.t === "req") {
        expect(req.params).toEqual({ runId: "run-1", to: "th-w1", text: "Keep t1 minimal" });
        act(() =>
          socket().receive({
            t: "err",
            id: req.id,
            error: { code: "INTERNAL", message: "Disconnected" },
          }),
        );
      }
      await waitFor(() => expect(screen.getByText("Could not post the message")).toBeTruthy());
      expect(textarea.value).toBe("Keep t1 minimal");
    } finally {
      client.close();
    }
  });

  it("renders pipeline badge on board and dialog and marks halted current stage as pending", async () => {
    const base = makeSnapshot("running");
    const pipelineTask: TeamTask = {
      ...base.tasks[1]!,
      id: "task-pipe",
      status: "escalated",
      planned: {
        id: "p1",
        title: "Staged rollout",
        brief: "Run stages sequentially",
        dependsOn: [],
        area: ["apps/server"],
        kind: "implement",
        difficulty: "medium",
        topology: "pipeline",
        stages: [
          {
            id: "draft",
            title: "Draft",
            brief: "Write draft",
            kind: "implement",
            difficulty: "easy",
            acceptance: ["draft"],
          },
          {
            id: "polish",
            title: "Polish",
            brief: "Polish draft",
            kind: "test",
            difficulty: "easy",
            acceptance: ["polish"],
          },
        ],
        acceptance: ["shipped"],
      },
      pipeline: {
        worktreePath: "C:/work/wt-pipe",
        baseRef: "abc123",
        currentStageIndex: 1,
        completedStages: [
          {
            stageId: "draft",
            title: "Draft",
            threadId: "th-draft",
            assignee: { profileId: "claude", model: "opus-5.5" },
            result: {
              summary: "Draft ready",
              filesChanged: ["draft.txt"],
              checks: [],
              openQuestions: [],
            },
            completedAt: "2026-12-06T10:11:00.000Z",
          },
        ],
      },
      escalation: 'Pipeline stage "polish" (2/2) failed',
    };
    const { user, client } = mountTeam({ ...base, tasks: [pipelineTask] });
    try {
      const board = screen.getByRole("region", { name: "Tasks by status" });
      expect(within(board).getByText("pipeline · 2")).toBeTruthy();

      await user.click(within(board).getByRole("button", { name: /Staged rollout/ }));
      const dialog = screen.getByRole("dialog", { name: "Staged rollout" });
      expect(within(dialog).getByText("pipeline · 2 stages")).toBeTruthy();
      expect(within(dialog).queryByText("debate")).toBeNull();
      expect(within(dialog).getByText("Done")).toBeTruthy();
      expect(within(dialog).getByText("Pending")).toBeTruthy();
      expect(within(dialog).queryByText("Running")).toBeNull();
    } finally {
      client.close();
    }
  });
});
