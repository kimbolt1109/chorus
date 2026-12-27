import type { Logger } from "@/lib/logger.js";

import type { McpServerRecord, McpServerRecords, OwnedMcpServer } from "./mcpHubPorts.js";
import { speaksUnasked, type McpServerCopy } from "./mcpServerCopy.js";
import type { McpServerLink } from "./mcpServerLink.js";

/** A server that asks its client something does so right after it was greeted. */
const SETTLE_MS = 750;
/** A server that would not start is tried again with a later session. */
const RETRY_AFTER_MS = 10 * 60_000;

export interface McpServerLearnerDeps {
  records: McpServerRecords;
  createLink(server: OwnedMcpServer, folder: string): McpServerLink;
  logger: Logger;
  settleMs?: number;
  now?: () => number;
}

interface Lesson {
  server: OwnedMcpServer;
  folder: string;
  link: McpServerLink | null;
  dropped: boolean;
  done: Promise<void>;
}

/**
 * Gets to know a server by starting it once and reading its lists, one server at a time, and keeps
 * what is known up to date.
 */
export class McpServerLearner {
  private readonly lessons = new Map<string, Lesson>();
  private readonly retryAt = new Map<string, number>();
  private queue: Promise<void> = Promise.resolve();
  /** One write at a time, so that two news about a server do not undo each other. */
  private writing: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly deps: McpServerLearnerDeps) {}

  learn(server: OwnedMcpServer, folder: string): void {
    const now = (this.deps.now ?? Date.now)();
    if (this.closed || this.lessons.has(server.hash)) return;
    if ((this.retryAt.get(server.hash) ?? 0) > now) return;
    const lesson: Lesson = { server, folder, link: null, dropped: false, done: this.queue };
    this.lessons.set(server.hash, lesson);
    lesson.done = this.queue = this.queue
      .then(() => this.teach(lesson))
      .catch((error: unknown) => {
        if (lesson.dropped) return;
        this.retryAt.set(server.hash, (this.deps.now ?? Date.now)() + RETRY_AFTER_MS);
        this.deps.logger.info("an MCP server could not be read; Claude Code keeps starting it", {
          server: server.name,
          error,
        });
      })
      .finally(() => this.lessons.delete(server.hash));
  }

  /** Ends the lessons about these servers: they run in the folder of a session that closes. */
  async stop(servers: readonly OwnedMcpServer[]): Promise<void> {
    const mine = [...this.lessons.values()].filter((lesson) => servers.includes(lesson.server));
    await Promise.all(mine.map((lesson) => this.drop(lesson)));
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.lessons.values()].map((lesson) => this.drop(lesson)));
    await this.queue;
    await this.writing;
  }

  /** Keeps what a server said when it was started, unless nothing changed. */
  keep(server: OwnedMcpServer, copy: McpServerCopy, before: McpServerCopy | null): void {
    if (JSON.stringify(copy) === JSON.stringify(before)) return;
    this.update(server, (known) => ({
      ...recordOf(server),
      copy,
      asks:
        known?.asks ??
        (speaksUnasked(copy.init) ? "It sends messages to Claude Code by itself." : null),
    }));
  }

  /** The server needs an answer that only the CLI has, so later sessions let the CLI start it. */
  keepAsked(server: OwnedMcpServer, asks: string): void {
    this.update(server, (known) => ({
      ...recordOf(server),
      copy: known?.copy ?? null,
      asks: known?.asks ?? asks,
    }));
  }

  private async teach(lesson: Lesson): Promise<void> {
    const { server, folder } = lesson;
    if (lesson.dropped) return;
    const known = await this.deps.records.read(server.id);
    const isKnown = known?.hash === server.hash;
    if (lesson.dropped || (isKnown && known.unsupported === null)) return;
    if (server.unsupported !== null) {
      const { unsupported } = server;
      this.update(server, () => ({ ...recordOf(server), copy: null, asks: null, unsupported }));
      return;
    }
    const link = this.deps.createLink(server, folder);
    lesson.link = link;
    try {
      await link.readCopy();
      await new Promise((resolve) => setTimeout(resolve, this.deps.settleMs ?? SETTLE_MS));
    } finally {
      await link.stop();
    }
  }

  private async drop(lesson: Lesson): Promise<void> {
    lesson.dropped = true;
    if (lesson.link !== null) await lesson.link.stop();
  }

  private update(
    server: OwnedMcpServer,
    change: (known: McpServerRecord | null) => McpServerRecord,
  ): void {
    this.writing = this.writing
      .then(async () => {
        const known = await this.deps.records.read(server.id);
        await this.deps.records.save(change(known?.hash === server.hash ? known : null));
      })
      .catch((error: unknown) => {
        this.deps.logger.warn("what an MCP server offers could not be saved", {
          server: server.name,
          error,
        });
      });
  }
}

function recordOf(server: OwnedMcpServer): Omit<McpServerRecord, "copy" | "asks"> {
  const { id, name, scope, project, canShare, hash } = server;
  return { id, name, scope, project, canShare, hash, unsupported: null };
}
