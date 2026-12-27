import type { Run, RunStatus } from "@chorus/core";
import { vi } from "vitest";

import { ScheduleService } from "@/domain/automation/scheduleService.js";
import { WebhookPolicy } from "@/domain/automation/webhookPolicy.js";
import { WorkflowService } from "@/domain/automation/workflowService.js";
import type { StoreWriter } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { CheckRunResult } from "@/domain/teams/teamPorts.js";
import type { TeamTurnOutcome, ThreadServicePort } from "@/domain/threads/threadPorts.js";
import type { Logger } from "@/lib/logger.js";

import { aProject, aRun, aThread } from "./entities.js";
import { createStreamRig, type StreamRig } from "./streams.js";

export interface LoggedLine {
  level: "warn" | "error" | "info";
  message: string;
  fields: Record<string, unknown> | undefined;
}

export interface AutomationRig {
  streams: StreamRig;
  schedules: ScheduleService;
  workflows: WorkflowService;
  logged: LoggedLine[];
  /** Prompts sent by schedules, oldest first. */
  sent: { threadId: string; runId: string; text: string }[];
  /** Agent turns workflows started. */
  turns: string[];
  /** Threads that were told to stop. */
  interrupted: string[];
  /** Makes a store write throw as a locked database does, until it returns false again. */
  failWrite: (method: string, payload: { id?: string }) => boolean;
  /** How the next agent step of a workflow ends; null keeps it running until it is interrupted. */
  turnOutcome: Pick<TeamTurnOutcome, "status" | "failure"> | null;
  /** Commands workflows ran. */
  commands: string[];
  /** What the next command step of a workflow returns, or the error its runner throws. */
  commandResult: Partial<CheckRunResult> | Error;
  /** Moves a scheduled run on, as the thread service does. */
  setRun: (runId: string, status: RunStatus, patch?: Partial<Run>) => void;
  /** Lets the timers run for this many minutes, with every promise they start. */
  pass: (minutes: number) => Promise<void>;
  /** Stops both services and makes new ones on the same database, as a restart does. */
  restart: () => Promise<void>;
}

export interface AutomationRigOptions {
  /** What a sent prompt's run does at first; the default ends it at once. */
  sentRunStatus?: RunStatus;
  sessionLimit?: number;
}

/**
 * Both automation services on a real in-memory store, with threads that only leave rows behind.
 * It needs vitest's fake timers, which also drive the clock.
 */
export function createAutomationRig(options: AutomationRigOptions = {}): AutomationRig {
  const streams = createStreamRig();
  streams.store.transaction((tx) => tx.putProject(aProject()));
  const logged: LoggedLine[] = [];
  const log =
    (level: LoggedLine["level"]) =>
    (message: string, fields?: Record<string, unknown>): void => {
      logged.push({ level, message, fields });
    };
  const logger: Logger = {
    debug: () => undefined,
    info: log("info"),
    warn: log("warn"),
    error: log("error"),
  };
  let ids = 0;
  const newId = (): string => `id-${(ids += 1)}`;
  const clock = (): string => new Date().toISOString();

  const unitOfWork = {
    run: <T>(fn: (tx: StoreWriter) => T): T =>
      streams.unitOfWork.run((tx) => fn(failingWriter(tx, (...call) => rig.failWrite(...call)))),
  } as UnitOfWork;

  const endTurn = new Map<string, () => void>();
  const threads = {
    create: async ({ projectId, light }: { projectId: string | null; light?: boolean }) => {
      const thread = aThread({ id: `thread-${newId()}`, projectId, light });
      streams.store.transaction((tx) => tx.putThread(thread));
      return thread;
    },
    send: async ({ threadId, text }: { threadId: string; text: string }) => {
      const runId = `run-${newId()}`;
      rig.sent.push({ threadId, runId, text });
      const status = options.sentRunStatus ?? "completed";
      streams.store.transaction((tx) =>
        tx.putRun(
          aRun({
            id: runId,
            threadId,
            status,
            ordinal: rig.sent.length,
            startedAt: status === "queued" ? null : clock(),
          }),
        ),
      );
      return { runId };
    },
    interrupt: async ({ threadId }: { threadId: string }) => {
      rig.interrupted.push(threadId);
      endTurn.get(threadId)?.();
      return { ok: true as const };
    },
    runTeamTurn: async (threadId: string): Promise<TeamTurnOutcome> => {
      rig.turns.push(threadId);
      const ended = { runId: "turn", finalText: "ok", tokens: null };
      if (rig.turnOutcome !== null) return { ...ended, ...rig.turnOutcome };
      await new Promise<void>((resolve) => endTurn.set(threadId, resolve));
      return { ...ended, status: "interrupted", failure: null };
    },
  } as unknown as ThreadServicePort;

  const services = (): Pick<AutomationRig, "schedules" | "workflows"> => {
    const shared = {
      store: streams.store,
      unitOfWork,
      threads,
      policy: new WebhookPolicy(),
      clock,
      newId,
      logger,
    };
    return {
      schedules: new ScheduleService({ ...shared, sessionLimit: () => options.sessionLimit ?? 2 }),
      workflows: new WorkflowService({
        ...shared,
        platform: "linux",
        checkRunner: {
          run: async (_cwd, command) => {
            rig.commands.push(command);
            if (rig.commandResult instanceof Error) throw rig.commandResult;
            return { command, passed: true, exitCode: 0, tail: "done", ...rig.commandResult };
          },
        },
      }),
    };
  };

  const rig: AutomationRig = {
    streams,
    ...services(),
    logged,
    sent: [],
    turns: [],
    interrupted: [],
    failWrite: () => false,
    turnOutcome: { status: "completed", failure: null },
    commands: [],
    commandResult: {},
    setRun(runId, status, patch = {}) {
      const run = streams.store.getRun(runId);
      if (run === null) throw new Error(`no run ${runId}`);
      streams.store.transaction((tx) => tx.putRun({ ...run, status, ...patch }));
    },
    pass: async (minutes) => {
      await vi.advanceTimersByTimeAsync(minutes * 60_000);
    },
    async restart() {
      await rig.schedules.shutdown();
      await rig.workflows.shutdown();
      Object.assign(rig, services());
    },
  };
  return rig;
}

function failingWriter(tx: StoreWriter, fails: AutomationRig["failWrite"]): StoreWriter {
  return new Proxy(tx, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]): unknown => {
        const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : {};
        if (fails(String(property), payload)) throw new Error("database is locked");
        return Reflect.apply(value, target, args) as unknown;
      };
    },
  });
}
