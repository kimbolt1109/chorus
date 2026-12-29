import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  parseTerminalInvitation,
  TERMINAL_INVITATION_FILE,
  TERMINAL_JOIN_LABEL,
  type TerminalInvitation,
} from "@chorus/core";

import type { UrielClient } from "@/client/urielClient.js";

import { serverDataDir, type ServerLostListener } from "./serverProcess.js";

/** Whether an Uriel is at an address, and whether it takes the token. */
export type ServerAnswer = "accepts" | "refuses" | "silent";
export type AskServer = (
  serverUrl: string,
  token: string | null,
  healthTimeoutMs?: number,
) => Promise<ServerAnswer>;

/** A server that belongs to another Uriel. This terminal uses it and never stops it. */
export interface JoinedServer {
  readonly serverUrl: string;
  readonly sessionToken: string;
  readonly pid: number;
}

/** Nothing may be listening there, and then `uriel` should not take long to find out. */
const HEALTH_TIMEOUT_MS = 600;
/** An Uriel that is open can take this long to answer on a busy PC. */
const OPEN_HEALTH_TIMEOUT_MS = 5_000;
const TOKEN_TIMEOUT_MS = 5_000;
const ALIVE_CHECK_MS = 500;

export const askServer: AskServer = async (
  serverUrl,
  token,
  healthTimeoutMs = HEALTH_TIMEOUT_MS,
) => {
  const base = serverUrl.replace(/\/+$/, "");
  try {
    const health = await fetch(`${base}/api/health`, {
      signal: AbortSignal.timeout(healthTimeoutMs),
    });
    if (!health.ok) return "silent";
    const models = await fetch(`${base}/v1/models`, {
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
    return models.status === 401 ? "refuses" : "accepts";
  } catch {
    return "silent";
  }
};

function readInvitation(env: NodeJS.ProcessEnv): TerminalInvitation | null {
  try {
    return parseTerminalInvitation(
      readFileSync(join(serverDataDir(env), TERMINAL_INVITATION_FILE), "utf8"),
    );
  } catch {
    return null;
  }
}

/**
 * The Uriel that has the data folder, when its owner lets terminals join. "silent" when it should be
 * running but does not answer, null when there is none or it does not take the key.
 */
export async function joinOpenUriel(
  env: NodeJS.ProcessEnv,
  ask: AskServer = askServer,
): Promise<JoinedServer | "silent" | null> {
  const invitation = readInvitation(env);
  // A server that crashed leaves its file behind, and something else may have its port by now.
  if (invitation === null || !isAlive(invitation.pid)) return null;
  const serverUrl = `http://127.0.0.1:${invitation.port}`;
  const answer = await ask(serverUrl, invitation.key, OPEN_HEALTH_TIMEOUT_MS);
  if (answer === "accepts") {
    return { serverUrl, sessionToken: invitation.key, pid: invitation.pid };
  }
  return answer === "silent" ? "silent" : null;
}

/**
 * Tells once when the joined server sent this terminal away or its process has ended. A connection
 * that only broke is left to the client, which connects again by itself.
 */
export function watchJoinedServer(
  client: Pick<UrielClient, "onStateChange">,
  pid: number,
  onLost: ServerLostListener,
): void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const stopWatching = client.onStateChange((state) => {
    clearInterval(timer);
    if (state === "open" || state === "closed") return;
    if (state === "unauthorized") {
      lose(
        `"${TERMINAL_JOIN_LABEL}" was switched off in Uriel.`,
        "Your threads are saved, and you can go on with them there. Press Ctrl+C to quit.",
      );
      return;
    }
    timer = setInterval(() => {
      if (isAlive(pid)) return;
      lose(
        "The Uriel that this terminal had joined was closed.",
        "Your threads are saved. Press Ctrl+C to quit, then run `uriel --continue` to go on.",
      );
    }, ALIVE_CHECK_MS);
    timer.unref();
  });
  const lose = (reason: string, next: string): void => {
    clearInterval(timer);
    stopWatching();
    onLost(reason, next);
  };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
