import {
  filesOfTask,
  nameFiles,
  startOfText,
  type TeamRun,
  type TeamTask,
  type Thread,
} from "@chorus/core";

import type { StoreReader } from "@/domain/persistence/store.js";

type RosterStore = Pick<StoreReader, "getTeamRun" | "getThread" | "listTeamTasks" | "listThreads">;

const STATUS_CHARS = 6_000;
const FILES_PER_TASK = 3;

export type Recipient = { threadId: string } | { error: string };

/** The agents of one run, by the names other agents can know them by. */
export class TeamRoster {
  constructor(
    private readonly store: RosterStore,
    private readonly runId: string,
  ) {}

  /** The agent meant by a thread id, a task id, a label or "conductor". */
  find(name: string): Recipient {
    const wanted = name.trim();
    if (this.isOfRun(this.store.getThread(wanted))) return { threadId: wanted };
    const key = wanted.toLowerCase();
    const task = this.tasks().find(({ id, planned }) => [id, planned.id].some(sameAs(key)));
    if (task !== undefined) {
      const thread = this.agentOf(task);
      return thread === null
        ? { error: `Task "${task.planned.id}" has no agent now. ${this.names()}` }
        : { threadId: thread.id };
    }
    const lead = this.run()?.conductorThreadId ?? null;
    if (key === "conductor" && lead !== null) return { threadId: lead };
    const labelled = this.threads().filter(({ title }) => sameAs(key)(title));
    // A task that was tried again has had several agents of one name.
    const newest = labelled.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (newest !== undefined) return { threadId: newest.id };
    return { error: `Nobody in this run is called "${startOfText(wanted, 100)}". ${this.names()}` };
  }

  /** One line per task: id, title, status, the agent on it and the files it changed. */
  status(threadId: string): string {
    const self = this.store.getThread(threadId);
    const taskId = self?.team?.taskId ?? null;
    const tasks = this.tasks();
    const own = tasks.find(({ id }) => id === taskId)?.planned.id;
    const head = `The run is ${this.run()?.status ?? "gone"}. You are "${self?.title ?? threadId}"${own === undefined ? "" : `, on task ${own}`}.`;
    const lines = tasks.map((task) => {
      const agent = this.agentOf(task);
      const name = agent === null ? "" : `, "${agent.title}"`;
      return `- ${task.planned.id} (${task.planned.title}): ${task.status}${name}`;
    });
    const withFiles = lines.map((line, at) => {
      const files = nameFiles(filesOfTask(tasks[at]!), FILES_PER_TASK);
      return files === "" ? line : `${line}. Files: ${files}`;
    });
    const full = [head, ...withFiles].join("\n");
    return full.length <= STATUS_CHARS
      ? full
      : startOfText([head, ...lines].join("\n"), STATUS_CHARS);
  }

  /** The task a thread of the run works on. */
  taskOf(threadId: string): string | null {
    return this.store.getThread(threadId)?.team?.taskId ?? null;
  }

  private names(): string {
    const tasks = this.tasks().flatMap((task) => {
      const agent = this.agentOf(task);
      return agent === null ? [] : [`${task.planned.id} ("${agent.title}")`];
    });
    return `You can name: ${["all", "user", "conductor", ...tasks].join(", ")}.`;
  }

  /** Attempts that compete for one task are nobody's to talk to until one of them is chosen. */
  private agentOf(task: TeamTask): Thread | null {
    if (task.status === "pending" || task.status === "ready") return null;
    const { activeThreadId, workerThreadIds } = task;
    const id = activeThreadId ?? (workerThreadIds.length === 1 ? workerThreadIds[0]! : null);
    return id === null ? null : this.store.getThread(id);
  }

  private run(): TeamRun | null {
    return this.store.getTeamRun(this.runId);
  }

  private tasks(): TeamTask[] {
    return this.store.listTeamTasks(this.runId);
  }

  private threads(): Thread[] {
    const projectId = this.run()?.projectId;
    if (projectId === undefined) return [];
    return this.store
      .listThreads({ projectId, includeArchived: true })
      .filter((thread) => this.isOfRun(thread) && thread.parent === null);
  }

  private isOfRun(thread: Thread | null): boolean {
    return thread?.team?.runId === this.runId;
  }
}

function sameAs(key: string): (name: string) => boolean {
  return (name) => name.trim().toLowerCase() === key;
}
