import {
  HumanQuestionSchema,
  ProjectSchema,
  RequestStateSchema,
  RunSchema,
  ScheduleDeliverySchema,
  ScheduledTaskSchema,
  TeamMessageSchema,
  TeamRunSchema,
  TeamTaskSchema,
  ThreadSchema,
  TurnItemSchema,
  WorkflowDefinitionSchema,
  WorkflowRunSchema,
  type HumanQuestion,
  type Project,
  type RequestState,
  type Run,
  type ScheduleDelivery,
  type ScheduledTask,
  type TeamMessage,
  type TeamRun,
  type TeamRunStatus,
  type TeamTask,
  type Thread,
  type ThreadItem,
  type TurnItem,
  type WorkflowDefinition,
  type WorkflowRun,
} from "@chorus/core";
import type { z } from "zod";

import type { StoredEvent, StreamKey } from "@/domain/persistence/store.js";
import type {
  EventLimits,
  HumanQuestionFilter,
  RequestFilter,
  ScheduleDeliveryFilter,
  TeamRunFilter,
  ThreadFilter,
  WorkflowRunFilter,
} from "@/domain/persistence/storeQueries.js";

import { decodePayload, readString, type Row } from "./rowCodec.js";
import type { SqliteEventFeed } from "./sqliteEventFeed.js";
import type { StatementCache } from "./statementCache.js";

const FINISHED_TEAM_STATUSES: readonly TeamRunStatus[] = ["completed", "failed", "cancelled"];
const FINISHED_TEAM_STATUS_LIST = FINISHED_TEAM_STATUSES.map((status) => `'${status}'`).join(", ");
/** Run statuses that are still working; a run stops being active once it is terminal. */
const FINISHED_RUN_STATUS_LIST = "'completed', 'failed', 'cancelled'";

type Param = string | number;

export class SqliteReader {
  constructor(
    protected readonly statements: StatementCache,
    protected readonly feed: SqliteEventFeed,
  ) {}

  getProject(id: string): Project | null {
    return this.findOne(
      ProjectSchema,
      "projects",
      id,
      "SELECT id, payload_json FROM projects WHERE id = ?",
      [id],
    );
  }

  listProjects(): Project[] {
    return this.findMany(
      ProjectSchema,
      "projects",
      "SELECT id, payload_json FROM projects ORDER BY created_at, id",
      [],
    );
  }

  getThread(id: string): Thread | null {
    return this.findOne(
      ThreadSchema,
      "threads",
      id,
      "SELECT id, payload_json FROM threads WHERE id = ?",
      [id],
    );
  }

