import type { TerminalInvitation } from "@chorus/core";

import type { Logger } from "@/lib/logger.js";

import { isSameSecret } from "./secrets.js";

/** Keeps the invitation where a terminal on this computer looks for it. */
export interface InvitationStore {
  /** Throws when it cannot make sure that only the owner can read it; its key then opens nothing. */
  write(invitation: TerminalInvitation): void;
  remove(): void;
}

export interface TerminalJoinDeps {
  readonly store: InvitationStore;
  readonly pid: number;
  /** Where the server listens; null until it does. */
  readonly port: () => number | null;
  readonly newKey: () => string;
  readonly logger: Logger;
}

/**
 * Lets a second `uriel` use this server, while the owner allows it. The key is not the session token:
 * it is made for one run, and switching the setting off ends it together with whoever used it.
 */
export class TerminalJoin {
  private key: string | null = null;
  private readonly endListeners = new Set<() => void>();

  constructor(private readonly deps: TerminalJoinDeps) {}

  /** Follows the setting. Throws when joining cannot be allowed safely; it then stays off. */
  follow(isAllowed: boolean): void {
    if (!isAllowed) {
      this.end();
      return;
    }
    const port = this.deps.port();
    if (this.key !== null || port === null) return;
    const key = this.deps.newKey();
    this.deps.store.write({ port, pid: this.deps.pid, key });
    this.key = key;
  }

  accepts(token: string): boolean {
    return this.key !== null && isSameSecret(token, this.key);
  }

  /** Called when the key stops working while the server goes on. */
  onEnded(listener: () => void): () => void {
    this.endListeners.add(listener);
    return () => this.endListeners.delete(listener);
  }

  /** For a server that stops: nobody new comes in, and who is in learns it from the closing server. */
  close(): void {
    this.removeInvitation();
  }

  private end(): void {
    const wasAllowed = this.key !== null;
    this.key = null;
    this.removeInvitation();
    if (!wasAllowed) return;
    for (const listener of this.endListeners) listener();
  }

  private removeInvitation(): void {
    try {
      this.deps.store.remove();
    } catch (error) {
      // Its key opens nothing once this server has ended it or is gone.
      this.deps.logger.warn("the invitation for terminals could not be removed", { error });
    }
  }
}
