import {
  DEFAULT_PREFERENCES,
  NotFoundError,
  PreferencesSchema,
  ValidationError,
  type Group,
  type ProviderCapabilities,
  type ProviderEntry,
  type ProviderProfile,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  OrchestrationService,
  RECENT_HANDOFF_LIMIT,
} from "@/domain/orchestration/orchestrationService.js";
import type { Store } from "@/domain/persistence/store.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import { aProject, aRun, aThread } from "@tests/support/entities.js";

function makeProvider(
  profileOverrides: Partial<ProviderProfile> & Pick<ProviderProfile, "id" | "kind" | "label">,
  options: {
    planMode?: boolean;
    installed?: boolean;
    signedIn?: "yes" | "no" | "unknown";
    omitStatus?: boolean;
  } = {},
): ProviderEntry {
  const planMode = options.planMode ?? true;
  const capabilities: ProviderCapabilities = {
    permissionModes: planMode ? ["plan", "ask", "auto"] : ["auto"],
    supportsInterrupt: true,
    supportsResume: true,
    supportsFork: false,
    supportsSteer: false,
    supportsModelSwitch: true,
    supportsModeSwitch: planMode,
    supportsApprovals: false,
    supportsQuestions: false,
    supportsSystemPromptAppend: false,
    supportsMcpInjection: false,
    supportsImages: false,
    streamsCommandOutput: false,
    hasBackgroundWork: false,
    reportsQuota: false,
  };
  return {
    profile: {
      binaryPath: null,
      enabled: true,
      lean: false,
      maxConcurrentSessions: 2,
      ...profileOverrides,
    },
    capabilities,
    status:
      options.omitStatus === true
        ? null
        : {
            profileId: profileOverrides.id,
            installed: options.installed ?? true,
            version: "1.0.0",
            signedIn: options.signedIn ?? "yes",
            binaryPath: `/bin/${profileOverrides.id}`,
            models: [],
            warnings: [],
            checkedAt: "2026-12-09T02:00:00.000Z",
          },
    quota: null,
  };
}

function makeGroup(overrides: Partial<Group> = {}): Group {
  return {
    id: "grp-core",
    name: "Core Squad",
    members: [
      {
        id: "m-lead",
        ref: { profileId: "claude", model: "claude-opus-5-5" },
        seats: ["lead", "builder", "voice"],
        strength: "heavy",
        lens: null,
      },
      {
        id: "m-qwen",
        ref: { profileId: "qwen", model: "qwen3-coder-plus" },
        seats: ["builder", "reviewer", "voice"],
        strength: "standard",
        lens: "focus on clean modules",
      },
      {
        id: "m-hermes",
        ref: { profileId: "hermes", model: "hermes-4" },
        seats: ["builder", "voice"],
        strength: "light",
        lens: "keep changes minimal",
      },
    ],
    policy: {
      maxParallel: 3,
      reviewersPerTask: 1,
      maxReviewRounds: 3,
      passScore: 80,
      usageCutoffPercent: 85,
      requirePlanApproval: true,
      requireFinalApproval: true,
      reviewIsolation: "native_only",
      budget: { maxAgentTurns: 25, maxMinutes: 30 },
    },
    advancedRouting: null,
    ...overrides,
  };
}

