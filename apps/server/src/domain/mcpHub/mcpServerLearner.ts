import type { Logger } from "@/lib/logger.js";

import type {
  McpLaunchTarget,
  McpServerRecord,
  McpServerRecords,
  OwnedMcpServer,
} from "./mcpHubPorts.js";
import { isSameOffer, speaksUnasked, type McpServerCopy } from "./mcpServerCopy.js";
import type { McpServerLink } from "./mcpServerLink.js";

/** A server that asks its client something does so right after it was greeted. */
const SETTLE_MS = 750;
/** A server that would not start is tried again with a later session. */
const RETRY_AFTER_MS = 10 * 60_000;
/** A server may offer other tools without any change of its settings, for example after an update. */
const LOOK_AGAIN_AFTER_MS = 24 * 60 * 60_000;

export interface McpServerLearnerDeps {
  records: McpServerRecords;
  createLink(server: OwnedMcpServer, target: McpLaunchTarget, folder: string): McpServerLink;
  logger: Logger;
  settleMs?: number;
  now?: () => number;
}

/** What a session can be given in the place of a server. */
export interface KnownServer {
  copy: McpServerCopy;
  /** It may be out of date: nobody has looked since Uriel started, or for a day. */
  isOld: boolean;
}

interface Lesson {
  server: OwnedMcpServer;
  target: McpLaunchTarget;
  folder: string;
  link: McpServerLink | null;
  dropped: boolean;
  done: Promise<void>;
}

/** When a copy was last compared with the server, and with which values of its variables. */
interface Check {
  at: number;
  values: Set<string>;
}

/** Equal where a server runs with the same definition, place and values, and so offers the same. */
export function sameServerKey(server: OwnedMcpServer, target: McpLaunchTarget): string {
  return JSON.stringify([
    server.id,
    server.hash,
    placeOf(server, target),
    valuesOf(server, target),
  ]);
}

/**
 * Gets to know a server by starting it once and reading its lists, one server at a time, and keeps
 * what is known up to date. Which values a copy was read with is kept in memory only.
 */
export class McpServerLearner {
  private readonly lessons = new Map<string, Lesson>();
  private readonly retryAt = new Map<string, number>();
  private readonly checks = new Map<string, Check>();
  private queue: Promise<void> = Promise.resolve();
  /** One write at a time, so that two news about a server do not undo each other. */
  private writing: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly deps: McpServerLearnerDeps) {}

  /** Null when the CLI has to start the server: it is new, has other values, or needs the CLI. */
  async known(server: OwnedMcpServer, target: McpLaunchTarget): Promise<KnownServer | null> {
    const everywhere = await this.deps.records.read(server, null);
    if (everywhere !== null && everywhere.asks !== null) return null;
    const here = await this.deps.records.read(server, server.place);
    const own = target === "shared" ? everywhere : here;
    // Until a shared server ran once, what it offered in this project is the best that is known.
    const copy = own?.copy ?? here?.copy ?? null;
    if (copy === null) return null;
    const check = this.checks.get(checkKey(server, target));
    if (check !== undefined && !check.values.has(valuesOf(server, target))) return null;
    const isOld =
      check === undefined || copy !== own?.copy || check.at + LOOK_AGAIN_AFTER_MS < this.now();
    return { copy, isOld };
  }

  /** Starts the server in the background and reads it, unless what is known is good. */
  learn(server: OwnedMcpServer, target: McpLaunchTarget, folder: string): void {
    const key = sameServerKey(server, target);
    if (this.closed || this.lessons.has(key)) return;
    if ((this.retryAt.get(key) ?? 0) > this.now()) return;
    const lesson: Lesson = { server, target, folder, link: null, dropped: false, done: this.queue };
    this.lessons.set(key, lesson);
    lesson.done = this.queue = this.queue
      .then(() => this.teach(lesson))
      .catch((error: unknown) => {
        if (lesson.dropped) return;
        this.retryAt.set(key, this.now() + RETRY_AFTER_MS);
        this.deps.logger.info("an MCP server could not be read", { server: server.name, error });
      })
      .finally(() => this.lessons.delete(key));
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

  /** Keeps what a server said when it was started. */
  keep(server: OwnedMcpServer, target: McpLaunchTarget, copy: McpServerCopy): void {
    this.update(server, placeOf(server, target), (known) => {
      const key = checkKey(server, target);
      // Values that change nothing about the offer are all good for the same copy.
      const isSame = known !== null && known.copy !== null && isSameOffer(known.copy, copy);
      const values = new Set(isSame ? this.checks.get(key)?.values : []);
      this.checks.set(key, { at: this.now(), values: values.add(valuesOf(server, target)) });
      return { asks: known?.asks ?? null, unsupported: null, copy };
    });
    if (speaksUnasked(copy.init)) {
      this.keepAsked(server, "It sends messages to Claude Code by itself.");
    }
  }

  /** The server needs an answer that only the CLI has, so later sessions let the CLI start it. */
  keepAsked(server: OwnedMcpServer, asks: string): void {
    this.update(server, null, (known) => ({
      asks: known?.asks ?? asks,
      unsupported: null,
      copy: known?.copy ?? null,
    }));
  }

  private async teach(lesson: Lesson): Promise<void> {
    const { server, target, folder } = lesson;
    if (lesson.dropped) return;
    if (server.unsupported !== null) {
      const { unsupported } = server;
      // It may be fit in another folder of the same place, so what is known of it stays.
      this.update(server, server.place, (known) => {
        return { asks: null, unsupported, copy: known?.copy ?? null };
      });
      return;
    }
    const known = await this.known(server, target);
    const everywhere = await this.deps.records.read(server, null);
    const isGood = known !== null && !known.isOld;
    if (lesson.dropped || isGood || (everywhere !== null && everywhere.asks !== null)) return;
    const link = this.deps.createLink(server, target, folder);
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
    place: string | null,
    change: (
      known: McpServerRecord | null,
    ) => Pick<McpServerRecord, "asks" | "unsupported" | "copy">,
  ): void {
    const { id, name, scope, project, canShare, hash } = server;
    this.writing = this.writing
      .then(async () => {
        const known = await this.deps.records.read(server, place);
        const what = { id, name, scope, project, canShare, hash, place };
        await this.deps.records.save({ ...what, ...change(known) });
      })
      .catch((error: unknown) => {
        this.deps.logger.warn("what an MCP server offers could not be saved", {
          server: server.name,
          error,
        });
      });
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

/** A shared server runs in no project, so it is the same for all of them. */
function placeOf(server: OwnedMcpServer, target: McpLaunchTarget): string | null {
  return target === "shared" ? null : server.place;
}

function valuesOf(server: OwnedMcpServer, target: McpLaunchTarget): string {
  return target === "shared" ? server.shareKey : server.valuesKey;
}

function checkKey(server: OwnedMcpServer, target: McpLaunchTarget): string {
  return JSON.stringify([server.id, server.hash, placeOf(server, target)]);
}
