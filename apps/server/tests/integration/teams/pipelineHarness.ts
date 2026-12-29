import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import {
  TeamEventSchema,
  TeamSnapshotSchema,
  type RpcMethod,
  type RpcParams,
  type RpcResult,
  type ServerFrame,
  type TeamMessage,
  type TeamOptions,
  type TeamPlan,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";
import WebSocket from "ws";

import type { AdapterFactory } from "@/domain/providers/providerPorts.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { createChorusApp, type ChorusApp } from "@/index.js";

import { createRepo, createTempDir, hermeticEnv, type TempRepo } from "@tests/support/gitRepo.js";

import { WAIT_TIMEOUT_MS } from "./teamHarness.js";

const SILENT = (): void => undefined;

interface Mirror {
  run: TeamRun | null;
  tasks: Map<string, TeamTask>;
  messages: TeamMessage[];
}

/** One WebSocket client speaking the same JSON frames as the app, with a local team mirror. */
class PipelineClient {
  private readonly socket: WebSocket;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly subscriptions = new Map<number, string>();
  private readonly mirrors = new Map<string, Mirror>();
  private readonly waiters = new Set<() => void>();
  private nextId = 0;
  private readonly opened: Promise<void>;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.socket.once("open", () => resolve());
      this.socket.once("error", (error) => reject(error));
    });
    this.socket.on("message", (raw) => this.handle(raw.toString()));
  }

  ready(): Promise<void> {
    return this.opened;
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

  subscribeTeam(runId: string): void {
    const id = this.nextId++;
    this.subscriptions.set(id, runId);
    this.socket.send(
      JSON.stringify({ t: "sub", id, topic: { kind: "team", runId }, afterSeq: null }),
    );
  }

  run(runId: string): TeamRun | null {
    return this.mirrors.get(runId)?.run ?? null;
  }

  task(runId: string, taskId: string): TeamTask | null {
    return this.mirrors.get(runId)?.tasks.get(taskId) ?? null;
  }

  messages(runId: string): TeamMessage[] {
    return this.mirrors.get(runId)?.messages ?? [];
  }

  waitForRun(
    runId: string,
    predicate: (run: TeamRun) => boolean,
    timeoutMs = WAIT_TIMEOUT_MS,
  ): Promise<TeamRun> {
    return this.waitFor(
      runId,
      () => {
        const run = this.run(runId);
        return run !== null && predicate(run) ? run : null;
      },
      () => {
        const run = this.run(runId);
        return `run ${runId} (status=${run?.status ?? "missing"}, failure=${run?.failure?.message ?? "none"})`;
      },
      timeoutMs,
    );
  }

  waitForTask(
    runId: string,
    taskId: string,
    predicate: (task: TeamTask) => boolean,
    timeoutMs = WAIT_TIMEOUT_MS,
  ): Promise<TeamTask> {
    return this.waitFor(
      runId,
      () => {
        const task = this.task(runId, taskId);
        return task !== null && predicate(task) ? task : null;
      },
      () => {
        const task = this.task(runId, taskId);
        return `task ${taskId} (status=${task?.status ?? "missing"}, stages=${task?.pipeline?.completedStages.length ?? 0}, escalation=${task?.escalation ?? "none"})`;
      },
      timeoutMs,
    );
  }

  close(): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.close();
  }

  private waitFor<T>(
    runId: string,
    check: () => T | null,
    describe: () => string,
    timeoutMs: number,
  ): Promise<T> {
    const existing = check();
    if (existing !== null) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.waiters.delete(attempt);
        reject(new Error(`Timed out waiting for ${describe()}`));
      }, timeoutMs);
      const attempt = (): void => {
        if (settled) return;
        const value = check();
        if (value === null) return;
        settled = true;
        clearTimeout(timer);
        this.waiters.delete(attempt);
        resolve(value);
      };
      this.waiters.add(attempt);
      this.subscribeIfNeeded(runId);
    });
  }

  private subscribeIfNeeded(runId: string): void {
    for (const subscribed of this.subscriptions.values()) {
      if (subscribed === runId) return;
    }
    this.subscribeTeam(runId);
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
        const runId = this.subscriptions.get(frame.sub);
        if (runId === undefined) return;
        const parsed = TeamSnapshotSchema.safeParse(frame.data);
        if (!parsed.success) return;
        this.mirrors.set(runId, {
          run: parsed.data.run,
          tasks: new Map(parsed.data.tasks.map((task) => [task.id, task])),
          messages: [...parsed.data.messages],
        });
        this.notify();
        return;
      }
      case "ev": {
        const runId = this.subscriptions.get(frame.sub);
        if (runId === undefined) return;
        const parsed = TeamEventSchema.safeParse(frame.event);
        if (!parsed.success) return;
        const mirror = this.mirrors.get(runId) ?? { run: null, tasks: new Map(), messages: [] };
        this.mirrors.set(runId, mirror);
        if (parsed.data.type === "team.upserted") mirror.run = parsed.data.run;
        if (parsed.data.type === "task.upserted") {
          mirror.tasks.set(parsed.data.task.id, parsed.data.task);
        }
        if (parsed.data.type === "message.added") {
          mirror.messages = [...mirror.messages, parsed.data.message];
        }
        this.notify();
        return;
      }
      default:
        return;
    }
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) waiter();
  }
}

