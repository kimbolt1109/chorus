import type { TypedHandoff } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { TeamHandoffRequest } from "@/domain/teams/teamPorts.js";
import type { Logger } from "@/lib/logger.js";

import { OrchestrationHandoffRecorder } from "./teamHandoffRecorder.js";

const REQUEST: TeamHandoffRequest = {
  toRole: "coder",
  assignee: { profileId: "claude-main", model: "opus" },
  objective: "Worker: Build alpha",
  acceptanceChecks: ["alpha.txt exists"],
  writeBoundary: { mode: "isolated_worktree", allowedPaths: [], forbiddenPaths: [".git/"] },
};

function aHandoff(id: string): TypedHandoff {
  return {
    id,
    fromLayer: "chief",
    toLayer: "specialist",
    fromRole: "chief",
    toRole: "coder",
    assignee: REQUEST.assignee,
    objective: REQUEST.objective,
    writeBoundary: REQUEST.writeBoundary,
    contextFiles: [],
    acceptanceChecks: [...REQUEST.acceptanceChecks],
    budget: { maxTurns: null, maxMinutes: null, requireHumanApprovalOnRisk: true },
    createdAt: "2026-12-09T02:30:00.000Z",
  };
}

function aLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
}

function aService(enabled = true) {
  const state = { enabled };
  return {
    state,
    isEnabled: vi.fn(() => state.enabled),
    recordHandoff: vi.fn(() => aHandoff("h-1")),
    finishHandoff: vi.fn(() => null),
  };
}

describe("OrchestrationHandoffRecorder", () => {
  it("records a chief to specialist handoff from the request", () => {
    const service = aService();
    new OrchestrationHandoffRecorder(service, aLogger()).open(REQUEST);

    expect(service.recordHandoff).toHaveBeenCalledWith({
      fromLayer: "chief",
      toLayer: "specialist",
      fromRole: "chief",
      toRole: "coder",
      assignee: REQUEST.assignee,
      objective: "Worker: Build alpha",
      acceptanceChecks: ["alpha.txt exists"],
      writeBoundary: REQUEST.writeBoundary,
    });
  });

  it("completes the recorded handoff with the paths the supplier reports", async () => {
    const service = aService();
    const ticket = new OrchestrationHandoffRecorder(service, aLogger()).open(REQUEST);

    await ticket.complete(() => Promise.resolve(["a.ts", "b.ts"]));

    expect(service.finishHandoff).toHaveBeenCalledWith("h-1", ["a.ts", "b.ts"]);
  });

  it("records nothing and skips the supplier while GrokBot is off", async () => {
    const service = aService(false);
    const ticket = new OrchestrationHandoffRecorder(service, aLogger()).open(REQUEST);
    const supplier = vi.fn(() => Promise.resolve(["a.ts"]));

    await ticket.complete(supplier);

    expect(service.recordHandoff).not.toHaveBeenCalled();
    expect(service.finishHandoff).not.toHaveBeenCalled();
    expect(supplier).not.toHaveBeenCalled();
  });

  it("skips the supplier but still closes the handoff when GrokBot is switched off mid-run", async () => {
    const service = aService();
    const ticket = new OrchestrationHandoffRecorder(service, aLogger()).open(REQUEST);
    service.state.enabled = false;
    const supplier = vi.fn(() => Promise.resolve(["a.ts"]));

    await ticket.complete(supplier);

    expect(supplier).not.toHaveBeenCalled();
    expect(service.finishHandoff).toHaveBeenCalledWith("h-1", []);
  });

  it("returns a working no-op ticket when recording fails", async () => {
    const service = aService();
    service.recordHandoff.mockImplementation(() => {
      throw new Error("store is locked");
    });
    const logger = aLogger();
    const ticket = new OrchestrationHandoffRecorder(service, logger).open(REQUEST);

    await expect(ticket.complete(() => Promise.resolve(["a.ts"]))).resolves.toBeUndefined();

    expect(service.finishHandoff).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("completes with no paths when measuring the change fails", async () => {
    const service = aService();
    const logger = aLogger();
    const ticket = new OrchestrationHandoffRecorder(service, logger).open(REQUEST);

    await expect(
      ticket.complete(() => Promise.reject(new Error("worktree is gone"))),
    ).resolves.toBe(undefined);

    expect(service.finishHandoff).toHaveBeenCalledWith("h-1", []);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("never rejects when completing the handoff fails", async () => {
    const service = aService();
    service.finishHandoff.mockImplementation(() => {
      throw new Error("store is locked");
    });
    const logger = aLogger();
    const ticket = new OrchestrationHandoffRecorder(service, logger).open(REQUEST);

    await expect(ticket.complete(() => Promise.resolve([]))).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
