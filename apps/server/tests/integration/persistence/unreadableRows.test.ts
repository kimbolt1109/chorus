import { DatabaseSync } from "node:sqlite";

import type { Timer } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import { openSqliteCouncilStore } from "@/infrastructure/persistence/sqliteCouncilStore.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import { UnreadableRows } from "@/infrastructure/persistence/unreadableRows.js";

import { createStepClock, fileBackend, type StoreBackend } from "@tests/support/backends.js";
import { aCouncil } from "@tests/support/councils.js";
import {
  aHumanQuestion,
  anAssistantItem,
  aProject,
  aRequestWithId,
  aRun,
  aScheduledTask,
  aScheduleDelivery,
  aTeamMessage,
  aTeamRun,
  aTeamTask,
  aThread,
  aWorkflow,
  aWorkflowRun,
} from "@tests/support/entities.js";
import { recordingLogger, type LogEntry } from "@tests/support/loggers.js";

const TIMER = {
  message: "Go on",
  targets: ["console-1"],
  trigger: { type: "in", delayMs: 1000 },
  state: "scheduled",
  fireAt: "2026-12-06T13:00:00.000Z",
  createdAt: "2026-12-06T12:00:00.000Z",
  deliveredAt: null,
  deliveries: [],
  error: null,
} satisfies Omit<Timer, "id">;

/** Each list, the row of it that is made unreadable, and what the list must still return. */
const LISTS: {
  table: string;
  key: string;
  column?: string;
  bad: string;
  ids: (store: Store) => string[];
}[] = [
  { table: "projects", key: "id", bad: "bad", ids: (s) => s.listProjects().map((p) => p.id) },
  {
    table: "threads",
    key: "id",
    bad: "bad",
    ids: (s) => s.listThreads({ includeArchived: true }).map((t) => t.id),
  },
  {
    table: "runs",
    key: "id",
    bad: "bad",
    ids: (s) => s.listRuns("good", { limit: 10 }).map((r) => r.id),
  },
  {
    table: "items",
    key: "item_id",
    bad: "bad",
    ids: (s) => s.listItems(["good"]).map((entry) => entry.item.id),
  },
  {
    table: "requests",
    key: "request_id",
    bad: "bad",
    ids: (s) => s.listRequests("good", {}).map((state) => state.request.id),
  },
  {
    table: "team_runs",
    key: "id",
    bad: "bad",
    ids: (s) => s.listTeamRuns({ activeOnly: true }).map((run) => run.id),
  },
  {
    table: "team_tasks",
    key: "task_id",
    bad: "bad",
    ids: (s) => s.listTeamTasks("good").map((task) => task.id),
  },
  {
    table: "team_messages",
    key: "message_id",
    bad: "bad",
    ids: (s) => s.listTeamMessages("good", { limit: 10 }).map((message) => message.id),
  },
  { table: "workflows", key: "id", bad: "bad", ids: (s) => s.listWorkflows().map((w) => w.id) },
  {
    table: "workflow_runs",
    key: "id",
    bad: "bad",
    ids: (s) => s.listWorkflowRuns({ activeOnly: true }).map((run) => run.id),
  },
  {
    table: "human_questions",
    key: "id",
    bad: "bad",
    ids: (s) => s.listHumanQuestions({}).map((question) => question.id),
  },
  {
    table: "scheduled_tasks",
    key: "id",
    bad: "bad",
    ids: (s) => s.listScheduledTasks().map((task) => task.id),
  },
  {
    table: "schedule_deliveries",
    key: "id",
    bad: "bad",
    ids: (s) => s.listScheduleDeliveries({ limit: 10 }).map((delivery) => delivery.id),
  },
  {
    table: "timers",
    key: "id",
    column: "targets",
    bad: "bad",
    ids: (s) => s.listTimers().map((timer) => timer.id),
  },
  {
    table: "backends",
    key: "id",
    column: "options",
    bad: "bad",
    ids: (s) => s.listBackends().map((backend) => backend.id),
  },
];

