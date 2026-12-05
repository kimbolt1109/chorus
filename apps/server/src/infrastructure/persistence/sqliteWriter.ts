import type {
  Project,
  RequestState,
  Run,
  TeamMessage,
  TeamRun,
  TeamTask,
  Thread,
  TurnItem,
} from "@chorus/core";

import type { StoredEvent, StoreWriter, StreamKey } from "@/domain/persistence/store.js";

import { encodePayload } from "./rowCodec.js";
import { SqliteReader } from "./sqliteReader.js";

/**
 * Every put is an upsert that updates in place. Do not use INSERT OR REPLACE here: replacing a
 * parent row fires its ON DELETE CASCADE and would wipe the children.
 */
export class SqliteWriter extends SqliteReader implements StoreWriter {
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
    this.statements.run(
      `INSERT INTO threads (id, project_id, archived, updated_at, payload_json) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id, archived = excluded.archived,
         updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
      [
        thread.id,
        thread.projectId,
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
