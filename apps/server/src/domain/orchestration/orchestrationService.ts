import { randomUUID } from "node:crypto";

import {
  CompletedHandoffSchema,
  compileGroup,
  computeModelScorecard,
  DEFAULT_PREFERENCES,
  describeGroup,
  evaluateWriteBoundary,
  GroupSchema,
  NotFoundError,
  PreferencesSchema,
  TypedHandoffSchema,
  ValidationError,
  type CompletedHandoff,
  type Group,
  type GroupReadiness,
  type HandoffBudget,
  type ModelRef,
  type ModelScorecardEntry,
  type OrchestrationTopologySnapshot,
  type Preferences,
  type ScorecardSample,
  type TeamOptions,
  type TypedHandoff,
  type WriteBoundary,
} from "@chorus/core";
import { z } from "zod";

import type { Store, StoreReader } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { buildTopologySnapshot } from "./topologySnapshot.js";

export const ORCHESTRATION_HANDOFFS_KEY = "orchestration.handoffs";
export const ORCHESTRATION_RECENT_KEY = "orchestration.recentHandoffs";
/** How many finished handoffs the service keeps, newest first. */
export const RECENT_HANDOFF_LIMIT = 20;
const PREFERENCES_KEY = "preferences";
const HANDOFFS_SCHEMA = z.array(TypedHandoffSchema);
const RECENT_HANDOFFS_SCHEMA = z.array(CompletedHandoffSchema);

export interface OrchestrationServiceDeps {
  store: Store;
  providers: Pick<ProviderRegistryPort, "listEntries">;
  clock?: () => string;
  newId?: () => string;
  logger?: Logger;
}

export interface RecordHandoffInput {
  id?: string;
  fromLayer: TypedHandoff["fromLayer"];
  toLayer: TypedHandoff["toLayer"];
  fromRole: TypedHandoff["fromRole"];
  toRole: TypedHandoff["toRole"];
  assignee?: ModelRef | null;
  objective: string;
  writeBoundary: WriteBoundary;
  contextFiles?: string[];
  acceptanceChecks?: string[];
  budget?: Partial<HandoffBudget>;
  createdAt?: string;
  /** Optional candidate file paths validated strictly against `writeBoundary` before recording. */
  touchedPaths?: readonly string[];
}

export interface ScorecardFilter {
  projectId?: string;
  runId?: string;
}

/** Verifies `touchedPaths` against `boundary`, throwing `ValidationError` on any violation. */
export function assertWriteBoundary(
  boundary: WriteBoundary,
  touchedPaths: readonly string[],
): void {
  const violations = evaluateWriteBoundary(boundary, touchedPaths);
  if (violations.length === 0) return;
  const summary = violations.map((v) => `${v.path} (${v.reason})`).join(", ");
  throw new ValidationError(`Write boundary violation: ${summary}`);
}

/** GrokBot 4-layer Chief-of-Staff orchestration service. */
export class OrchestrationService {
  private readonly store: Store;
  private readonly providers: Pick<ProviderRegistryPort, "listEntries">;
  private readonly clock: () => string;
  private readonly newId: () => string;
  private readonly logger: Logger;

  constructor(deps: OrchestrationServiceDeps) {
    this.store = deps.store;
    this.providers = deps.providers;
    this.clock = deps.clock ?? (() => new Date().toISOString());
    this.newId = deps.newId ?? (() => randomUUID());
    this.logger = deps.logger ?? getLogger("orchestration.service");
  }

  /** False when the user turned GrokBot off in Settings; every recording call then does nothing. */
  isEnabled(): boolean {
    return this.readPreferences().grokBotEnabled;
  }

  getTopologySnapshot(): OrchestrationTopologySnapshot {
    if (!this.isEnabled()) {
      return {
        enabled: false,
        layers: [],
        activeHandoffs: [],
        connectedConnectors: [],
        recentHandoffs: [],
      };
    }
    return buildTopologySnapshot(
      this.store,
      this.providers.listEntries(),
      this.listHandoffs(),
      this.listRecentHandoffs(),
    );
  }

