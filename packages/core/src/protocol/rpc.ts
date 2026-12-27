import { z } from "zod";

import { PreferencesPatchSchema, PreferencesSchema } from "../preferences.js";
import {
  FolderBrowseParamsSchema,
  FolderBrowseResultSchema,
  FolderSearchParamsSchema,
  FolderSearchResultSchema,
} from "./folders.js";
import {
  HumanQuestionSchema,
  WorkflowDefinitionSchema,
  WorkflowRunSchema,
  WorkflowTriggerInputSchema,
} from "../automation/workflowModel.js";
import {
  ScheduleDeliverySchema,
  ScheduleSpecInputSchema,
  ScheduledTaskSchema,
} from "../automation/scheduleModel.js";
import {
  ModelScorecardEntrySchema,
  OrchestrationTopologySnapshotSchema,
} from "../orchestration/layers.js";
import { BackendRpc } from "../backends/backendContract.js";
import { CouncilRpc } from "../council/councilRpc.js";
import { ProjectFactsRpc } from "../facts/projectFactsRpc.js";
import { McpServersRpc } from "../mcp/mcpServers.js";
import { PlaybookRpc } from "../playbook/playbookRpc.js";
import { RequestDecisionSchema } from "../provider/adapterEvents.js";
import { ModelRefSchema, ModelSelectionSchema } from "../provider/models.js";
import { PermissionModeSchema } from "../provider/permissionModes.js";
import { ProviderProfileSchema } from "../provider/profiles.js";
import { AttachmentSchema } from "../provider/turnItems.js";
import { ProviderEntrySchema, ThreadItemSchema } from "../sync/streams.js";
import {
  TeamFinishActionSchema,
  TeamFinishResultSchema,
  TeamOptionsSchema,
  TeamRunSchema,
} from "../team/teamModel.js";
import { TeamPlanSchema } from "../team/teamPlan.js";
import {
  LinkedPullRequestSchema,
  ProjectSchema,
  RequestStateSchema,
  RunSchema,
  ThreadLifecycleSchema,
  ThreadSchema,
} from "../thread/threadModel.js";
import { TimerRpc } from "../timers/timerContract.js";
import {
  UsageScanStateSchema,
  UsageSummaryRangeSchema,
  UsageSummarySchema,
} from "../usage/usageSummary.js";

export const GitStatusSchema = z.object({
  isRepo: z.boolean(),
  branch: z.string().nullable(),
  upstream: z.string().nullable(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  files: z.array(
    z.object({
      path: z.string(),
      status: z.enum(["added", "modified", "deleted", "renamed", "untracked", "conflicted"]),
      staged: z.boolean(),
    }),
  ),
  /** GitHub CLI available and signed in, so pull requests can be opened. */
  canOpenPullRequest: z.boolean(),
});
export type GitStatus = z.infer<typeof GitStatusSchema>;

export const DiffFileSchema = z.object({
  path: z.string(),
  oldPath: z.string().optional(),
  kind: z.enum(["add", "modify", "delete", "rename"]),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /** Unified diff for this file; empty when binary. */
  patch: z.string(),
  binary: z.boolean(),
  truncated: z.boolean(),
});
export type DiffFile = z.infer<typeof DiffFileSchema>;

export const DiffSchema = z.object({
  baseRef: z.string().nullable(),
  files: z.array(DiffFileSchema),
});
export type Diff = z.infer<typeof DiffSchema>;

export const PullRequestSummarySchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.string(),
  draft: z.boolean(),
  url: z.string(),
  headRefName: z.string(),
  baseRefName: z.string(),
  author: z.string(),
  updatedAt: z.string(),
});
export type PullRequestSummary = z.infer<typeof PullRequestSummarySchema>;

export const PullRequestCheckSchema = z.object({
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  url: z.string().nullable(),
});
export type PullRequestCheck = z.infer<typeof PullRequestCheckSchema>;

