import { z } from "zod";

import { RequestDecisionSchema, RuntimeRequestSchema } from "../provider/adapterEvents.js";
import { ModelRefSchema, ModelSelectionSchema } from "../provider/models.js";
import { PermissionModeSchema } from "../provider/permissionModes.js";
import { AttachmentSchema, FailureSchema, TokenUsageSchema } from "../provider/turnItems.js";

const isoTime = z.string();

export const ProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** Absolute path of the repository root. */
  path: z.string().min(1),
  /** Command that proves the project still works (e.g. "pnpm test"); used by team integration. */
  checkCommand: z.string().nullable(),
  defaultModel: ModelRefSchema.nullable(),
  defaultMode: PermissionModeSchema,
  createdAt: isoTime,
  updatedAt: isoTime,
});
export type Project = z.infer<typeof ProjectSchema>;

export const TeamRoleSchema = z.enum([
  "conductor",
  "worker",
  "reviewer",
  "judge",
  "resolver",
  "fixer",
]);
export type TeamRole = z.infer<typeof TeamRoleSchema>;

export function isReadOnlyTeamRole(role: TeamRole | undefined): boolean {
  return role === "reviewer" || role === "judge";
}

export const ThreadStatusSchema = z.enum([
  "idle",
  "starting",
  "running",
  "waiting",
  "stopped",
  "error",
]);
export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;

export const ThreadLifecycleSchema = z.enum(["active", "settled", "snoozed"]);
export type ThreadLifecycle = z.infer<typeof ThreadLifecycleSchema>;

export const LinkedPullRequestSchema = z.object({
  number: z.number().int().positive(),
  url: z.string().min(1),
  title: z.string(),
  state: z.string(),
});
export type LinkedPullRequest = z.infer<typeof LinkedPullRequestSchema>;

/** The durable app thread. It outlives provider processes; `nativeSessionId` is only a reference. */
export const ThreadSchema = z.object({
  id: z.string().min(1),
  /** Null only for a scratch thread, which has no project until it is promoted. */
  projectId: z.string().min(1).nullable(),
  title: z.string(),
  profileId: z.string().min(1),
  model: ModelSelectionSchema,
  mode: PermissionModeSchema,
  status: ThreadStatusSchema,
  worktree: z.object({ path: z.string(), branch: z.string(), baseRef: z.string() }).nullable(),
  nativeSessionId: z.string().nullable(),
  parent: z
    .object({
      threadId: z.string(),
      kind: z.enum(["fork", "team"]),
      /** The parent's last turn a fork knows of; absent on forks stored before it was recorded. */
      throughOrdinal: z.number().int().nonnegative().optional(),
    })
    .nullable(),
  team: z
    .object({ runId: z.string(), taskId: z.string().nullable(), role: TeamRoleSchema })
    .nullable(),
  archived: z.boolean(),
  pinned: z.boolean(),
  /** True while the thread lives in its own scratch directory instead of a project. */
  scratch: z.boolean().default(false),
  /** Absolute directory path under `<dataDir>/scratch/<threadId>` while `scratch` is true. */
  scratchDir: z.string().nullable().default(null),
  lifecycle: ThreadLifecycleSchema.default("active"),
  /** ISO timestamp when a snoozed thread wakes automatically; null means indefinite snooze. */
  snoozedUntil: isoTime.nullable().default(null),
  autoSettle: z.enum(["default", "never"]).default("default"),
  /** Explicit sidebar order (lower comes first; 0 means fall back to updatedAt DESC). */
  sortOrder: z.number().int().default(0),
  linkedPr: LinkedPullRequestSchema.nullable().default(null),
  /**
   * Each time the files were put back to where a turn began, oldest first: which turn, and the last
   * turn there was by then. Absent when that never happened.
   */
  fileRestores: z
    .array(
      z.object({
        toOrdinal: z.number().int().positive(),
        afterOrdinal: z.number().int().positive(),
      }),
    )
    .optional(),
  /** Something the provider has not been told yet; it goes in front of the next message, once. */
  pendingNote: z.string().optional(),
  /**
   * Its sessions leave out the owner's own hooks, plugins, skills and MCP servers. Counts only with
   * a provider that has `lightThreads`, and never for a team's threads, which follow the team's rule.
   */
  light: z.boolean().optional(),
  /**
   * Agents at work in the background, as the CLI counts them; they can go on after their turn. A
   * server that never heard of any, or an older one, leaves this out.
   */
  agentsAtWork: z.number().int().nonnegative().optional(),
  /** Messages waiting for the running turn to finish. */
  queuedCount: z.number().int().nonnegative(),
  /** Latest context usage reported by the CLI. */
  tokens: TokenUsageSchema.nullable(),
  lastError: FailureSchema.nullable(),
  lastRunId: z.string().nullable(),
  createdAt: isoTime,
  updatedAt: isoTime,
});
export type Thread = z.infer<typeof ThreadSchema>;

export const RunStatusSchema = z.enum([
  "queued",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

/** One user message through to its terminal result (the UI calls it a turn). */
export const RunSchema = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  /** 1-based position in the thread. */
  ordinal: z.number().int().positive(),
  status: RunStatusSchema,
  input: z.object({ text: z.string(), attachments: z.array(AttachmentSchema) }),
  /** The owner wrote the message, now or for a timer. A schedule, a workflow or a team leaves this out. */
  fromOwner: z.boolean().optional(),
  /** The id the sender gave the message, by which a client finds out whether it arrived. */
  clientMessageId: z.string().optional(),
  model: ModelSelectionSchema,
  mode: PermissionModeSchema,
  /** Hidden git ref of the workspace before the run; null when the project is not a git repo. */
  checkpointRef: z.string().nullable(),
  failure: FailureSchema.nullable(),
  tokens: TokenUsageSchema.nullable(),
  queuedAt: isoTime,
  startedAt: isoTime.nullable(),
  endedAt: isoTime.nullable(),
});
export type Run = z.infer<typeof RunSchema>;

export const RequestStateSchema = z.object({
  threadId: z.string().min(1),
  runId: z.string().min(1),
  request: RuntimeRequestSchema,
  status: z.enum(["open", "answered", "cancelled", "expired"]),
  decision: RequestDecisionSchema.nullable(),
  resolvedAt: isoTime.nullable(),
});
export type RequestState = z.infer<typeof RequestStateSchema>;
