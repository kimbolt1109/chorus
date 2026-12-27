import type { ModelRef, PermissionMode, ProviderEntry } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aProviderEntry, aTeamRun, aTeamTask } from "@tests/support/entities.js";

import { buildRoutingContext } from "./teamPersistence.js";
import { resolveStageAssignee } from "./teamPipelineRunner.js";
import { leftOutNotice, resolveSoloAssignee, resolveVariantActions } from "./workerAssignment.js";

const HERMES: ModelRef = { profileId: "hermes", model: "h" };
const CLAUDE: ModelRef = { profileId: "claude", model: "c" };
const CODEX: ModelRef = { profileId: "codex", model: "x" };

function agent(
  id: string,
  permissionModes: PermissionMode[],
  over: Partial<ProviderEntry["profile"]> = {},
): ProviderEntry {
  const entry = aProviderEntry(id);
  return {
    ...entry,
    profile: { ...entry.profile, label: id[0]!.toUpperCase() + id.slice(1), ...over },
    capabilities: { ...entry.capabilities, permissionModes },
  };
}

const ENTRIES = [
  agent("hermes", ["full"]),
  agent("claude", ["plan", "edits", "full"]),
  agent("codex", ["plan", "edits", "full"], { maxConcurrentSessions: 1 }),
];

function runWith(
  refs: ModelRef[],
  over: Partial<ReturnType<typeof aTeamRun>["options"]["routing"]> = {},
) {
  const run = aTeamRun();
  const routing = {
    easy: refs,
    medium: refs,
    hard: refs,
    hardest: refs,
    reviewers: refs,
    judges: refs,
  };
  return { ...run, options: { ...run.options, routing: { ...routing, ...over } } };
}

describe("choosing another agent at the last moment", () => {
  // Codex was scheduled and has no free session any more.
  const inMode = (mode: PermissionMode) =>
    buildRoutingContext({
      entries: ENTRIES,
      options: { usageCutoffPercent: 90 },
      activeSessions: { codex: 1 },
      workerMode: mode,
    });
  const run = runWith([HERMES, CODEX, CLAUDE]);
  const task = aTeamTask({ assignee: null });

  it("passes over one that has no such permission mode, for a task and for a stage", () => {
    expect(resolveSoloAssignee(run, task, CODEX, inMode("full"))).toMatchObject({
      assignee: HERMES,
    });
    expect(resolveSoloAssignee(run, task, CODEX, inMode("edits"))).toMatchObject({
      assignee: CLAUDE,
    });
    const own = { ...task, assignee: HERMES };
    expect(resolveSoloAssignee(run, own, CODEX, inMode("edits"))).toMatchObject({
      assignee: CLAUDE,
    });

    const stage = task.planned;
    expect(resolveStageAssignee(run, task, stage, CODEX, inMode("edits"))).toMatchObject({
      assignee: CLAUDE,
    });
  });

  it("asks attempts for the project's mode and a debate's proposals for a read-only one", () => {
    const start = (mode: "attempt" | "proposal") => {
      const variant = { index: 0, of: 1, mode };
      const action = { type: "start_worker" as const, taskId: task.id, assignee: CODEX, variant };
      const planned = {
        ...task.planned,
        topology: mode === "attempt" ? ("best_of_n" as const) : ("debate" as const),
      };
      return resolveVariantActions(run, { ...task, planned }, [action], inMode("full"));
    };
    expect(start("attempt")).toMatchObject({ actions: [{ assignee: HERMES }] });
    expect(start("proposal")).toMatchObject({ actions: [{ assignee: CLAUDE }] });
  });
});

describe("leftOutNotice", () => {
  it("names once each agent of the list that gets no tasks or no reviews", () => {
    const run = runWith([HERMES, CLAUDE], { byKind: { docs: { easy: [HERMES] } } });

    expect(leftOutNotice(run.options.routing, "edits", ENTRIES)).toBe(
      'Hermes gets no tasks in this run, because it has no "edits" permission mode, which this ' +
        "project uses. Hermes does not review or judge, because it has no read-only mode.",
    );
    expect(leftOutNotice(run.options.routing, "full", ENTRIES)).toBe(
      "Hermes does not review or judge, because it has no read-only mode.",
    );
  });

  it("is silent about agents that fit, are switched off, or are gone", () => {
    const { routing } = runWith([HERMES, CLAUDE]).options;

    expect(leftOutNotice(runWith([CLAUDE, CODEX]).options.routing, "edits", ENTRIES)).toBeNull();
    expect(
      leftOutNotice(routing, "edits", [agent("hermes", ["full"], { enabled: false })]),
    ).toBeNull();
    expect(leftOutNotice(routing, "edits", [])).toBeNull();
  });
});