export interface PipelineHarness {
  repo: TempRepo;
  dataDir: string;
  projectId: string;
  createRun(goal: string, options: Partial<TeamOptions>): Promise<TeamRun>;
  approvePlan(runId: string, plan?: TeamPlan): Promise<void>;
  retryTask(runId: string, taskId: string, note?: string): Promise<void>;
  finish(runId: string, action: "merge" | "keep_branch"): Promise<RpcResult<"teams.finish">>;
  run(runId: string): TeamRun | null;
  task(runId: string, taskId: string): TeamTask | null;
  messages(runId: string): TeamMessage[];
  waitForRun(
    runId: string,
    predicate: (run: TeamRun) => boolean,
    timeoutMs?: number,
  ): Promise<TeamRun>;
  waitForTask(
    runId: string,
    taskId: string,
    predicate: (task: TeamTask) => boolean,
    timeoutMs?: number,
  ): Promise<TeamTask>;
  /** Closes the app and boots a new one on the same data directory and SQLite database. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

export interface PipelineHarnessOptions {
  /** Extra replay scenarios tried before the built-ins. */
  scenarios?: ReplayScenario[];
}

/**
 * Boots the real composition root (`createChorusApp`) on a temp Git repository, with a scripted
 * adapter behind every provider profile so the whole team engine runs without a CLI.
 */
export async function startPipelineHarness(
  options: PipelineHarnessOptions = {},
): Promise<PipelineHarness> {
  const repo = createRepo();
  const dataDir = createTempDir("chorus pipeline data ");

  const adapterDeps: AdapterDeps = {
    env: {},
    dataDir,
    clock: () => new Date().toISOString(),
    newId: () => randomUUID(),
    spawn: () => {
      throw new Error("the pipeline integration test never spawns a CLI");
    },
    logger: { debug: SILENT, info: SILENT, warn: SILENT, error: SILENT },
  };
  const adapterFactory: AdapterFactory = (profile) =>
    createReplayAdapter({ ...profile, kind: "replay" }, adapterDeps, {
      stepDelayMs: 0,
      ...(options.scenarios === undefined ? {} : { scenarios: options.scenarios }),
    });

  const boot = async (startBackgroundWork: boolean) => {
    const sessionToken = randomBytes(24).toString("base64url");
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
    const client = new PipelineClient(
      `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(sessionToken)}`,
    );
    await client.ready();
    return { app, client };
  };

  let current: { app: ChorusApp; client: PipelineClient } | null = null;
  let projectId = "";

  const require = (): { app: ChorusApp; client: PipelineClient } => {
    if (current === null) throw new Error("the pipeline harness is closed");
    return current;
  };

  const harness: PipelineHarness = {
    repo,
    dataDir,
    get projectId() {
      return projectId;
    },
    async createRun(goal, teamOptions) {
      const { client } = require();
      const run = await client.call("teams.create", {
        projectId,
        goal,
        options: teamOptions,
      });
      client.subscribeTeam(run.id);
      return run;
    },
    async approvePlan(runId, plan) {
      const { client } = require();
      await client.call("teams.approvePlan", plan === undefined ? { runId } : { runId, plan });
    },
    async retryTask(runId, taskId, note) {
      const { client } = require();
      await client.call(
        "teams.retryTask",
        note === undefined ? { runId, taskId } : { runId, taskId, note },
      );
    },
    async finish(runId, action) {
      const { client } = require();
      return client.call("teams.finish", { runId, action });
    },
    run: (runId) => require().client.run(runId),
    task: (runId, taskId) => require().client.task(runId, taskId),
    messages: (runId) => require().client.messages(runId),
    waitForRun: (runId, predicate, timeoutMs) =>
      require().client.waitForRun(runId, predicate, timeoutMs),
    waitForTask: (runId, taskId, predicate, timeoutMs) =>
      require().client.waitForTask(runId, taskId, predicate, timeoutMs),
    async restart() {
      const closing = require();
      closing.client.close();
      await closing.app.close();
      current = await boot(true);
    },
    async close() {
      if (current === null) return;
      const closing = current;
      current = null;
      closing.client.close();
      await closing.app.close();
    },
  };

  current = await boot(false);
  {
    const { client } = current;
    const project = await client.call("projects.add", {
      path: repo.dir,
      name: "Pipeline workspace",
    });
    projectId = project.id;
    await client.call("projects.update", { projectId, patch: { defaultMode: "full" } });
  }

  return harness;
}
