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
export type AskServer = (serverUrl: string, token: string | null) => Promise<ServerAnswer>;

/** A server that belongs to another Uriel. This terminal uses it and never stops it. */
export interface JoinedServer {
  readonly serverUrl: string;
  readonly sessionToken: string;
  readonly pid: number;
}

/** Nothing may be listening there, and then `uriel` should not take long to find out. */
const HEALTH_TIMEOUT_MS = 600;
const TOKEN_TIMEOUT_MS = 5_000;
const ALIVE_CHECK_MS = 500;

export const askServer: AskServer = async (serverUrl, token) => {
  const base = serverUrl.replace(/\/+$/, "");
  try {
    const health = await fetch(`${base}/api/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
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

/** The Uriel that has the data folder, when its owner lets terminals join and it answers. */
export async function joinOpenUriel(
  env: NodeJS.ProcessEnv,
  ask: AskServer = askServer,
): Promise<JoinedServer | null> {
  const invitation = readInvitation(env);
  // A server that crashed leaves its file behind, and something else may have its port by now.
  if (invitation === null || !isAlive(invitation.pid)) return null;
  const serverUrl = `http://127.0.0.1:${invitation.port}`;
  if ((await ask(serverUrl, invitation.key)) !== "accepts") return null;
  return { serverUrl, sessionToken: invitation.key, pid: invitation.pid };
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