  listThreads(filter: ThreadFilter): Thread[] {
    const where: string[] = [];
    const params: Param[] = [];
    if (filter.projectId !== undefined) {
      where.push("project_id = ?");
      params.push(filter.projectId);
    }
    if (filter.archivedOnly === true) where.push("archived = 1");
    else if (!filter.includeArchived) where.push("archived = 0");
    const clause = where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`;
    return this.findMany(
      ThreadSchema,
      "threads",
      `SELECT id, payload_json FROM threads${clause} ORDER BY updated_at DESC, id`,
      params,
    );
  }

  getRun(id: string): Run | null {
    return this.findOne(RunSchema, "runs", id, "SELECT id, payload_json FROM runs WHERE id = ?", [
      id,
    ]);
  }

  listRuns(threadId: string, page: { beforeOrdinal?: number; limit: number }): Run[] {
    const params: Param[] = [threadId];
    let bound = "";
    if (page.beforeOrdinal !== undefined) {
      bound = " AND ordinal < ?";
      params.push(page.beforeOrdinal);
    }
    params.push(page.limit);
    return this.findMany(
      RunSchema,
      "runs",
      `SELECT id, payload_json FROM runs WHERE thread_id = ?${bound} ORDER BY ordinal DESC LIMIT ?`,
      params,
    );
  }

  listItems(runIds: string[]): ThreadItem[] {
    if (runIds.length === 0) return [];
    const rows = this.statements.many(
      `SELECT items.run_id || '/' || items.item_id AS id, items.run_id AS run_id, items.payload_json AS payload_json
       FROM items JOIN runs ON runs.id = items.run_id
       WHERE items.run_id IN (SELECT value FROM json_each(?))
       ORDER BY runs.ordinal, items.run_id, items.pos`,
      [JSON.stringify(runIds)],
    );
    return rows.map((row) => ({
      runId: readString(row, "run_id"),
      item: this.decode(TurnItemSchema, "items", row),
    }));
  }

  getRequest(threadId: string, requestId: string): RequestState | null {
    return this.findOne(
      RequestStateSchema,
      "requests",
      `${threadId}/${requestId}`,
      "SELECT thread_id || '/' || request_id AS id, payload_json FROM requests WHERE thread_id = ? AND request_id = ?",
      [threadId, requestId],
    );
  }

  listRequests(threadId: string, filter: RequestFilter): RequestState[] {
    const params: Param[] = [threadId];
    let clause = "";
    if (filter.status !== undefined) {
      clause += " AND status = ?";
      params.push(filter.status);
    }
    if (filter.runIds !== undefined) {
      clause += " AND run_id IN (SELECT value FROM json_each(?))";
      params.push(JSON.stringify(filter.runIds));
    }
    return this.findMany(
      RequestStateSchema,
      "requests",
      `SELECT thread_id || '/' || request_id AS id, payload_json FROM requests WHERE thread_id = ?${clause} ORDER BY rowid`,
      params,
    );
  }

  listItemsOfType<T extends TurnItem["type"]>(
    runId: string,
    type: T,
  ): Array<Extract<TurnItem, { type: T }>> {
    // Inside a text the quotes are escaped, so only a real key and its value match.
    return this.findMany(
      TurnItemSchema,
      "items",
      `SELECT run_id || '/' || item_id AS id, payload_json FROM items
       WHERE run_id = ? AND instr(payload_json, ?) > 0 ORDER BY pos`,
      [runId, `"type":${JSON.stringify(type)}`],
    ).filter((item): item is Extract<TurnItem, { type: T }> => item.type === type);
  }

  getTeamRun(id: string): TeamRun | null {
    return this.findOne(
      TeamRunSchema,
      "team_runs",
      id,
      "SELECT id, payload_json FROM team_runs WHERE id = ?",
      [id],
    );
  }

  listTeamRuns(filter: TeamRunFilter): TeamRun[] {
    const where: string[] = [];
    const params: Param[] = [];
    if (filter.projectId !== undefined) {
      where.push("project_id = ?");
      params.push(filter.projectId);
    }
    if (filter.activeOnly === true) {
      where.push(`status NOT IN (${FINISHED_TEAM_STATUS_LIST})`);
    }
    const clause = where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`;
    let limit = "";
    if (filter.limit !== undefined) {
      limit = " LIMIT ?";
      params.push(filter.limit);
    }
    return this.findMany(
      TeamRunSchema,
      "team_runs",
      `SELECT id, payload_json FROM team_runs${clause} ORDER BY created_at DESC, id DESC${limit}`,
      params,
    );
  }

  listTeamTasks(runId: string): TeamTask[] {
    return this.findMany(
      TeamTaskSchema,
      "team_tasks",
      "SELECT run_id || '/' || task_id AS id, payload_json FROM team_tasks WHERE run_id = ? ORDER BY rowid",
      [runId],
    );
  }

  listTeamMessages(runId: string, page: { limit: number }): TeamMessage[] {
    const newestFirst = this.findMany(
      TeamMessageSchema,
      "team_messages",
      "SELECT run_id || '/' || message_id AS id, payload_json FROM team_messages WHERE run_id = ? ORDER BY at DESC, rowid DESC LIMIT ?",
      [runId, page.limit],
    );
    return newestFirst.reverse();
  }

  getValue<T>(key: string, schema: z.ZodType<T>): T | null {
    const row = this.statements.one(
      "SELECT key AS id, value_json AS payload_json FROM kv WHERE key = ?",
      [key],
    );
    return row === undefined ? null : this.decode(schema, "kv", row);
  }

  getWorkflow(id: string): WorkflowDefinition | null {
    return this.findOne(
      WorkflowDefinitionSchema,
      "workflows",
      id,
      "SELECT id, payload_json FROM workflows WHERE id = ?",
      [id],
    );
  }

  listWorkflows(): WorkflowDefinition[] {
    return this.findMany(
      WorkflowDefinitionSchema,
      "workflows",
      "SELECT id, payload_json FROM workflows ORDER BY updated_at DESC, id",
      [],
    );
  }

