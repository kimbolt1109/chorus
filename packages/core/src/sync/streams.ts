import { z } from "zod";

import { ProviderCapabilitiesSchema } from "../provider/capabilities.js";
import {
  ProviderProfileSchema,
  ProviderStatusSchema,
  UsageSnapshotSchema,
} from "../provider/profiles.js";
import { TurnItemSchema } from "../provider/turnItems.js";
import { TeamMessageSchema, TeamRunSchema, TeamTaskSchema } from "../team/teamModel.js";
import {
  ProjectSchema,
  RequestStateSchema,
  RunSchema,
  ThreadSchema,
} from "../thread/threadModel.js";

/**
 * Streams carry whole-entity upserts. Applying one is idempotent, so a client that replays an
 * event it already applied, or skips an intermediate one, still converges on server state.
 */

export const ProviderEntrySchema = z.object({
  profile: ProviderProfileSchema,
  capabilities: ProviderCapabilitiesSchema,
  status: ProviderStatusSchema.nullable(),
  quota: UsageSnapshotSchema.nullable(),
});
export type ProviderEntry = z.infer<typeof ProviderEntrySchema>;

/** Sidebar-level state: everything except transcripts. Archived threads are excluded. */
export const ShellSnapshotSchema = z.object({
  projects: z.array(ProjectSchema),
  threads: z.array(ThreadSchema),
  teamRuns: z.array(TeamRunSchema),
  providers: z.array(ProviderEntrySchema),
});
export type ShellSnapshot = z.infer<typeof ShellSnapshotSchema>;

export const ShellEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("project.upserted"), project: ProjectSchema }),
  z.object({ type: z.literal("project.removed"), projectId: z.string() }),
  z.object({ type: z.literal("thread.upserted"), thread: ThreadSchema }),
  /** Also sent when a thread is archived (it leaves the shell). */
  z.object({ type: z.literal("thread.removed"), threadId: z.string() }),
  z.object({ type: z.literal("team.upserted"), run: TeamRunSchema }),
  z.object({ type: z.literal("team.removed"), runId: z.string() }),
  z.object({ type: z.literal("provider.upserted"), entry: ProviderEntrySchema }),
  z.object({ type: z.literal("provider.removed"), profileId: z.string() }),
]);
export type ShellEvent = z.infer<typeof ShellEventSchema>;

/** A turn item with the run it belongs to; ordered by run ordinal then item arrival. */
export const ThreadItemSchema = z.object({ runId: z.string(), item: TurnItemSchema });
export type ThreadItem = z.infer<typeof ThreadItemSchema>;

/** One thread's transcript window: the newest runs, with `hasOlder` when history was cut. */
export const ThreadSnapshotSchema = z.object({
  thread: ThreadSchema,
  runs: z.array(RunSchema),
  items: z.array(ThreadItemSchema),
  requests: z.array(RequestStateSchema),
  hasOlder: z.boolean(),
});
export type ThreadSnapshot = z.infer<typeof ThreadSnapshotSchema>;

export const ThreadEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("thread.upserted"), thread: ThreadSchema }),
  z.object({ type: z.literal("thread.removed"), threadId: z.string() }),
  z.object({ type: z.literal("run.upserted"), run: RunSchema }),
  z.object({ type: z.literal("item.upserted"), runId: z.string(), item: TurnItemSchema }),
  z.object({ type: z.literal("request.upserted"), request: RequestStateSchema }),
]);
export type ThreadEvent = z.infer<typeof ThreadEventSchema>;

export const TeamSnapshotSchema = z.object({
  run: TeamRunSchema,
  tasks: z.array(TeamTaskSchema),
  messages: z.array(TeamMessageSchema),
});
export type TeamSnapshot = z.infer<typeof TeamSnapshotSchema>;

export const TeamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("team.upserted"), run: TeamRunSchema }),
  z.object({ type: z.literal("task.upserted"), task: TeamTaskSchema }),
  z.object({ type: z.literal("message.added"), message: TeamMessageSchema }),
]);
export type TeamEvent = z.infer<typeof TeamEventSchema>;

/** An event as stored and streamed: `seq` is strictly increasing per stream. */
export interface Sequenced<T> {
  seq: number;
  /** ISO-8601. */
  at: string;
  event: T;
}
