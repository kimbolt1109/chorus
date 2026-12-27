import { z } from "zod";

import { literalLine } from "@/infrastructure/providers/agentText.js";

import type { CodexItems } from "./codexItems.js";

/** How long Codex may take to report the end of a program it was told to end. */
export const END_TIMEOUT_MS = 5_000;
const NAMED_COMMANDS = 3;
const NAME_LENGTH = 80;

const terminalPage = z.object({
  data: z.array(z.object({ itemId: z.string(), processId: z.string() })),
  nextCursor: z.string().nullish(),
});

type Ask = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

/**
 * The programs that Codex runs for commands. They go on when a turn is stopped, and past the end of
 * their turn when the agent leaves them running.
 */
export class CodexTerminals {
  constructor(
    private readonly ask: Ask,
    private readonly endTimeoutMs = END_TIMEOUT_MS,
  ) {}

  /** The process id of every program that runs, by the item of its command. */
  async running(): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    let cursor: string | undefined;
    for (;;) {
      const page = terminalPage.parse(
        await this.ask("list", cursor === undefined ? {} : { cursor }),
      );
      const before = found.size;
      for (const { itemId, processId } of page.data) found.set(itemId, processId);
      if (page.nextCursor == null || found.size === before) return found;
      cursor = page.nextCursor;
    }
  }

  /**
   * Ends the programs of the commands that these items show as running, and no others. Resolves with
   * the commands whose programs may go on, because Codex refused or did not report their end.
   */
  async stop(items: CodexItems): Promise<string[]> {
    let ids = items.runningCommands();
    if (ids.length === 0) return [];
    items.expectStop(true);
    try {
      const running = await this.running();
      ids = ids.filter((id) => running.has(id));
      await Promise.allSettled(
        ids.map((id) => this.ask("terminate", { processId: running.get(id) })),
      );
      await items.untilEnded(ids, this.endTimeoutMs);
    } catch {
      // This Codex cannot say what runs, so any of them may.
    }
    return ids.filter((id) => items.isRunning(id)).map((id) => items.commandOf(id));
  }

  /** Ends every program of the session, and waits until these commands are over. */
  async stopAll(commands: ReadonlyMap<string, CodexItems>): Promise<void> {
    await this.ask("clean");
    await Promise.all(
      [...commands].map(([id, items]) => items.untilEnded([id], this.endTimeoutMs)),
    );
  }
}

/** What may go on after a stop: commands, and subagents that are still at work. */
export function stillRunningNotice(commands: readonly string[], agents = 0): string {
  const named = commands
    .slice(0, NAMED_COMMANDS)
    .map((command) => literalLine(command, NAME_LENGTH))
    .join("; ");
  const more = commands.length - NAMED_COMMANDS;
  const list = more > 0 ? `${named} and ${more} more` : named;
  const says: string[] = [];
  if (commands.length > 0) {
    const what = commands.length === 1 ? "A stopped command" : "Stopped commands";
    says.push(`${what} may still be running: ${list}.`);
  }
  if (agents > 0) {
    says.push(`${agents === 1 ? "A stopped subagent" : "Stopped subagents"} may still be working.`);
  }
  const it = commands.length + agents === 1 ? "it" : "them";
  return `${says.join(" ")} Check ${it} before you restore files.`;
}
