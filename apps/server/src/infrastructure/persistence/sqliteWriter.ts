import type {
  HumanQuestion,
  Project,
  RequestState,
  Run,
  ScheduleDelivery,
  ScheduledTask,
  TeamMessage,
  TeamRun,
  TeamTask,
  Thread,
  TurnItem,
  WorkflowDefinition,
  WorkflowRun,
} from "@chorus/core";

import type {
  StoredEvent,
  StoreWriter,
  StreamKey,
  UsageRecord,
} from "@/domain/persistence/store.js";

import { encodePayload } from "./rowCodec.js";
import type { SqliteEventFeed } from "./sqliteEventFeed.js";
import { SqliteUsageReader } from "./sqliteUsageReader.js";
import type { StatementCache } from "./statementCache.js";
import { rejectUnreadableRow } from "./unreadableRows.js";

/**
 * Every put is an upsert that updates in place. Do not use INSERT OR REPLACE here: replacing a
 * parent row fires its ON DELETE CASCADE and would wipe the children.
 *
 * Its lists throw on an unreadable row: what a transaction writes must not rest on a partial list.
 */
export class SqliteWriter extends SqliteUsageReader implements StoreWriter {
  constructor(
    statements: StatementCache,
    feed: SqliteEventFeed,
    private readonly noteUsageDataWritten: () => void = () => undefined,
  ) {
    super(statements, feed, rejectUnreadableRow);
  }

  putProject(project: Project): void {
    this.statements.run(
      `INSERT INTO projects (id, created_at, payload_json) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET created_at = excluded.created_at, payload_json = excluded.payload_json`,
      [project.id, project.createdAt, encodePayload(project)],
    );
  }

  deleteProject(id: string): void {
    this.statements.run("DELETE FROM projects WHERE id = ?", [id]);
  }

  putThread(thread: Thread): void {
    // `threads.project_id` is NOT NULL, so a scratch thread stores "" in the index column while
    // `payload_json` keeps the real `projectId: null`. A real project id is never empty, so a
    // project-scoped listing can never pick up a scratch thread.
    this.statements.run(
      `INSERT INTO threads (id, project_id, archived, updated_at, payload_json) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id, archived = excluded.archived,
         updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
      [
        thread.id,
        thread.projectId ?? "",
        thread.archived ? 1 : 0,
        thread.updatedAt,
        encodePayload(thread),
      ],
    );
  }

  deleteThread(id: string): void {
    this.statements.run("DELETE FROM threads WHERE id = ?", [id]);
  }

  putRun(run: Run): void {
    this.statements.run(
      `INSERT INTO runs (id, thread_id, ordinal, payload_json) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET thread_id = excluded.thread_id, ordinal = excluded.ordinal,
         payload_json = excluded.payload_json`,
      [run.id, run.threadId, run.ordinal, encodePayload(run)],
    );
  }

  putItem(threadId: string, runId: string, item: TurnItem): void {
    this.statements.run(
      `INSERT INTO items (run_id, item_id, thread_id, pos, payload_json)
       VALUES (?, ?, ?, (SELECT COALESCE(MAX(pos), 0) + 1 FROM items WHERE run_id = ?), ?)
       ON CONFLICT (run_id, item_id) DO UPDATE SET payload_json = excluded.payload_json`,
      [runId, item.id, threadId, runId, encodePayload(item)],
    );
  }

  putRequest(request: RequestState): void {
    this.statements.run(
      `INSERT INTO requests (thread_id, request_id, run_id, status, payload_json) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (thread_id, request_id) DO UPDATE SET run_id = excluded.run_id,
         status = excluded.status, payload_json = excluded.payload_json`,
      [request.threadId, request.request.id, request.runId, request.status, encodePayload(request)],
    );
  }

  putTeamRun(run: TeamRun): void {
    this.statements.run(
      `INSERT INTO team_runs (id, project_id, status, created_at, payload_json) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id, status = excluded.status,
         created_at = excluded.created_at, payload_json = excluded.payload_json`,
      [run.id, run.projectId, run.status, run.createdAt, encodePayload(run)],
    );
  }

  putTeamTask(task: TeamTask): void {
    this.statements.run(
      `INSERT INTO team_tasks (run_id, task_id, payload_json) VALUES (?, ?, ?)
       ON CONFLICT (run_id, task_id) DO UPDATE SET payload_json = excluded.payload_json`,
      [task.runId, task.id, encodePayload(task)],
    );
  }

  putTeamMessage(message: TeamMessage): void {
    this.statements.run(
      `INSERT INTO team_messages (run_id, message_id, at, payload_json) VALUES (?, ?, ?, ?)
       ON CONFLICT (run_id, message_id) DO UPDATE SET at = excluded.at, payload_json = excluded.payload_json`,
      [message.runId, message.id, message.at, encodePayload(message)],
    );
  }

  putWorkflow(workflow: WorkflowDefinition): void {
    this.statements.run(
      `INSERT INTO workflows (id, project_id, enabled, updated_at, payload_json) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id, enabled = excluded.enabled,
         updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
      [
        workflow.id,
        workflow.projectId,
        workflow.enabled ? 1 : 0,
        workflow.updatedAt,
        encodePayload(workflow),
      ],
    );
  }