function makeTeamRun(
  id: string,
  projectId: string,
  status: TeamRun["status"] = "running",
): TeamRun {
  return {
    id,
    projectId,
    goal: "Ship connectors",
    status,
    options: {
      conductor: { profileId: "claude", model: "claude-opus-5-5" },
      routing: {
        easy: [{ profileId: "qwen", model: "qwen3-coder-plus" }],
        medium: [{ profileId: "qwen", model: "qwen3-coder-plus" }],
        hard: [{ profileId: "claude", model: "claude-opus-5-5" }],
        hardest: [{ profileId: "claude", model: "claude-opus-5-5" }],
        reviewers: [{ profileId: "claude", model: "claude-opus-5-5" }],
        judges: [{ profileId: "claude", model: "claude-opus-5-5" }],
      },
      maxParallel: 2,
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
    baseRef: "abc123",
    baseBranch: "main",
    integrationBranch: `team/${id}`,
    summary: null,
    failure: null,
    createdAt: "2026-12-09T02:00:00.000Z",
    updatedAt: "2026-12-09T02:00:00.000Z",
  };
}

function makeTask(overrides: Partial<TeamTask> & Pick<TeamTask, "runId" | "id">): TeamTask {
  return {
    planned: {
      id: overrides.id,
      title: `Task ${overrides.id}`,
      brief: "Do work",
      dependsOn: [],
      area: ["apps/server"],
      kind: "implement",
      difficulty: "medium",
      topology: "solo",
      acceptance: ["Tests pass"],
    },
    status: "merged",
    assignee: { profileId: "qwen", model: "qwen3-coder-plus" },
    workerThreadIds: [],
    activeThreadId: null,
    branch: null,
    attempts: 1,
    reviewRound: 1,
    result: null,
    verdicts: [],
    escalation: null,
    updatedAt: "2026-12-09T02:10:00.000Z",
    ...overrides,
  };
}

describe("OrchestrationService", () => {
  let store: Store;
  let providers: ProviderEntry[];
  let seq: number;
  let service: OrchestrationService;

  beforeEach(() => {
    seq = 0;
    store = openSqliteStore({
      path: ":memory:",
      clock: () => "2026-12-09T02:00:00.000Z",
    });
    providers = [
      makeProvider({ id: "claude", kind: "claude", label: "Claude Code" }, { planMode: true }),
      makeProvider({ id: "qwen", kind: "qwen", label: "Qwen Code" }, { planMode: true }),
      makeProvider({ id: "hermes", kind: "hermes", label: "Hermes" }, { planMode: false }),
      makeProvider(
        { id: "tui-aider", kind: "tui", label: "Aider", enabled: false },
        { planMode: false },
      ),
      makeProvider(
        { id: "opencode", kind: "acp", flavor: "opencode", label: "OpenCode" },
        { planMode: false, installed: false },
      ),
    ];
    service = new OrchestrationService({
      store,
      providers: { listEntries: () => providers },
      clock: () => "2026-12-09T02:30:00.000Z",
      newId: () => `orch-${(seq += 1)}`,
    });
  });

  afterEach(() => {
    store.close();
  });

  it("leaves the development replay provider out of the connectors", () => {
    providers.push(
      makeProvider({ id: "replay", kind: "replay", label: "Replay (dev)" }, { planMode: true }),
    );

    const snapshot = service.getTopologySnapshot();

    expect(snapshot.connectedConnectors.map((connector) => connector.profileId)).toEqual([
      "claude",
      "qwen",
      "hermes",
      "tui-aider",
      "opencode",
    ]);
    expect(snapshot.layers.find((layer) => layer.layer === "connector")?.detail).toBe(
      "3/5 connector(s) ready",
    );
  });

  it("computes live 4-layer topology snapshots from providers and active work", () => {
    store.transaction((tx) => {
      tx.putProject(aProject({ id: "proj-1", path: "C:/repo" }));
      tx.putTeamRun(makeTeamRun("run-1", "proj-1", "running"));
      tx.putTeamTask(makeTask({ runId: "run-1", id: "t-1", status: "running" }));
      tx.putTeamTask(makeTask({ runId: "run-1", id: "t-2", status: "merged" }));
      tx.putThread(
        aThread({
          id: "th-run",
          projectId: "proj-1",
          status: "running",
          worktree: { path: "C:/wt/th-run", branch: "feat/x", baseRef: "abc" },
        }),
      );
      tx.putThread(aThread({ id: "th-idle", projectId: "proj-1", status: "idle" }));
    });

    service.recordHandoff({
      fromLayer: "chief",
      toLayer: "specialist",
      fromRole: "chief",
      toRole: "coder",
      assignee: { profileId: "qwen", model: "qwen3-coder-plus" },
      objective: "Implement Qwen connector",
      writeBoundary: {
        mode: "scoped_files",
        allowedPaths: ["apps/server/src/infrastructure/providers/qwen"],
        forbiddenPaths: [],
      },
    });

    const snapshot = service.getTopologySnapshot();
    expect(snapshot.layers).toEqual([
      {
        layer: "chief",
        label: "Chief of Staff",
        healthy: true,
        activeCount: 2,
        detail: "1 team run(s), 0 workflow(s), 1 handoff(s)",
      },
      {
        layer: "specialist",
        label: "Specialists",
        healthy: true,
        activeCount: 2,
        detail: "1 active task(s), 1 handoff(s)",
      },
      {
        layer: "runtime",
        label: "Execution Runtime",
        healthy: true,
        activeCount: 1,
        detail: "1 running thread(s), 1 worktree(s)",
      },
      {
        layer: "connector",
        label: "CLI / TUI Connectors",
        healthy: true,
        activeCount: 3,
        detail: "3/5 connector(s) ready",
      },
    ]);

    expect(snapshot.activeHandoffs).toHaveLength(1);
    expect(snapshot.connectedConnectors).toEqual([
      {
        profileId: "claude",
        label: "Claude Code",
        kind: "claude",
        sprite: "claude",
        connected: true,
        readOnlyCapable: true,
      },
      {
        profileId: "qwen",
        label: "Qwen Code",
        kind: "qwen",
        sprite: "qwen",
        connected: true,
        readOnlyCapable: true,
      },
      {
        profileId: "hermes",
        label: "Hermes",
        kind: "hermes",
        sprite: "hermes",
        connected: true,
        readOnlyCapable: false,
      },
      {
        profileId: "tui-aider",
        label: "Aider",
        kind: "tui",
        sprite: "tui",
        connected: false,
        readOnlyCapable: false,
      },
      {
        profileId: "opencode",
        label: "OpenCode",
        kind: "acp",
        sprite: "opencode",
        connected: false,
        readOnlyCapable: false,
      },
    ]);

    // An errored thread degrades the runtime layer health.
    store.transaction((tx) => {
      tx.putThread(aThread({ id: "th-err", projectId: "proj-1", status: "error" }));
    });
    expect(service.getTopologySnapshot().layers.find((l) => l.layer === "runtime")?.healthy).toBe(
      false,
    );
  });

  it("enforces strict WriteBoundary rules on handoff recording, write checks, and completion", () => {
    // Reject inconsistent boundary configs.
    expect(() =>
      service.recordHandoff({
        fromLayer: "chief",
        toLayer: "specialist",
        fromRole: "chief",
        toRole: "verifier",
        objective: "Review code",
        writeBoundary: { mode: "read_only", allowedPaths: ["apps/server"], forbiddenPaths: [] },
      }),
    ).toThrow(ValidationError);

    expect(() =>
      service.recordHandoff({
        fromLayer: "chief",
        toLayer: "specialist",
        fromRole: "chief",
        toRole: "coder",
        objective: "Edit files",
        writeBoundary: { mode: "scoped_files", allowedPaths: [], forbiddenPaths: [] },
      }),
    ).toThrow(ValidationError);

    // Reject eager out-of-scope touchedPaths before persisting.
    expect(() =>
      service.recordHandoff({
        fromLayer: "chief",
        toLayer: "specialist",
        fromRole: "chief",
        toRole: "coder",
        objective: "Edit Qwen only",
        writeBoundary: {
          mode: "scoped_files",
          allowedPaths: ["apps/server/src/infrastructure/providers/qwen"],
          forbiddenPaths: [],
        },
        touchedPaths: ["packages/core/src/index.ts"],
      }),
    ).toThrow(ValidationError);
    expect(service.listHandoffs()).toEqual([]);

    // Read-only handoff rejects any touched path on validation or completion.
    const readOnly = service.recordHandoff({
      fromLayer: "chief",
      toLayer: "specialist",
      fromRole: "chief",
      toRole: "verifier",
      objective: "Audit changes",
      writeBoundary: { mode: "read_only", allowedPaths: [], forbiddenPaths: [] },
    });
    expect(() => service.validateHandoffWrites(readOnly.id, ["README.md"])).toThrow(
      ValidationError,
    );
    expect(() => service.completeHandoff(readOnly.id, ["README.md"])).toThrow(ValidationError);
    expect(service.getHandoff(readOnly.id)).not.toBeNull();
    service.completeHandoff(readOnly.id);
    expect(service.getHandoff(readOnly.id)).toBeNull();

    // Scoped handoff enforces allowedPaths & forbiddenPaths across slash styles.
    const scoped = service.recordHandoff({
      fromLayer: "specialist",
      toLayer: "runtime",
      fromRole: "coder",
      toRole: "coder",
      objective: "Build Hermes adapter",
      writeBoundary: {
        mode: "scoped_files",
        allowedPaths: ["apps/server/src/infrastructure/providers/hermes"],
        forbiddenPaths: ["apps/server/src/infrastructure/providers/hermes/secret.ts"],
      },
    });
    expect(() =>
      service.validateHandoffWrites(scoped.id, [
        "apps\\server\\src\\infrastructure\\providers\\hermes\\secret.ts",
      ]),
    ).toThrow(ValidationError);
    expect(() => service.validateHandoffWrites(scoped.id, ["apps/server/src/index.ts"])).toThrow(
      ValidationError,
    );

    const completed = service.completeHandoff(scoped.id, [
      "apps\\server\\src\\infrastructure\\providers\\hermes\\hermesAdapter.ts",
    ]);
    expect(completed.id).toBe(scoped.id);
    expect(service.listHandoffs()).toEqual([]);
  });

  describe("GrokBot switch and finished handoffs", () => {
    function setGrokBot(enabled: boolean): void {
      store.transaction((tx) => {
        tx.setValue("preferences", { ...DEFAULT_PREFERENCES, grokBotEnabled: enabled });
      });
    }

    function openCoderHandoff(objective: string) {
      return service.recordHandoff({
        fromLayer: "chief",
        toLayer: "specialist",
        fromRole: "chief",
        toRole: "coder",
        assignee: { profileId: "qwen", model: "qwen3-coder-plus" },
        objective,
        writeBoundary: { mode: "isolated_worktree", allowedPaths: [], forbiddenPaths: [".git/"] },
      });
    }

    it("is on by default and reports itself enabled with no recent handoffs", () => {
      expect(service.isEnabled()).toBe(true);
      const snapshot = service.getTopologySnapshot();
      expect(snapshot.enabled).toBe(true);
      expect(snapshot.recentHandoffs).toEqual([]);
      expect(snapshot.layers).toHaveLength(4);
    });

    it("returns an empty snapshot and records nothing while GrokBot is off", () => {
      const live = openCoderHandoff("Built before the switch");
      setGrokBot(false);

      expect(service.isEnabled()).toBe(false);
      expect(service.getTopologySnapshot()).toEqual({
        enabled: false,
        layers: [],
        activeHandoffs: [],
        connectedConnectors: [],
        recentHandoffs: [],
      });

      const ignored = openCoderHandoff("Dropped while off");
      expect(ignored.objective).toBe("Dropped while off");
      expect(service.listHandoffs().map((h) => h.id)).toEqual([live.id]);

      expect(service.completeHandoff(live.id, ["packages/core/src/index.ts"])).toEqual(live);
      expect(service.listHandoffs().map((h) => h.id)).toEqual([live.id]);
      expect(service.listRecentHandoffs()).toEqual([]);
    });

    it("drops an open handoff without recording it when GrokBot is switched off mid-run", () => {
      const live = openCoderHandoff("Open when the switch flips");
      setGrokBot(false);
      expect(service.finishHandoff(live.id, [])).toBeNull();
      expect(service.listHandoffs()).toEqual([]);
      expect(service.listRecentHandoffs()).toEqual([]);
    });

    it("resumes recording once GrokBot is switched back on", () => {
      setGrokBot(false);
      openCoderHandoff("Ignored");
      setGrokBot(true);
      const live = openCoderHandoff("Recorded");
      expect(service.getTopologySnapshot().activeHandoffs.map((h) => h.id)).toEqual([live.id]);
    });

    it("records boundary violations on the finished handoff instead of throwing", () => {
      const reviewer = service.recordHandoff({
        fromLayer: "chief",
        toLayer: "specialist",
        fromRole: "chief",
        toRole: "verifier",
        objective: "Review the change",
        writeBoundary: { mode: "read_only", allowedPaths: [], forbiddenPaths: [] },
      });

      const finished = service.finishHandoff(reviewer.id, ["apps\\server\\notes.md"]);

      expect(finished?.handoff.id).toBe(reviewer.id);
      expect(finished?.completedAt).toBe("2026-12-09T02:30:00.000Z");
      expect(finished?.violations).toEqual([{ path: "apps/server/notes.md", reason: "read_only" }]);
      expect(service.listHandoffs()).toEqual([]);
      const snapshot = service.getTopologySnapshot();
      expect(snapshot.activeHandoffs).toEqual([]);
      expect(snapshot.recentHandoffs).toEqual([finished]);
    });

    it("records a clean finished handoff when the specialist stayed inside its boundary", () => {
      const coder = openCoderHandoff("Edit in the worktree");
      const finished = service.finishHandoff(coder.id, ["apps/server/src/a.ts"]);
      expect(finished?.violations).toEqual([]);

      const forbidden = openCoderHandoff("Touch git internals");
      expect(service.finishHandoff(forbidden.id, [".git/config"])?.violations).toEqual([
        { path: ".git/config", reason: "forbidden" },
      ]);
    });

    it("lists a handoff finished through completeHandoff as clean", () => {
      const coder = openCoderHandoff("Edit in the worktree");
      service.completeHandoff(coder.id, ["apps/server/src/a.ts"]);
      const [recent] = service.listRecentHandoffs();
      expect(recent?.handoff.id).toBe(coder.id);
      expect(recent?.violations).toEqual([]);
    });

    it("returns null for an unknown handoff id", () => {
      expect(service.finishHandoff("missing", ["a.ts"])).toBeNull();
      expect(service.listRecentHandoffs()).toEqual([]);
    });

    it("keeps the 20 newest finished handoffs, newest first", () => {
      for (let i = 1; i <= 25; i += 1) {
        const handoff = openCoderHandoff(`Task ${i}`);
        service.finishHandoff(handoff.id, []);
      }
      const recent = service.listRecentHandoffs();
      expect(recent).toHaveLength(RECENT_HANDOFF_LIMIT);
      expect(recent[0]?.handoff.objective).toBe("Task 25");
      expect(recent.at(-1)?.handoff.objective).toBe("Task 6");
    });

    it("discards every active handoff but keeps the finished ones", () => {
      const done = openCoderHandoff("Finished");
      service.finishHandoff(done.id, []);
      openCoderHandoff("Orphaned");
      service.discardActiveHandoffs();
      expect(service.listHandoffs()).toEqual([]);
      expect(service.listRecentHandoffs()).toHaveLength(1);
    });
  });

  it("manages saved Groups (save/list/delete/defaultGroup/compile/readiness)", () => {
    expect(service.listGroups()).toEqual([]);
    expect(service.getDefaultGroup()).toBeNull();

    const group = makeGroup();
    expect(() =>
      service.saveGroup({
        ...group,
        members: [group.members[0]!, { ...group.members[1]!, id: group.members[0]!.id }],
      }),
    ).toThrow(ValidationError);

    service.saveGroup(group);
    expect(service.listGroups()).toEqual([group]);
    expect(service.getGroup("grp-core")).toEqual(group);

    // Persisted in shared preferences key.
    const storedPrefs = store.getValue("preferences", PreferencesSchema) ?? DEFAULT_PREFERENCES;
    expect(storedPrefs.groups).toEqual([group]);

    expect(() => service.setDefaultGroup("missing")).toThrow(NotFoundError);
    expect(service.setDefaultGroup("grp-core")).toEqual(group);
    expect(service.getDefaultGroup()).toEqual(group);

    // Compiles into TeamOptions via @chorus/core.
    const compiled = service.compileGroupOptions("grp-core");
    expect(compiled.conductor).toEqual({ profileId: "claude", model: "claude-opus-5-5" });
    expect(compiled.routing.easy.map((r) => r.profileId)).toEqual(["hermes", "qwen", "claude"]);
    expect(compiled.routing.reviewers.map((r) => r.profileId)).toEqual(["qwen"]);

    // Evaluates readiness against live providers.
    const nativeOnlyReadiness = service.getGroupReadiness("grp-core");
    expect(nativeOnlyReadiness.canRunTeam).toBe(true);
    expect(nativeOnlyReadiness.canRunCouncil).toBe(true);

    // When Qwen loses plan mode, native_only team review is flagged while allow_isolated stays ready.
    providers = providers.map((entry) =>
      entry.profile.id === "qwen"
        ? makeProvider({ id: "qwen", kind: "qwen", label: "Qwen Code" }, { planMode: false })
        : entry,
    );
    const degraded = service.getGroupReadiness("grp-core");
    expect(degraded.canRunTeam).toBe(false);
    expect(degraded.teamReason).toContain("Plan mode");
    expect(
      service.getGroupReadiness({
        ...group,
        policy: { ...group.policy, reviewIsolation: "allow_isolated" },
      }).canRunTeam,
    ).toBe(true);

    // Deleting the default group resets defaultGroupId cleanly.
    expect(service.deleteGroup("grp-core")).toEqual({ ok: true });
    expect(service.listGroups()).toEqual([]);
    expect(service.getDefaultGroup()).toBeNull();
    expect(() => service.deleteGroup("grp-core")).toThrow(NotFoundError);
  });

  it("computes ranked ModelScorecardEntry[] from historical team run verdicts", () => {
    store.transaction((tx) => {
      tx.putProject(aProject({ id: "proj-1", path: "C:/repo1" }));
      tx.putProject(aProject({ id: "proj-2", path: "C:/repo2" }));

      tx.putTeamRun(makeTeamRun("run-1", "proj-1", "completed"));
      tx.putTeamRun(makeTeamRun("run-2", "proj-2", "completed"));

      tx.putThread(aThread({ id: "th-q1", projectId: "proj-1" }));
      tx.putRun(aRun({ id: "r-q1", threadId: "th-q1", ordinal: 1, status: "completed" }));

      tx.putThread(aThread({ id: "th-h1", projectId: "proj-1" }));
      tx.putRun(aRun({ id: "r-h1", threadId: "th-h1", ordinal: 1, status: "completed" }));
      tx.putRun(aRun({ id: "r-h2", threadId: "th-h1", ordinal: 2, status: "completed" }));

      // Qwen passed on round 1 with two reviewer verdicts (avg 94).
      tx.putTeamTask(
        makeTask({
          runId: "run-1",
          id: "task-q1",
          assignee: { profileId: "qwen", model: "qwen3-coder-plus" },
          workerThreadIds: ["th-q1"],
          attempts: 1,
          reviewRound: 1,
          verdicts: [
            {
              id: "v1",
              taskId: "task-q1",
              round: 1,
              reviewer: { profileId: "claude", model: "opus" },
              threadId: "rev-1",
              independent: true,
              decision: "pass",
              score: 92,
              summary: "Great",
              issues: [],
              at: "2026-12-09T02:05:00.000Z",
            },
            {
              id: "v2",
              taskId: "task-q1",
              round: 1,
              reviewer: { profileId: "codex", model: "gpt-5" },
              threadId: "rev-2",
              independent: true,
              decision: "pass",
              score: 96,
              summary: "Solid",
              issues: [],
              at: "2026-12-09T02:05:00.000Z",
            },
          ],
        }),
      );

      // Hermes failed round 1, then passed round 2 (avg 85, not first-try).
      tx.putTeamTask(
        makeTask({
          runId: "run-1",
          id: "task-h1",
          assignee: { profileId: "hermes", model: "hermes-4" },
          workerThreadIds: ["th-h1"],
          attempts: 2,
          reviewRound: 2,
          verdicts: [
            {
              id: "v3",
              taskId: "task-h1",
              round: 1,
              reviewer: { profileId: "claude", model: "opus" },
              threadId: "rev-3",
              independent: true,
              decision: "fail",
              score: 60,
              summary: "Missing edge case",
              issues: [],
              at: "2026-12-09T02:04:00.000Z",
            },
            {
              id: "v4",
              taskId: "task-h1",
              round: 2,
              reviewer: { profileId: "claude", model: "opus" },
              threadId: "rev-3",
              independent: true,
              decision: "pass",
              score: 85,
              summary: "Fixed",
              issues: [],
              at: "2026-12-09T02:08:00.000Z",
            },
          ],
        }),
      );

      // Project 2 task to verify projectId/runId filtering.
      tx.putTeamTask(
        makeTask({
          runId: "run-2",
          id: "task-c1",
          assignee: { profileId: "claude", model: "claude-opus-5-5" },
          attempts: 1,
          reviewRound: 1,
          verdicts: [
            {
              id: "v5",
              taskId: "task-c1",
              round: 1,
              reviewer: { profileId: "qwen", model: "qwen3-coder-plus" },
              threadId: "rev-4",
              independent: true,
              decision: "pass",
              score: 98,
              summary: "Excellent",
              issues: [],
              at: "2026-12-09T02:09:00.000Z",
            },
          ],
        }),
      );
    });

    const all = service.computeModelScorecard();
    expect(all).toEqual([
      {
        profileId: "claude",
        model: "claude-opus-5-5",
        tasksCompleted: 1,
        firstPassCount: 1,
        firstPassRate: 1,
        averageScore: 98,
        totalTurns: 1,
      },
      {
        profileId: "qwen",
        model: "qwen3-coder-plus",
        tasksCompleted: 1,
        firstPassCount: 1,
        firstPassRate: 1,
        averageScore: 94,
        totalTurns: 1,
      },
      {
        profileId: "hermes",
        model: "hermes-4",
        tasksCompleted: 1,
        firstPassCount: 0,
        firstPassRate: 0,
        averageScore: 85,
        totalTurns: 2,
      },
    ]);

    const proj1Only = service.computeModelScorecard({ projectId: "proj-1" });
    expect(proj1Only.map((e) => e.profileId)).toEqual(["qwen", "hermes"]);

    const run2Only = service.computeModelScorecard({ runId: "run-2" });
    expect(run2Only.map((e) => e.profileId)).toEqual(["claude"]);
  });
});
