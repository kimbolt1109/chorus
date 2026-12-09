import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import {
  AutomationEventSchema,
  AutomationSnapshotSchema,
  applyAutomationEvent,
  type AutomationSnapshot,
  type HumanQuestion,
  type RpcMethod,
  type RpcParams,
  type RpcResult,
  type ServerFrame,
  type ScheduleDelivery,
  type ScheduledTask,
  type WorkflowRun,
} from "@chorus/core";
import WebSocket from "ws";

import type { Store, StoreWriter } from "@/domain/persistence/store.js";
import type { AdapterFactory } from "@/domain/providers/providerPorts.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import { createChorusApp, type ChorusApp } from "@/index.js";

import { createRepo, createTempDir, hermeticEnv, type TempRepo } from "@tests/support/gitRepo.js";

const SILENT = (): void => undefined;

/** The one WebSocket client the tests use: it mirrors the automation stream as the web store does. */
class AutomationClient {
  private readonly socket: WebSocket;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly opened: Promise<void>;
  private nextId = 0;
  private snapshot: AutomationSnapshot | null = null;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.socket.once("open", () => resolve());
      this.socket.once("error", (error) => reject(error));
    });
    this.socket.on("message", (raw) => this.handle(raw.toString()));
  }

  async ready(): Promise<void> {
    await this.opened;
    this.socket.send(
      JSON.stringify({
        t: "sub",
        id: this.nextId++,
        topic: { kind: "automation" },
        afterSeq: null,
      }),
    );
  }

  call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as RpcResult<M>),
        reject,
      });
      this.socket.send(JSON.stringify({ t: "req", id, method, params }));
    });
  }

  state(): AutomationSnapshot | null {
    return this.snapshot;
  }

  run(runId: string): WorkflowRun | null {
    return this.snapshot?.runs.find((run) => run.id === runId) ?? null;
  }

  question(questionId: string): HumanQuestion | null {
    return this.snapshot?.questions.find((question) => question.id === questionId) ?? null;
  }

  task(taskId: string): ScheduledTask | null {
    return this.snapshot?.schedules.find((task) => task.id === taskId) ?? null;
  }

  waitFor<T>(check: () => T | null, describe: () => string, timeoutMs = 20_000): Promise<T> {
    const existing = check();
    if (existing !== null) return Promise.resolve(existing);
    return poll(check, describe, timeoutMs);
  }

  close(): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.close();
  }

  private handle(raw: string): void {
    const frame: ServerFrame = JSON.parse(raw) as ServerFrame;
    switch (frame.t) {
      case "res":
        this.pending.get(frame.id)?.resolve(frame.result);
        this.pending.delete(frame.id);
        return;
      case "err":
        this.pending
          .get(frame.id)
          ?.reject(new Error(`${frame.error.code}: ${frame.error.message}`));
        this.pending.delete(frame.id);
        return;
      case "snap": {
        const parsed = AutomationSnapshotSchema.safeParse(frame.data);
        if (parsed.success) this.snapshot = parsed.data;
        return;
      }
      case "ev": {
        if (this.snapshot === null) return;
        const parsed = AutomationEventSchema.safeParse(frame.event);
        if (!parsed.success) return;
        this.snapshot = applyAutomationEvent(this.snapshot, parsed.data);
        return;
      }
      default:
        return;
    }
  }
}

const POLL_INTERVAL_MS = 25;