  getWorkflowRun(id: string): WorkflowRun | null {
    return this.findOne(
      WorkflowRunSchema,
      "workflow_runs",
      id,
      "SELECT id, payload_json FROM workflow_runs WHERE id = ?",
      [id],
    );
  }

  listWorkflowRuns(filter: WorkflowRunFilter): WorkflowRun[] {
    const where: string[] = [];
    const params: Param[] = [];
    if (filter.workflowId !== undefined) {
      where.push("workflow_id = ?");
      params.push(filter.workflowId);
    }
    if (filter.activeOnly === true) {
      where.push(`status NOT IN (${FINISHED_RUN_STATUS_LIST})`);
    }
    const clause = where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`;
    let limit = "";
    if (filter.limit !== undefined) {
      limit = " LIMIT ?";
      params.push(filter.limit);
    }
    return this.findMany(
      WorkflowRunSchema,
      "workflow_runs",
      `SELECT id, payload_json FROM workflow_runs${clause} ORDER BY created_at DESC, id DESC${limit}`,
      params,
    );
  }

  getHumanQuestion(id: string): HumanQuestion | null {
    return this.findOne(
      HumanQuestionSchema,
      "human_questions",
      id,
      "SELECT id, payload_json FROM human_questions WHERE id = ?",
      [id],
    );
  }

  listHumanQuestions(filter: HumanQuestionFilter): HumanQuestion[] {
    const where: string[] = [];
    const params: Param[] = [];
    if (filter.status !== undefined) {
      where.push("status = ?");
      params.push(filter.status);
    }
    if (filter.workflowRunId !== undefined) {
      where.push("workflow_run_id = ?");
      params.push(filter.workflowRunId);
    }
    const clause = where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`;
    return this.findMany(
      HumanQuestionSchema,
      "human_questions",
      // Open questions first so "Needs you" leads the list, then the newest resolved ones.
      `SELECT id, payload_json FROM human_questions${clause}
       ORDER BY (status = 'open') DESC, created_at DESC, id`,
      params,
    );
  }

  getScheduledTask(id: string): ScheduledTask | null {
    return this.findOne(
      ScheduledTaskSchema,
      "scheduled_tasks",
      id,
      "SELECT id, payload_json FROM scheduled_tasks WHERE id = ?",
      [id],
    );
  }

  listScheduledTasks(): ScheduledTask[] {
    return this.findMany(
      ScheduledTaskSchema,
      "scheduled_tasks",
      "SELECT id, payload_json FROM scheduled_tasks ORDER BY updated_at DESC, id",
      [],
    );
  }

  listScheduleDeliveries(filter: ScheduleDeliveryFilter): ScheduleDelivery[] {
    const where: string[] = [];
    const params: Param[] = [];
    if (filter.taskId !== undefined) {
      where.push("task_id = ?");
      params.push(filter.taskId);
    }
    const clause = where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`;
    params.push(filter.limit);
    return this.findMany(
      ScheduleDeliverySchema,
      "schedule_deliveries",
      `SELECT id, payload_json FROM schedule_deliveries${clause} ORDER BY at DESC, id DESC LIMIT ?`,
      params,
    );
  }

  headSeq(stream: StreamKey): number {
    return this.feed.headSeq(stream);
  }

  prunedThrough(stream: StreamKey): number {
    return this.feed.prunedThrough(stream);
  }

  readEvents(
    stream: StreamKey,
    afterSeq: number,
    limits: EventLimits,
  ): { events: StoredEvent[]; complete: boolean } {
    return this.feed.readEvents(stream, afterSeq, limits);
  }

  private findOne<T>(
    schema: z.ZodType<T>,
    table: string,
    id: string,
    sql: string,
    params: Param[],
  ): T | null {
    const row = this.statements.one(sql, params);
    if (row === undefined) return null;
    return decodePayload(schema, { table, id }, readString(row, "payload_json"));
  }

  private findMany<T>(schema: z.ZodType<T>, table: string, sql: string, params: Param[]): T[] {
    return this.statements.many(sql, params).map((row) => this.decode(schema, table, row));
  }

  private decode<T>(schema: z.ZodType<T>, table: string, row: Row): T {
    return decodePayload(
      schema,
      { table, id: readString(row, "id") },
      readString(row, "payload_json"),
    );
  }
}
