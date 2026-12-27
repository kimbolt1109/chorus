import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { Effort } from "@chorus/core";
import { z } from "zod";

import type { CliProcess } from "@/infrastructure/process/cliProcess.js";
import {
  runCli,
  shortCommand,
  type CliContext,
} from "@/infrastructure/providers/acp/cliCommand.js";
import { parseOpencodeEfforts } from "@/infrastructure/providers/acp/opencodeCatalog.js";

/** Seen on 2.6.6: the server starts in 1.5 s, and its catalogue is complete at the fourth call. */
const BUDGET_MS = 10_000;
const RETRY_DELAYS_MS = [0, 500, 500, 500, 1000] as const;
const SERVER_END_MS = 1000;
const UNAVAILABLE = "opencode model.list could not read effort metadata";

const serverLine = z.object({ url: z.url({ protocol: /^http$/ }) });

export interface OpencodeEfforts {
  efforts: Map<string, Effort[]>;
  warning?: string;
}

export function supportsModelApi(version: string): boolean {
  const [major, minor] = version.split(".").map(Number);
  return major !== undefined && minor !== undefined && (major > 2 || (major === 2 && minor >= 5));
}

/**
 * The effort levels of these models. `opencode api` starts OpenCode's shared service and leaves it
 * running, about 500 MB, so this asks a private server that ends with the call.
 */
export async function readOpencodeEfforts(
  context: CliContext,
  ids: ReadonlySet<string>,
): Promise<OpencodeEfforts> {
  const budgetMs = Math.min(context.timeoutMs, BUDGET_MS);
  const deadline = performance.now() + budgetMs;
  const env = {
    ...(context.env ?? context.deps.env),
    OPENCODE_PASSWORD: randomBytes(24).toString("hex"),
  };
  const own = { ...context, env };
  let server: CliProcess | undefined;
  try {
    server = context.deps.spawn(shortCommand(own, ["serve", "--stdio", "--port", "0"]));
    const url = await serverUrl(server, budgetMs);
    if (url === undefined) return { efforts: new Map(), warning: UNAVAILABLE };
    return await askUntilComplete(own, url, ids, deadline);
  } catch {
    return { efforts: new Map(), warning: UNAVAILABLE };
  } finally {
    // It ends when its input is closed, so it also ends with Uriel.
    await server
      ?.terminate(SERVER_END_MS)
      .catch((error: unknown) =>
        context.deps.logger.warn("could not stop the private OpenCode server", { error }),
      );
  }
}

/** The address in the server's first line of output; undefined when it does not come in time. */
async function serverUrl(server: CliProcess, timeoutMs: number): Promise<string | undefined> {
  const giveUp = new AbortController();
  const late = delay(timeoutMs, undefined, { signal: giveUp.signal }).catch(() => undefined);
  const first = server.lines[Symbol.asyncIterator]()
    .next()
    .then(({ done, value }) => (done === true ? undefined : parseServerLine(value)));
  try {
    return await Promise.race([first, late]);
  } finally {
    giveUp.abort();
  }
}

function parseServerLine(line: string): string | undefined {
  try {
    return serverLine.safeParse(JSON.parse(line)).data?.url;
  } catch {
    return undefined;
  }
}

/** A cold server can report a partial catalogue while its provider plugins are loading. */
async function askUntilComplete(
  context: CliContext,
  url: string,
  ids: ReadonlySet<string>,
  deadline: number,
): Promise<OpencodeEfforts> {
  const efforts = new Map<string, Effort[]>();
  const directory = resolve(context.deps.dataDir);
  const command = shortCommand(context, [
    "api",
    "model.list",
    "--param",
    `location[directory]=${directory}`,
    "--server",
    url,
  ]);
  for (const waitMs of RETRY_DELAYS_MS) {
    if (performance.now() + waitMs >= deadline) break;
    if (waitMs > 0) await delay(waitMs);
    const remainingMs = Math.floor(deadline - performance.now());
    if (remainingMs <= 0) break;
    const run = await runCli(context.deps, command, remainingMs);
    if (run.timedOut) return { efforts, warning: "opencode model.list timed out reading efforts" };
    const received = run.exit?.code === 0 ? parseOpencodeEfforts(run.lines, ids) : null;
    if (received === null) return { efforts, warning: UNAVAILABLE };
    for (const [id, levels] of received) efforts.set(id, levels);
    if (efforts.size === ids.size) return { efforts };
  }
  return { efforts, warning: "opencode model.list returned incomplete effort metadata" };
}
