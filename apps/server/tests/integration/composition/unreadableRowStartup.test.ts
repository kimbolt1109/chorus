import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { AutomationSnapshotSchema, ShellSnapshotSchema, type ServerFrame } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import { openSqliteCouncilStore } from "@/infrastructure/persistence/sqliteCouncilStore.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import { createChorusApp, type ChorusApp } from "@/index.js";

import { aCouncil } from "@tests/support/councils.js";
import {
  aHumanQuestion,
  anAssistantItem,
  aProject,
  aRequestWithId,
  aRun,
  aScheduledTask,
  aTeamRun,
  aTeamTask,
  aThread,
  aWorkflow,
  aWorkflowRun,
} from "@tests/support/entities.js";
import { createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

vi.setConfig({ testTimeout: 30_000 });

const SILENT = (): void => undefined;

/** The rows a newer build could have left: `field` gets a value this build does not know. */
const DAMAGED: { table: string; where: string; field: string; column?: string }[] = [
  { table: "threads", where: "id = 'bad'", field: "mode" },
  { table: "threads", where: "id = 'bad-archived'", field: "mode" },
  { table: "runs", where: "id = 'bad-run'", field: "mode" },
  { table: "items", where: "item_id = 'bad-item'", field: "type" },
  { table: "requests", where: "request_id = 'bad-request'", field: "status" },
  { table: "team_runs", where: "id = 'bad'", field: "status" },
  { table: "team_tasks", where: "task_id = 'bad-task'", field: "status" },
  { table: "workflows", where: "id = 'bad'", field: "steps" },
  { table: "workflow_runs", where: "id = 'bad'", field: "status" },
  { table: "human_questions", where: "id = 'bad'", field: "status" },
  { table: "scheduled_tasks", where: "id = 'bad'", field: "mode" },
  { table: "councils", where: "id = 'bad'", field: "format", column: "state_json" },
];

function withDatabase<T>(path: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/** A database that a stopped server left behind, with the unreadable rows above among good ones. */
function seedDamagedDatabase(path: string, projectPath: string): void {
  const store = openSqliteStore({ path, clock: () => "2026-12-06T12:00:00.000Z" });
  store.transaction((tx) => {
    tx.putProject(aProject({ path: projectPath }));
    tx.putThread(aThread({ id: "good", status: "running", queuedCount: 1 }));
    tx.putThread(aThread({ id: "bad", status: "running" }));
    tx.putThread(aThread({ id: "bad-archived", archived: true }));
    tx.putRun(aRun({ id: "good-run", threadId: "good", ordinal: 1, status: "running" }));
    tx.putRun(aRun({ id: "bad-run", threadId: "good", ordinal: 2, status: "queued" }));
    tx.putItem("good", "good-run", { ...anAssistantItem("good-item"), status: "running" });
    tx.putItem("good", "good-run", { ...anAssistantItem("bad-item"), status: "running" });
    tx.putRequest(aRequestWithId("good-request", { threadId: "good", runId: "good-run" }));
    tx.putRequest(aRequestWithId("bad-request", { threadId: "good", runId: "good-run" }));
    tx.putTeamRun(aTeamRun({ id: "bad" }));
    tx.putTeamRun(aTeamRun({ id: "half", createdAt: "2026-12-06T11:00:00.000Z" }));
    tx.putTeamTask(aTeamTask({ id: "bad-task", runId: "half", status: "running" }));
    tx.putTeamTask(aTeamTask({ id: "merged-task", runId: "half", status: "merged" }));
    tx.putWorkflow(aWorkflow({ id: "good" }));
    tx.putWorkflow(aWorkflow({ id: "bad" }));
    for (const status of ["running", "queued", "awaiting_human"] as const) {
      tx.putWorkflowRun(aWorkflowRun({ id: `bad-${status}`, workflowId: "bad", status }));
    }
    tx.putWorkflowRun(aWorkflowRun({ id: "bad", workflowId: "good" }));
    tx.putWorkflowRun(aWorkflowRun({ id: "good", workflowId: "good", status: "queued" }));
    tx.putHumanQuestion(aHumanQuestion({ id: "bad", workflowRunId: "good" }));
    tx.putScheduledTask(aScheduledTask({ id: "good" }));
    tx.putScheduledTask(aScheduledTask({ id: "bad", nextRunAt: "2026-12-06T10:00:00.000Z" }));
  });
  store.close();
  const councils = openSqliteCouncilStore({ path });
  for (const id of ["good", "bad"]) {
    const council = aCouncil({ id, status: "decided" });
    councils.appendEvent(id, { type: "council.created", council }, council);
  }
  councils.close();
  withDatabase(path, (db) => {
    for (const { table, where, field, column = "payload_json" } of DAMAGED) {
      db.exec(
        `UPDATE ${table} SET ${column} = json_set(${column}, '$.${field}', 'from-2028') WHERE ${where}`,
      );
    }
  });
}

function damagedRows(path: string): unknown[] {
  return withDatabase(path, (db) =>
    DAMAGED.map(({ table, where }) => db.prepare(`SELECT * FROM ${table} WHERE ${where}`).get()),
  );
}

function damagedPerTable(): { table: string; rows: number }[] {
  return [...new Set(DAMAGED.map(({ table }) => table))].map((table) => ({
    table,
    rows: DAMAGED.filter((row) => row.table === table).length,
  }));
}

async function readSnapshot(url: string, kind: "shell" | "automation"): Promise<unknown> {
  const socket = new WebSocket(url);
  try {
    await once(socket, "open");
    socket.send(JSON.stringify({ t: "sub", id: 0, topic: { kind }, afterSeq: null }));
    for (;;) {
      const [raw] = (await once(socket, "message")) as [WebSocket.RawData];
      const frame = JSON.parse(String(raw)) as ServerFrame;
      if (frame.t === "snap") return frame.data;
    }
  } finally {
    socket.close();
  }
}

describe("starting on a database with rows this build cannot read", () => {
  let app: ChorusApp | null = null;
  let client: RpcSocket | null = null;

  afterEach(async () => {
    client?.close();
    await app?.close();
    app = null;
    client = null;
    vi.restoreAllMocks();
    removeTempDirs();
  });

  it("starts, recovers and lists the other rows, warns once per row and changes none of them", async () => {
    const dataDir = createTempDir("chorus unreadable rows ");
    const path = join(dataDir, "chorus.sqlite");
    seedDamagedDatabase(path, dataDir);
    const before = damagedRows(path);
    const lines: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });

    const sessionToken = randomBytes(24).toString("base64url");
    app = createChorusApp({
      config: {
        port: 0,
        host: "127.0.0.1",
        dataDir,
        logLevel: "warn",
        sessionToken,
        webDir: null,
        publicUrl: "http://127.0.0.1",
        env: hermeticEnv(),
      },
      homeDir: join(dataDir, "home"),
      adapterFactory: (profile) =>
        createReplayAdapter(
          { ...profile, kind: "replay" },
          {
            env: {},
            dataDir,
            clock: () => new Date().toISOString(),
            newId: () => randomUUID(),
            spawn: () => {
              throw new Error("this test never starts a CLI");
            },
            logger: { debug: SILENT, info: SILENT, warn: SILENT, error: SILENT },
          },
          { stepDelayMs: 0 },
        ),
    });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const { port } = app.server.address() as AddressInfo;
    const url = `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(sessionToken)}`;
    client = new RpcSocket(url);
    await client.ready();

    const shell = ShellSnapshotSchema.parse(await readSnapshot(url, "shell"));
    expect(shell.threads.map((thread) => [thread.id, thread.status, thread.queuedCount])).toEqual([
      ["good", "stopped", 0],
    ]);
    expect(shell.teamRuns.map((run) => [run.id, run.status])).toEqual([["half", "running"]]);
    await expect(client.call("threads.listArchived", {})).resolves.toEqual([]);
    expect((await client.call("councils.list", {})).councils.map(({ id }) => id)).toEqual(["good"]);
    expect((await client.call("workflows.list", {})).map(({ id }) => id)).toEqual(["good"]);
    const automation = AutomationSnapshotSchema.parse(await readSnapshot(url, "automation"));
    expect(automation.workflows.map(({ id }) => id)).toEqual(["good"]);
    expect(automation.runs.map(({ id }) => id)).not.toContain("bad");
    expect(automation.questions).toEqual([]);
    expect((await client.call("schedules.list", {})).map(({ id }) => id)).toEqual(["good"]);

    await client.call("teams.cancel", { runId: "half" });

    const diagnostics = await client.call("maintenance.diagnostics", {});
    const warned = lines.filter((line) => line.includes("Left out an unreadable row"));
    expect(diagnostics.unreadableRows).toBe(warned.length);
    for (const { table, rows } of damagedPerTable()) {
      expect(
        warned.filter((line) => line.includes(`"table":"${table}"`)),
        table,
      ).toHaveLength(rows);
    }
    expect(lines.filter((line) => line.includes("could not resume a team run"))).toHaveLength(1);
    expect(
      lines.filter((line) => line.includes("workflow run could not be recovered")),
    ).toHaveLength(2);

    client.close();
    await app.close();
    app = null;
    expect(damagedRows(path)).toEqual(before);
    const store = openSqliteStore({ path, clock: () => "2026-12-06T12:00:00.000Z" });
    try {
      expect(store.getRun("good-run")?.status).toBe("interrupted");
      expect(store.getRequest("good", "good-request")?.status).toBe("cancelled");
      expect(store.getTeamRun("half")?.status).toBe("cancelled");
      expect(store.listTeamTasks("half").map((task) => task.status)).toEqual(["merged"]);
    } finally {
      store.close();
    }
  });
});