  /** The latest finished handoffs, newest first. */
  listRecentHandoffs(): CompletedHandoff[] {
    return this.store.getValue(ORCHESTRATION_RECENT_KEY, RECENT_HANDOFFS_SCHEMA) ?? [];
  }

  listHandoffs(): TypedHandoff[] {
    return this.store.getValue(ORCHESTRATION_HANDOFFS_KEY, HANDOFFS_SCHEMA) ?? [];
  }

  getHandoff(handoffId: string): TypedHandoff | null {
    return this.listHandoffs().find((h) => h.id === handoffId) ?? null;
  }

  /** With GrokBot off this returns the handoff it would have recorded and stores nothing. */
  recordHandoff(input: RecordHandoffInput): TypedHandoff {
    const candidate: TypedHandoff = {
      id: input.id ?? this.newId(),
      fromLayer: input.fromLayer,
      toLayer: input.toLayer,
      fromRole: input.fromRole,
      toRole: input.toRole,
      assignee: input.assignee ?? null,
      objective: input.objective,
      writeBoundary: input.writeBoundary,
      contextFiles: input.contextFiles ?? [],
      acceptanceChecks: input.acceptanceChecks ?? [],
      budget: {
        maxTurns: input.budget?.maxTurns ?? null,
        maxMinutes: input.budget?.maxMinutes ?? null,
        requireHumanApprovalOnRisk: input.budget?.requireHumanApprovalOnRisk ?? true,
      },
      createdAt: input.createdAt ?? this.clock(),
    };
    if (!this.isEnabled()) return candidate;

    const parsed = TypedHandoffSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new ValidationError(`Invalid typed handoff: ${formatZodIssues(parsed.error)}`);
    }
    const handoff = parsed.data;
    validateBoundaryShape(handoff.writeBoundary);
    if (input.touchedPaths !== undefined) {
      assertWriteBoundary(handoff.writeBoundary, input.touchedPaths);
    }