/** Polls the mirrored state until it satisfies `check`, so a slow RPC cannot race the stream. */
async function poll<T>(
  check: () => T | null | Promise<T | null>,
  describe: () => string,
  timeoutMs: number,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${describe()}`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

export interface AutomationHarness {
  repo: TempRepo;
  dataDir: string;
  projectId: string;
  call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>>;
  state(): AutomationSnapshot | null;
  run(runId: string): WorkflowRun | null;
  question(questionId: string): HumanQuestion | null;
  task(taskId: string): ScheduledTask | null;
  waitForRun(
    runId: string,
    predicate: (run: WorkflowRun) => boolean,
    timeoutMs?: number,
  ): Promise<WorkflowRun>;
  /** Waits for any mirrored state, e.g. the question a run created a moment later. */
  waitFor<T>(
    check: () => T | null | Promise<T | null>,
    describe: string,
    timeoutMs?: number,
  ): Promise<T>;
  deliveries(taskId?: string): Promise<ScheduleDelivery[]>;
  post(
    path: string,
    body: string,
    headers?: Record<string, string>,
  ): Promise<{ status: number; body: string }>;
  /** Closes the app and boots a new one on the same data directory and database. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

export interface AutomationHarnessOptions {
  /** Starts the timer loops and startup recovery; the default mirrors the real server. */
  startBackgroundWork?: boolean;
  /** Boot on an existing repository and data directory (used by the restart tests). */
  repo?: TempRepo;
  dataDir?: string;
  /** Writes rows before the app boots, exactly as a crashed process would leave them. */
  seed?: (tx: StoreWriter) => void;
  /** Uses this project instead of creating one through `projects.add`. */
  projectId?: string;
}

/** Boots the real composition root on a temp Git repository with a scripted Replay provider. */
export async function startAutomationHarness(
  options: AutomationHarnessOptions = {},
): Promise<AutomationHarness> {
  const repo = options.repo ?? createRepo();
  const dataDir = options.dataDir ?? createTempDir("chorus automation data ");
  const startBackgroundWork = options.startBackgroundWork ?? true;
  if (options.seed !== undefined) {
    const store: Store = openSqliteStore({
      path: join(dataDir, "chorus.sqlite"),
      clock: () => new Date().toISOString(),
    });
    try {
      store.transaction((tx) => options.seed?.(tx));
    } finally {
      store.close();
    }
  }

  const boot = async (): Promise<{ app: ChorusApp; client: AutomationClient; port: number }> => {
    const sessionToken = randomBytes(24).toString("base64url");
    const adapterDeps: AdapterDeps = {
      env: {},
      dataDir,
      clock: () => new Date().toISOString(),
      newId: () => randomUUID(),
      spawn: () => {
        throw new Error("the automation integration test never spawns a CLI");
      },
      logger: { debug: SILENT, info: SILENT, warn: SILENT, error: SILENT },
    };
    const adapterFactory: AdapterFactory = (profile) =>
      createReplayAdapter({ ...profile, kind: "replay" }, adapterDeps, { stepDelayMs: 0 });
    const app = createChorusApp({
      config: {
        port: 0,
        host: "127.0.0.1",
        dataDir,
        logLevel: "error",
        sessionToken,
        webDir: null,
        publicUrl: "http://127.0.0.1",
        env: hermeticEnv(),
      },
      adapterFactory,
      homeDir: join(dataDir, "home"),
      startBackgroundWork,
    });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const { port } = app.server.address() as AddressInfo;
    const client = new AutomationClient(
      `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(sessionToken)}`,
    );
    await client.ready();
    return { app, client, port };
  };

  let current = await boot();
  let projectId = "";

  const require = (): typeof current => current;

  const harness: AutomationHarness = {
    repo,
    dataDir,
    get projectId() {
      return projectId;
    },
    call: (method, params) => require().client.call(method, params),
    state: () => require().client.state(),
    run: (runId) => require().client.run(runId),
    question: (questionId) => require().client.question(questionId),
    task: (taskId) => require().client.task(taskId),
    waitForRun(runId, predicate, timeoutMs) {
      const { client } = require();
      return client.waitFor(
        () => {
          const run = client.run(runId);
          return run !== null && predicate(run) ? run : null;
        },
        () => {
          const run = client.run(runId);
          return `run ${runId} (status=${run?.status ?? "missing"}, step=${run?.stepIndex ?? 0}, failure=${run?.failure?.message ?? "none"})`;
        },
        timeoutMs,
      );
    },
    async deliveries(taskId) {
      return require().client.call("schedules.deliveries", taskId === undefined ? {} : { taskId });
    },
    waitFor: (check, describe, timeoutMs) => poll(check, () => describe, timeoutMs ?? 20_000),
    async post(path, body, headers = {}) {
      const { port } = require();
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: "POST",
        headers,
        body,
      });
      return { status: response.status, body: await response.text() };
    },
    async restart() {
      const closing = require();
      closing.client.close();
      await closing.app.close();
      current = await boot();
    },
    async close() {
      current.client.close();
      await current.app.close();
    },
  };

  if (options.projectId !== undefined) {
    projectId = options.projectId;
    return harness;
  }
  const project = await harness.call("projects.add", {
    path: repo.dir,
    name: "Automation workspace",
  });
  projectId = project.id;
  await harness.call("projects.update", { projectId, patch: { defaultMode: "full" } });
  return harness;
}