function seed(store: Store): void {
  store.transaction((tx) => {
    for (const id of ["good", "bad"]) {
      tx.putProject(aProject({ id }));
      tx.putThread(aThread({ id }));
      tx.putTeamRun(aTeamRun({ id }));
      tx.putWorkflow(aWorkflow({ id }));
      tx.putScheduledTask(aScheduledTask({ id }));
    }
    for (const id of ["good", "bad"]) {
      tx.putRun(aRun({ id, threadId: "good", ordinal: id === "good" ? 1 : 2 }));
      tx.putItem("good", "good", anAssistantItem(id));
      tx.putRequest(aRequestWithId(id, { threadId: "good", runId: "good" }));
      tx.putTeamTask(aTeamTask({ id, runId: "good" }));
      tx.putTeamMessage(aTeamMessage({ id, runId: "good" }));
      tx.putWorkflowRun(aWorkflowRun({ id, workflowId: "good" }));
      tx.putHumanQuestion(aHumanQuestion({ id, workflowRunId: "good" }));
      tx.putScheduleDelivery(aScheduleDelivery({ id, taskId: "good" }));
    }
  });
  for (const id of ["good", "bad"]) {
    store.saveTimer({ id, ...TIMER });
    store.saveBackend({
      id,
      cli: "claude",
      name: id,
      baseUrl: "http://127.0.0.1:1",
      modelName: "m",
      maxContextLength: null,
      options: {},
      tokenCipher: null,
      createdAt: "2026-12-06T12:00:00.000Z",
      updatedAt: "2026-12-06T12:00:00.000Z",
    });
  }
}

describe("list reads over a row that cannot be read", () => {
  let backend: StoreBackend;
  let store: Store;
  let entries: LogEntry[];
  let unreadableRows: UnreadableRows;

  function raw<T>(work: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(backend.path);
    try {
      return work(db);
    } finally {
      db.close();
    }
  }

  function damage(table: string, key: string, id: string, column = "payload_json"): void {
    raw((db) => db.prepare(`UPDATE ${table} SET ${column} = '[42]' WHERE ${key} = ?`).run(id));
  }

  function rowOf(table: string, key: string, id: string): unknown {
    return raw((db) => db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`).get(id));
  }

  beforeEach(() => {
    backend = fileBackend();
    const recording = recordingLogger();
    entries = recording.entries;
    unreadableRows = new UnreadableRows(recording.logger);
    store = openSqliteStore({ path: backend.path, clock: createStepClock(), unreadableRows });
    seed(store);
  });
  afterEach(() => {
    store.close();
    backend.dispose();
  });

  it.each(LISTS)("leaves an unreadable $table row out and keeps it", (list) => {
    damage(list.table, list.key, list.bad, list.column);
    const before = rowOf(list.table, list.key, list.bad);

    expect(list.ids(store)).toEqual(["good"]);
    list.ids(store);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.level).toBe("warn");
    expect(entries[0]?.message).toContain(`${list.table} row`);
    expect(entries[0]?.fields?.["rowId"]).toContain("bad");
    expect(store.unreadableRowCount()).toBe(1);
    expect(rowOf(list.table, list.key, list.bad)).toEqual(before);
  });

  it("still throws when that one row is asked for", () => {
    damage("threads", "id", "bad");
    damage("runs", "id", "bad");
    expect(() => store.getThread("bad")).toThrow(/threads row "bad"/);
    expect(() => store.getRun("bad")).toThrow(/runs row "bad"/);
  });

  it("fills a page of runs past the unreadable ones, so a short page still means the end", () => {
    store.transaction((tx) => {
      for (let ordinal = 3; ordinal <= 6; ordinal += 1) {
        tx.putRun(aRun({ id: `run-${ordinal}`, threadId: "good", ordinal }));
      }
    });
    damage("runs", "id", "run-5");
    damage("runs", "id", "run-4");
    const page = store.listRuns("good", { limit: 3 });
    expect(page.map((run) => run.ordinal)).toEqual([6, 3, 2]);
  });

  it("gives a transaction the whole list or none, so no change rests on a partial one", () => {
    damage("threads", "id", "bad");
    expect(() =>
      store.transaction((tx) => {
        tx.putProject(aProject({ id: "new" }));
        tx.listThreads({ includeArchived: true });
      }),
    ).toThrow(/threads row "bad"/);
    expect(store.getProject("new")).toBeNull();
  });

  it("leaves an unreadable council out of the list and counts it with the other rows", () => {
    const councils = openSqliteCouncilStore({ path: backend.path, unreadableRows });
    try {
      for (const id of ["good", "bad"]) {
        const council = aCouncil({ id });
        councils.appendEvent(id, { type: "council.created", council }, council);
      }
      damage("councils", "id", "bad", "state_json");
      const before = rowOf("councils", "id", "bad");

      expect(councils.listCouncils().map((council) => council.id)).toEqual(["good"]);
      expect(() => councils.getCouncil("bad")).toThrow(/councils row "bad"/);
      expect(store.unreadableRowCount()).toBe(1);
      expect(rowOf("councils", "id", "bad")).toEqual(before);
    } finally {
      councils.close();
    }
  });
});