    this.store.transaction((tx) => {
      const existing = tx.getValue(ORCHESTRATION_HANDOFFS_KEY, HANDOFFS_SCHEMA) ?? [];
      const idx = existing.findIndex((entry) => entry.id === handoff.id);
      const next =
        idx >= 0
          ? existing.map((entry, i) => (i === idx ? handoff : entry))
          : [...existing, handoff];
      tx.setValue(ORCHESTRATION_HANDOFFS_KEY, next);
    });
    this.logger.debug("Recorded orchestration handoff", {
      handoffId: handoff.id,
      fromLayer: handoff.fromLayer,
      toLayer: handoff.toLayer,
    });
    return handoff;
  }

  validateHandoffWrites(handoffId: string, touchedPaths: readonly string[]): void {
    const handoff = this.requireHandoff(handoffId);
    assertWriteBoundary(handoff.writeBoundary, touchedPaths);
  }

  /**
   * Completes a handoff and throws `ValidationError` when `touchedPaths` break its write boundary,
   * leaving it active. With GrokBot off it changes nothing and returns the stored handoff.
   */
  completeHandoff(handoffId: string, touchedPaths: readonly string[] = []): TypedHandoff {
    const handoff = this.requireHandoff(handoffId);
    if (!this.isEnabled()) return handoff;
    if (touchedPaths.length > 0) {
      assertWriteBoundary(handoff.writeBoundary, touchedPaths);
    }
    this.finishHandoff(handoffId, touchedPaths);
    return handoff;
  }

  /**
   * Completes a handoff for the team engine: boundary violations are recorded on the finished
   * handoff, never thrown. Returns null for an unknown id or when GrokBot is off; in the off case an
   * active handoff opened before the switch is still dropped, so a toggle never strands one.
   */
  finishHandoff(handoffId: string, touchedPaths: readonly string[] = []): CompletedHandoff | null {
    const enabled = this.isEnabled();
    const completedAt = this.clock();
    return this.store.transaction((tx) => {
      const active = tx.getValue(ORCHESTRATION_HANDOFFS_KEY, HANDOFFS_SCHEMA) ?? [];
      const handoff = active.find((entry) => entry.id === handoffId);
      if (handoff === undefined) return null;
      tx.setValue(
        ORCHESTRATION_HANDOFFS_KEY,
        active.filter((entry) => entry.id !== handoffId),
      );
      if (!enabled) return null;
      const completed: CompletedHandoff = {
        handoff,
        completedAt,
        violations: evaluateWriteBoundary(handoff.writeBoundary, touchedPaths),
      };
      const recent = tx.getValue(ORCHESTRATION_RECENT_KEY, RECENT_HANDOFFS_SCHEMA) ?? [];
      tx.setValue(ORCHESTRATION_RECENT_KEY, [completed, ...recent].slice(0, RECENT_HANDOFF_LIMIT));
      return completed;
    });
  }

  /** Drops every active handoff. A restarted server has no team driver left to finish them. */
  discardActiveHandoffs(): void {
    this.store.transaction((tx) => {
      tx.setValue(ORCHESTRATION_HANDOFFS_KEY, []);
    });
  }

  listGroups(): Group[] {
    return this.readPreferences().groups;
  }

  getGroup(groupId: string): Group | null {
    return this.listGroups().find((group) => group.id === groupId) ?? null;
  }

  saveGroup(group: Group): Group {
    const parsed = GroupSchema.safeParse(group);
    if (!parsed.success) {
      throw new ValidationError(`Invalid group: ${formatZodIssues(parsed.error)}`);
    }
    const valid = parsed.data;
    const memberIds = new Set<string>();
    for (const member of valid.members) {
      if (memberIds.has(member.id)) {
        throw new ValidationError(`Duplicate group member id "${member.id}"`);
      }
      memberIds.add(member.id);
    }

    this.store.transaction((tx) => {
      const prefs = readPrefsFromTx(tx);
      const idx = prefs.groups.findIndex((entry) => entry.id === valid.id);
      const nextGroups =
        idx >= 0
          ? prefs.groups.map((entry, i) => (i === idx ? valid : entry))
          : [...prefs.groups, valid];
      tx.setValue(PREFERENCES_KEY, { ...prefs, groups: nextGroups });
    });
    return valid;
  }

  deleteGroup(groupId: string): { ok: true } {
    this.store.transaction((tx) => {
      const prefs = readPrefsFromTx(tx);
      if (!prefs.groups.some((entry) => entry.id === groupId)) {
        throw new NotFoundError("Group", groupId);
      }
      const nextGroups = prefs.groups.filter((entry) => entry.id !== groupId);
      const nextDefaultId = prefs.defaultGroupId === groupId ? null : prefs.defaultGroupId;
      tx.setValue(PREFERENCES_KEY, {
        ...prefs,
        groups: nextGroups,
        defaultGroupId: nextDefaultId,
      });
    });
    return { ok: true };
  }

  getDefaultGroup(): Group | null {
    const prefs = this.readPreferences();
    if (prefs.defaultGroupId === null) return null;
    return prefs.groups.find((group) => group.id === prefs.defaultGroupId) ?? null;
  }

  setDefaultGroup(groupId: string | null): Group | null {
    return this.store.transaction((tx) => {
      const prefs = readPrefsFromTx(tx);
      if (groupId === null) {
        tx.setValue(PREFERENCES_KEY, { ...prefs, defaultGroupId: null });
        return null;
      }
      const target = prefs.groups.find((group) => group.id === groupId);
      if (target === undefined) {
        throw new NotFoundError("Group", groupId);
      }
      tx.setValue(PREFERENCES_KEY, { ...prefs, defaultGroupId: groupId });
      return target;
    });
  }

  compileGroupOptions(groupOrId: string | Group): TeamOptions {
    const group = this.resolveGroup(groupOrId);
    return compileGroup(group);
  }

  getGroupReadiness(groupOrId: string | Group): GroupReadiness {
    const group = this.resolveGroup(groupOrId);
    return describeGroup(group, this.providers.listEntries());
  }

  computeModelScorecard(filter: ScorecardFilter = {}): ModelScorecardEntry[] {
    const runs =
      filter.runId !== undefined
        ? (() => {
            const single = this.store.getTeamRun(filter.runId);
            return single === null ? [] : [single];
          })()
        : this.store.listTeamRuns(
            filter.projectId !== undefined ? { projectId: filter.projectId } : {},
          );

    const samples: ScorecardSample[] = [];
    for (const run of runs) {
      for (const task of this.store.listTeamTasks(run.id)) {
        if (task.assignee === null || task.verdicts.length === 0) continue;

        const maxRound = Math.max(...task.verdicts.map((v) => v.round));
        const finalVerdicts = task.verdicts.filter((v) => v.round === maxRound);
        const avgScore = finalVerdicts.reduce((sum, v) => sum + v.score, 0) / finalVerdicts.length;
        const round1 = task.verdicts.filter((v) => v.round === 1);
        const passedFirstTry =
          round1.length > 0 && round1.every((v) => v.decision === "pass") && task.attempts <= 1;

        const threadIds = new Set(task.workerThreadIds);
        if (task.activeThreadId !== null) threadIds.add(task.activeThreadId);
        let runTurns = 0;
        for (const threadId of threadIds) {
          runTurns += this.store.listRuns(threadId, { limit: 500 }).length;
        }
        const turns = runTurns > 0 ? runTurns : Math.max(1, task.attempts, task.reviewRound);

        samples.push({
          profileId: task.assignee.profileId,
          model: task.assignee.model,
          passedFirstTry,
          score: avgScore,
          turns,
        });
      }
    }

    return computeModelScorecard(samples);
  }

  private requireHandoff(handoffId: string): TypedHandoff {
    const handoff = this.getHandoff(handoffId);
    if (handoff === null) throw new NotFoundError("TypedHandoff", handoffId);
    return handoff;
  }

  private resolveGroup(groupOrId: string | Group): Group {
    if (typeof groupOrId === "string") {
      const found = this.getGroup(groupOrId);
      if (found === null) throw new NotFoundError("Group", groupOrId);
      return found;
    }
    const parsed = GroupSchema.safeParse(groupOrId);
    if (!parsed.success) {
      throw new ValidationError(`Invalid group: ${formatZodIssues(parsed.error)}`);
    }
    return parsed.data;
  }

  private readPreferences(): Preferences {
    return (
      this.store.getValue(PREFERENCES_KEY, PreferencesSchema) ?? {
        ...DEFAULT_PREFERENCES,
        remote: { ...DEFAULT_PREFERENCES.remote },
      }
    );
  }
}

function readPrefsFromTx(tx: Pick<StoreReader, "getValue">): Preferences {
  return (
    tx.getValue(PREFERENCES_KEY, PreferencesSchema) ?? {
      ...DEFAULT_PREFERENCES,
      remote: { ...DEFAULT_PREFERENCES.remote },
    }
  );
}

function validateBoundaryShape(boundary: WriteBoundary): void {
  if (boundary.mode === "read_only" && boundary.allowedPaths.length > 0) {
    throw new ValidationError("read_only write boundary cannot declare allowedPaths");
  }
  if (boundary.mode === "scoped_files" && boundary.allowedPaths.length === 0) {
    throw new ValidationError("scoped_files write boundary requires at least one allowedPath");
  }
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.map(String).join(".");
      return path === "" ? issue.message : `${path}: ${issue.message}`;
    })
    .join("; ");
}
