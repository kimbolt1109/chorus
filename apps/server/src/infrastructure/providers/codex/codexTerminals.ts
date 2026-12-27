import { z } from "zod";

import type { CodexItems } from "./codexItems.js";

/** How long Codex may take to report the end of a program it was told to end. */
const END_TIMEOUT_MS = 5_000;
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
    items.expectStop();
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
}

export function stillRunningNotice(commands: readonly string[]): string {
  const named = commands
    .slice(0, NAMED_COMMANDS)
    .map((command) => shortened(command))
    .join("; ");
  const more = commands.length - NAMED_COMMANDS;
  const list = more > 0 ? `${named} and ${more} more` : named;
  return commands.length === 1
    ? `A stopped command may still be running: ${list}. Check it before you restore files.`
    : `Stopped commands may still be running: ${list}. Check them before you restore files.`;
}

function shortened(command: string): string {
  const line = command.replace(/\s+/g, " ").trim();
  return line.length > NAME_LENGTH ? `${line.slice(0, NAME_LENGTH - 1)}…` : line;
}