  deleteWorkflow(id: string): void {
    this.statements.run("DELETE FROM workflows WHERE id = ?", [id]);
  }

  putWorkflowRun(run: WorkflowRun): void {
    this.statements.run(
      `INSERT INTO workflow_runs (id, workflow_id, status, created_at, payload_json) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET workflow_id = excluded.workflow_id, status = excluded.status,
         created_at = excluded.created_at, payload_json = excluded.payload_json`,
      [run.id, run.workflowId, run.status, run.createdAt, encodePayload(run)],
    );
  }

  putHumanQuestion(question: HumanQuestion): void {
    this.statements.run(
      `INSERT INTO human_questions (id, workflow_run_id, status, created_at, payload_json)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET workflow_run_id = excluded.workflow_run_id,
         status = excluded.status, created_at = excluded.created_at,
         payload_json = excluded.payload_json`,
      [
        question.id,
        question.workflowRunId,
        question.status,
        question.createdAt,
        encodePayload(question),
      ],
    );
  }

  putScheduledTask(task: ScheduledTask): void {
    this.statements.run(
      `INSERT INTO scheduled_tasks (id, project_id, enabled, updated_at, payload_json) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id, enabled = excluded.enabled,
         updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
      [task.id, task.projectId, task.enabled ? 1 : 0, task.updatedAt, encodePayload(task)],
    );
  }

  deleteScheduledTask(id: string): void {
    this.statements.run("DELETE FROM scheduled_tasks WHERE id = ?", [id]);
  }

  putScheduleDelivery(delivery: ScheduleDelivery): void {
    this.statements.run(
      `INSERT INTO schedule_deliveries (id, task_id, at, payload_json) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET at = excluded.at, payload_json = excluded.payload_json`,
      [delivery.id, delivery.taskId, delivery.at, encodePayload(delivery)],
    );
  }

  putUsageRecord(record: UsageRecord): void {
    this.statements.run(
      `INSERT INTO usage_records (id, recorded_at, profile_id, provider_kind, model, thread_id,
         run_id, input_tokens, output_tokens, cached_input_tokens)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET recorded_at = excluded.recorded_at,
         profile_id = excluded.profile_id, provider_kind = excluded.provider_kind,
         model = excluded.model, thread_id = excluded.thread_id, run_id = excluded.run_id,
         input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens,
         cached_input_tokens = excluded.cached_input_tokens`,
      [
        record.id,
        record.recordedAt,
        record.profileId,
        record.providerKind,
        record.model,
        record.threadId,
        record.runId,
        record.inputTokens,
        record.outputTokens,
        record.cachedInputTokens,
      ],
    );
    this.noteUsageDataWritten();
  }

  pruneUsageRecords(olderThanIso: string): number {
    const result = this.statements.run("DELETE FROM usage_records WHERE recorded_at < ?", [
      olderThanIso,
    ]);
    this.noteUsageDataWritten();
    return Number(result.changes);
  }

  setValue(key: string, value: unknown): void {
    this.statements.run(
      `INSERT INTO kv (key, value_json) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json`,
      [key, encodePayload(value)],
    );
  }

  appendEvent(stream: StreamKey, event: { type: string }): StoredEvent {
    return this.feed.append(stream, event);
  }
}