export const PullRequestCommentSchema = z.object({
  id: z.string(),
  author: z.string(),
  body: z.string(),
  createdAt: z.string(),
  path: z.string().nullable(),
  line: z.number().int().nullable(),
});
export type PullRequestComment = z.infer<typeof PullRequestCommentSchema>;

export const PullRequestDetailSchema = PullRequestSummarySchema.extend({
  body: z.string(),
  mergeable: z.string().nullable(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  changedFiles: z.number().int().nonnegative(),
  checks: z.array(PullRequestCheckSchema),
  comments: z.array(PullRequestCommentSchema),
  commits: z.array(z.object({ sha: z.string(), message: z.string(), author: z.string() })),
  files: z.array(DiffFileSchema),
});
export type PullRequestDetail = z.infer<typeof PullRequestDetailSchema>;

export const LocalPreviewSessionSchema = z.object({
  id: z.string().min(1),
  targetOrigin: z.string().min(1),
  initialPath: z.string(),
  proxyBaseUrl: z.string().min(1),
  /** Dedicated loopback origin for cross-origin iframe isolation when bound. */
  previewOrigin: z.string().min(1).optional(),
  /** Short-lived single-use bootstrap grant exchanged at `${previewOrigin}${proxyBaseUrl}/_auth`. */
  grant: z.string().min(1).optional(),
  createdAt: z.string(),
});
export type LocalPreviewSession = z.infer<typeof LocalPreviewSessionSchema>;

export const DevicePermissionsSchema = z.object({
  filesystemWrite: z.boolean().default(true),
});
export type DevicePermissions = z.infer<typeof DevicePermissionsSchema>;

export const UsageRangeSchema = z.enum(["24h", "7d", "30d", "90d"]);
export type UsageRange = z.infer<typeof UsageRangeSchema>;

export const UsageBreakdownRowSchema = z.object({
  profileId: z.string(),
  providerKind: z.string(),
  model: z.string(),
  turns: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
});
export type UsageBreakdownRow = z.infer<typeof UsageBreakdownRowSchema>;

export const UsageDayBucketSchema = z.object({
  day: z.string(),
  turns: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
});
export type UsageDayBucket = z.infer<typeof UsageDayBucketSchema>;

export const UsageHistorySchema = z.object({
  range: UsageRangeSchema,
  totalTurns: z.number().int().nonnegative(),
  totalInputTokens: z.number().int().nonnegative(),
  totalOutputTokens: z.number().int().nonnegative(),
  totalCachedInputTokens: z.number().int().nonnegative(),
  cacheHitRate: z.number().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  byModel: z.array(UsageBreakdownRowSchema),
  byDay: z.array(UsageDayBucketSchema),
});
export type UsageHistory = z.infer<typeof UsageHistorySchema>;

export const ActiveChildProcessSchema = z.object({
  kind: z.enum(["thread", "terminal"]),
  id: z.string(),
  label: z.string(),
  profileId: z.string().nullable(),
});
export type ActiveChildProcess = z.infer<typeof ActiveChildProcessSchema>;

export const LogEntrySchema = z.object({
  t: z.string(),
  level: z.string(),
  name: z.string(),
  msg: z.string(),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;

export const MaintenanceDiagnosticsSchema = z.object({
  uptimeSeconds: z.number().nonnegative(),
  memoryRssBytes: z.number().nonnegative(),
  memoryHeapUsedBytes: z.number().nonnegative(),
  dbSizeBytes: z.number().nonnegative(),
  dbReclaimableBytes: z.number().nonnegative(),
  eventCount: z.number().int().nonnegative(),
  usageRecordCount: z.number().int().nonnegative(),
  /**
   * Stored records left out of lists since the server started, because they are damaged or were
   * written by a newer version. They stay stored.
   */
  unreadableRows: z.number().int().nonnegative().optional(),
  activeChildren: z.array(ActiveChildProcessSchema),
  recentLogs: z.array(LogEntrySchema),
});
export type MaintenanceDiagnostics = z.infer<typeof MaintenanceDiagnosticsSchema>;

export const ReclaimResultSchema = z.object({
  dryRun: z.boolean(),
  prunedEvents: z.number().int().nonnegative(),
  prunedUsageRecords: z.number().int().nonnegative(),
  beforeBytes: z.number().nonnegative(),
  afterBytes: z.number().nonnegative(),
  reclaimedBytes: z.number().nonnegative(),
  /** Uploads older than a day that nothing uses, and what they take on disk beside the database. */
  unusedAttachments: z.number().int().nonnegative().optional(),
  unusedAttachmentBytes: z.number().nonnegative().optional(),
  /** Undo points of chat turns older than thirty days: found, or deleted when that was asked. */
  oldCheckpoints: z.number().int().nonnegative().optional(),
});
export type ReclaimResult = z.infer<typeof ReclaimResultSchema>;

export const DeviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
  permissions: DevicePermissionsSchema.default({ filesystemWrite: true }),
});
export type Device = z.infer<typeof DeviceSchema>;

const Ok = z.object({ ok: z.literal(true) });
const Empty = z.object({});
const id = z.string().min(1);
const input = { text: z.string(), attachments: z.array(AttachmentSchema) };

function method<P extends z.ZodType, R extends z.ZodType>(
  params: P,
  result: R,
): { params: P; result: R } {
  return { params, result };
}

type RpcTable = Readonly<Record<string, readonly [z.ZodType, z.ZodType]>>;
type MethodsOf<T extends RpcTable> = { [K in keyof T]: { params: T[K][0]; result: T[K][1] } };

/** Turns a feature's [params, result] table into RpcMethods entries. */
function methodsFrom<T extends RpcTable>(table: T): MethodsOf<T> {
  const methods: Record<string, { params: z.ZodType; result: z.ZodType }> = {};
  for (const [name, [params, result]] of Object.entries(table)) methods[name] = { params, result };
  return methods as MethodsOf<T>;
}

/** Every request the web client can make. The server validates `params` with these schemas. */
export const RpcMethods = {
  "projects.add": method(
    z.object({ path: z.string().min(1), name: z.string().optional() }),
    ProjectSchema,
  ),
  "projects.update": method(
    z.object({
      projectId: id,
      patch: z.object({
        name: z.string().min(1).optional(),
        checkCommand: z.string().nullable().optional(),
        defaultModel: ModelRefSchema.nullable().optional(),
        defaultMode: PermissionModeSchema.optional(),
      }),
    }),
    ProjectSchema,
  ),
  "projects.remove": method(z.object({ projectId: id }), Ok),

  "threads.create": method(
    z
      .object({
        projectId: id.nullable(),
        profileId: id,
        model: ModelSelectionSchema,
        mode: PermissionModeSchema,
        title: z.string().optional(),
        /** A null workspace uses the project checkout. A new worktree may name its branch. */
        worktree: z
          .object({ branch: z.string().optional(), reuseFromThreadId: id.optional() })
          .refine(
            ({ branch, reuseFromThreadId }) =>
              branch === undefined || reuseFromThreadId === undefined,
            {
              message: "Choose a new branch or an existing thread worktree",
            },
          )
          .nullable(),
        light: z.boolean().optional(),
        message: z.object(input).optional(),
      })
      .refine(({ projectId, worktree }) => projectId !== null || worktree === null, {
        message: "Scratch threads cannot use a git worktree until promoted to a project",
      }),
    ThreadSchema,
  ),
  /** queue: run after the current turn; steer: add to the running turn; interrupt: stop it, then run. */
  "threads.send": method(
    z.object({
      threadId: id,
      ...input,
      delivery: z.enum(["queue", "steer", "interrupt"]),
      /** The client wrote the text from what others said, such as a council's decision. */
      composed: z.boolean().optional(),
      /**
       * Made by the client, one for each message. A message sent again with the same id, as after a
       * lost connection, is not taken twice: the answer names the run that has it.
       */
      clientMessageId: z.string().min(1).max(100).optional(),
    }),
    z.object({ runId: id }),
  ),
  "threads.interrupt": method(
    z.object({
      threadId: id,
      /**
       * The run that the caller saw at work. When it has ended meanwhile, what goes on in the
       * background is left alone; without it that ends too, once no turn runs.
       */
      runId: id.optional(),
    }),
    Ok,
  ),
  "threads.respond": method(
    z.object({ threadId: id, requestId: id, decision: RequestDecisionSchema }),
    Ok,
  ),
  "threads.update": method(
    z.object({
      threadId: id,
      patch: z.object({
        title: z.string().optional(),
        profileId: z.string().optional(),
        model: ModelSelectionSchema.optional(),
        mode: PermissionModeSchema.optional(),
        archived: z.boolean().optional(),
        pinned: z.boolean().optional(),
        lifecycle: ThreadLifecycleSchema.optional(),
        snoozedUntil: z.string().nullable().optional(),
        autoSettle: z.enum(["default", "never"]).optional(),
        sortOrder: z.number().int().optional(),
        linkedPr: LinkedPullRequestSchema.nullable().optional(),
        /** Counts from the next message on, which opens a new session that resumes this one. */
        light: z.boolean().optional(),
      }),
    }),
    ThreadSchema,
  ),
  "threads.delete": method(
    z.object({ threadId: id }),
    Ok.extend({
      /** The thread's own worktree, when removing it could have lost something. */
      keptWorktree: z.object({ path: z.string(), reason: z.string() }).optional(),
    }),
  ),
  "threads.history": method(
    z.object({
      threadId: id,
      beforeOrdinal: z.number().int().positive(),
      maxRuns: z.number().int().min(1).max(50),
    }),
    z.object({
      runs: z.array(RunSchema),
      items: z.array(ThreadItemSchema),
      requests: z.array(RequestStateSchema),
      hasOlder: z.boolean(),
    }),
  ),
  "threads.fork": method(z.object({ threadId: id, title: z.string().optional() }), ThreadSchema),
  /** Restores the workspace to the checkpoint taken before `runId` started. */
  "threads.revert": method(z.object({ threadId: id, runId: id }), Ok),
  "threads.listArchived": method(z.object({ projectId: id.optional() }), z.array(ThreadSchema)),
  "threads.promoteScratch": method(
    z.object({
      threadId: id,
      name: z.string().min(1).optional(),
      initGit: z.boolean().default(true),
    }),
    z.object({ project: ProjectSchema, thread: ThreadSchema }),
  ),
  "threads.move": method(
    z.object({
      threadId: id,
      targetProjectId: id,
      keepWorktreeBranch: z.boolean().default(true),
    }),
    ThreadSchema,
  ),
  "threads.worktreeHealth": method(
    z.object({ threadId: id }),
    z.object({
      status: z.enum(["ok", "not_worktree", "missing_dir", "missing_branch"]),
      path: z.string().nullable(),
      branch: z.string().nullable(),
    }),
  ),
  "threads.recoverWorktree": method(
    z.object({
      threadId: id,
      strategy: z.enum(["recreate", "detach_to_project"]),
    }),
    ThreadSchema,
  ),
  "threads.reorder": method(z.object({ threadIds: z.array(id).min(1) }), Ok),

  "git.status": method(
    z
      .object({ projectId: id.nullable(), threadId: id.optional() })
      .refine(({ projectId, threadId }) => projectId !== null || threadId !== undefined, {
        message: "Provide projectId or threadId",
      }),
    GitStatusSchema,
  ),
  /** run: changes made during one run; thread: everything since the thread started. */
  "git.diff": method(
    z.object({
      threadId: id,
      scope: z.enum(["run", "thread", "uncommitted", "changes", "commit"]),
      runId: id.optional(),
      commitSha: z.string().min(4).max(64).optional(),
      hideWhitespace: z.boolean().optional(),
    }),
    DiffSchema,
  ),
  /** Message is generated by the thread's agent when omitted. */
  "git.commit": method(
    z
      .object({ projectId: id.nullable(), threadId: id.optional(), message: z.string().optional() })
      .refine(({ projectId, threadId }) => projectId !== null || threadId !== undefined, {
        message: "Provide projectId or threadId",
      }),
    z.object({ commit: z.string(), message: z.string() }),
  ),
  "git.push": method(
    z
      .object({ projectId: id.nullable(), threadId: id.optional() })
      .refine(({ projectId, threadId }) => projectId !== null || threadId !== undefined, {
        message: "Provide projectId or threadId",
      }),
    Ok,
  ),
  "git.openPullRequest": method(
    z
      .object({
        projectId: id.nullable(),
        threadId: id.optional(),
        title: z.string().optional(),
        body: z.string().optional(),
        draft: z.boolean(),
      })
      .refine(({ projectId, threadId }) => projectId !== null || threadId !== undefined, {
        message: "Provide projectId or threadId",
      }),
    z.object({ url: z.string() }),
  ),
  "git.branches": method(
    z.object({ projectId: id }),
    z.object({ current: z.string().nullable(), branches: z.array(z.string()) }),
  ),
  "git.commits": method(
    z.object({
      projectId: id.nullable(),
      threadId: id.optional(),
      limit: z.number().int().min(1).max(100).default(100),
    }),
    z.array(
      z.object({
        sha: z.string(),
        shortSha: z.string(),
        subject: z.string(),
        author: z.string(),
        at: z.string(),
      }),
    ),
  ),
  "git.listPullRequests": method(
    z.object({
      projectId: id.nullable(),
      threadId: id.optional(),
      state: z.enum(["open", "closed", "all"]).default("open"),
    }),
    z.object({
      available: z.boolean(),
      reason: z.string().nullable(),
      items: z.array(PullRequestSummarySchema),
    }),
  ),
  "git.getPullRequest": method(
    z.object({
      projectId: id.nullable(),
      threadId: id.optional(),
      number: z.number().int().positive(),
    }),
    PullRequestDetailSchema,
  ),
  "git.commentPullRequest": method(
    z.object({
      projectId: id.nullable(),
      threadId: id.optional(),
      number: z.number().int().positive(),
      body: z.string().min(1).max(20_000),
    }),
    Ok,
  ),
  "git.mergePullRequest": method(
    z.object({
      projectId: id.nullable(),
      threadId: id.optional(),
      number: z.number().int().positive(),
      method: z.enum(["merge", "squash", "rebase"]).default("squash"),
    }),
    Ok,
  ),
  "git.linkPullRequest": method(
    z.object({ threadId: id, pullRequest: LinkedPullRequestSchema.nullable() }),
    ThreadSchema,
  ),

  "files.search": method(
    z
      .object({
        projectId: id.nullable(),
        threadId: id.optional(),
        query: z.string(),
        limit: z.number().int().min(1).max(200),
      })
      .refine(({ projectId, threadId }) => projectId !== null || threadId !== undefined, {
        message: "Provide projectId or threadId",
      }),
    z.array(z.object({ path: z.string(), kind: z.enum(["file", "dir"]) })),
  ),
  /** Host session only: lists this PC's folders for the Add project picker. */
  "folders.browse": method(FolderBrowseParamsSchema, FolderBrowseResultSchema),
  "folders.search": method(FolderSearchParamsSchema, FolderSearchResultSchema),
  "files.read": method(
    z
      .object({ projectId: id.nullable(), threadId: id.optional(), path: z.string().min(1) })
      .refine(({ projectId, threadId }) => projectId !== null || threadId !== undefined, {
        message: "Provide projectId or threadId",
      }),
    z.object({
      text: z.string(),
      truncated: z.boolean(),
      binary: z.boolean(),
      /** Modification time in milliseconds, so a later write can detect a concurrent change. */
      mtimeMs: z.number().optional(),
    }),
  ),
  "files.write": method(
    z
      .object({
        projectId: id.nullable(),
        threadId: id.optional(),
        path: z.string().min(1),
        text: z.string(),
        expectedMtimeMs: z.number().optional(),
      })
      .refine(({ projectId, threadId }) => projectId !== null || threadId !== undefined, {
        message: "Provide projectId or threadId",
      }),
    z.object({ ok: z.literal(true), mtimeMs: z.number() }),
  ),

  "preview.listLocalServers": method(
    Empty,
    z.array(
      z.object({
        port: z.number().int().min(1).max(65535),
        url: z.string(),
        label: z.string(),
      }),
    ),
  ),
  "preview.open": method(z.object({ url: z.string().min(1) }), LocalPreviewSessionSchema),
  "preview.close": method(z.object({ sessionId: id }), Ok),

  "usage.history": method(z.object({ range: UsageRangeSchema }), UsageHistorySchema),
  "usage.summary": method(z.object({ range: UsageSummaryRangeSchema }), UsageSummarySchema),
  "usage.rescan": method(Empty, UsageScanStateSchema),
  ...methodsFrom(BackendRpc),
  ...methodsFrom(TimerRpc),
  ...methodsFrom(CouncilRpc),
  ...methodsFrom(PlaybookRpc),
  ...methodsFrom(ProjectFactsRpc),
  ...methodsFrom(McpServersRpc),
  "orchestration.topology": method(Empty, OrchestrationTopologySnapshotSchema),
  "orchestration.scorecard": method(
    z.object({ projectId: id.optional(), runId: id.optional() }),
    z.object({ entries: z.array(ModelScorecardEntrySchema) }),
  ),
  "maintenance.diagnostics": method(Empty, MaintenanceDiagnosticsSchema),
  "maintenance.reclaim": method(
    z.object({
      dryRun: z.boolean().default(false),
      pruneEventsOlderThanDays: z.number().int().min(1).max(365).default(30),
      /** Chat turns older than thirty days can then no longer be undone. Left out, none is deleted. */
      deleteOldCheckpoints: z.boolean().optional(),
    }),
    ReclaimResultSchema,
  ),
  "maintenance.stopChild": method(z.object({ kind: z.enum(["thread", "terminal"]), id }), Ok),

  "providers.probe": method(z.object({ profileId: id }), ProviderEntrySchema),
  "providers.refreshQuota": method(z.object({ profileId: id }), ProviderEntrySchema),
  "providers.saveProfile": method(
    z.object({ profile: ProviderProfileSchema }),
    ProviderEntrySchema,
  ),
  "providers.removeProfile": method(z.object({ profileId: id }), Ok),

  "preferences.get": method(Empty, PreferencesSchema),
  "preferences.update": method(z.object({ patch: PreferencesPatchSchema }), PreferencesSchema),

  "teams.create": method(
    z.object({
      projectId: id,
      goal: z.string().min(1),
      options: TeamOptionsSchema.partial().optional(),
    }),
    TeamRunSchema,
  ),
  /** Optional `plan` replaces the proposed one (user edits) before execution starts. */
  "teams.approvePlan": method(z.object({ runId: id, plan: TeamPlanSchema.optional() }), Ok),
  "teams.rejectPlan": method(z.object({ runId: id, feedback: z.string().min(1) }), Ok),
  "teams.assign": method(
    z.object({ runId: id, taskId: id, assignee: ModelRefSchema.nullable() }),
    Ok,
  ),
  "teams.retryTask": method(z.object({ runId: id, taskId: id, note: z.string().optional() }), Ok),
  "teams.skipTask": method(z.object({ runId: id, taskId: id }), Ok),
  /** The user posts to the team board; `to` is "all" or a thread id. */
  "teams.post": method(z.object({ runId: id, to: id, text: z.string().min(1) }), Ok),
  "teams.finish": method(
    z.object({ runId: id, action: TeamFinishActionSchema }),
    TeamFinishResultSchema,
  ),
  /** Sends the run back to the conductor with feedback instead of finishing it. */
  "teams.feedback": method(z.object({ runId: id, text: z.string().min(1) }), Ok),
  "teams.cancel": method(z.object({ runId: id }), Ok),
  /** Goes on with a failed run: with its plan, or by planning again when it has none to go on with. */
  "teams.resume": method(z.object({ runId: id }), Ok),

  "terminals.open": method(
    z
      .object({
        projectId: id.nullable(),
        threadId: id.optional(),
        cols: z.number().int().min(2),
        rows: z.number().int().min(1),
      })
      .refine(({ projectId, threadId }) => projectId !== null || threadId !== undefined, {
        message: "Provide projectId or threadId",
      }),
    z.object({ terminalId: id }),
  ),
  "terminals.input": method(z.object({ terminalId: id, data: z.string() }), Ok),
  "terminals.resize": method(
    z.object({ terminalId: id, cols: z.number().int().min(2), rows: z.number().int().min(1) }),
    Ok,
  ),
  "terminals.close": method(z.object({ terminalId: id }), Ok),

  /**
   * The device that redeems the code starts with these permissions; left out, it may write.
   * Only the newest code works: making one ends the one before it.
   */
  "devices.createPairingCode": method(
    z.object({ permissions: DevicePermissionsSchema.optional() }),
    z.object({
      code: z.string(),
      expiresAt: z.string(),
      urls: z.array(z.string()),
      permissions: DevicePermissionsSchema.default({ filesystemWrite: true }),
    }),
  ),
  "devices.list": method(Empty, z.array(DeviceSchema)),
  /** What the caller itself may do, so that a client does not offer what would be refused. */
  "devices.access": method(Empty, DevicePermissionsSchema),
  "devices.revoke": method(z.object({ deviceId: id }), Ok),
  "devices.updatePermissions": method(
    z.object({ deviceId: id, permissions: DevicePermissionsSchema }),
    DeviceSchema,
  ),

  "workflows.list": method(Empty, z.array(WorkflowDefinitionSchema)),
  "workflows.save": method(
    z.object({
      workflow: WorkflowDefinitionSchema.omit({
        id: true,
        createdAt: true,
        updatedAt: true,
        nextRunAt: true,
        lastRunAt: true,
        triggers: true,
      }).extend({
        id: id.optional(),
        triggers: z.array(WorkflowTriggerInputSchema).default([{ kind: "manual" }]),
      }),
    }),
    WorkflowDefinitionSchema,
  ),
  "workflows.delete": method(z.object({ workflowId: id }), Ok),
  "workflows.start": method(
    z.object({
      workflowId: id,
      input: z.string().optional(),
      subject: z.string().optional(),
    }),
    WorkflowRunSchema,
  ),
  "workflows.resume": method(z.object({ runId: id }), WorkflowRunSchema),
  "workflows.cancel": method(z.object({ runId: id }), Ok),
  "humanQueue.answer": method(
    z.object({
      questionId: id,
      answer: z.string().min(1),
      reason: z.string().optional(),
    }),
    HumanQuestionSchema,
  ),

  "schedules.list": method(Empty, z.array(ScheduledTaskSchema)),
  "schedules.save": method(
    z.object({
      task: ScheduledTaskSchema.omit({
        id: true,
        createdAt: true,
        updatedAt: true,
        nextRunAt: true,
        lastRunAt: true,
        targetThreadId: true,
        schedule: true,
      }).extend({
        id: id.optional(),
        schedule: ScheduleSpecInputSchema,
        targetThreadId: z.string().nullable().optional(),
      }),
    }),
    ScheduledTaskSchema,
  ),
  "schedules.delete": method(z.object({ taskId: id }), Ok),
  "schedules.runNow": method(z.object({ taskId: id }), ScheduleDeliverySchema),
  "schedules.deliveries": method(
    z.object({ taskId: id.optional(), limit: z.number().int().min(1).max(200).default(50) }),
    z.array(ScheduleDeliverySchema),
  ),
} as const;

export type RpcMethod = keyof typeof RpcMethods;
export type RpcParams<M extends RpcMethod> = z.input<(typeof RpcMethods)[M]["params"]>;
export type RpcResult<M extends RpcMethod> = z.infer<(typeof RpcMethods)[M]["result"]>;
