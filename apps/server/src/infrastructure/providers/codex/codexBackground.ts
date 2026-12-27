import { ProviderError, type AdapterEvent } from "@chorus/core";
import { z } from "zod";

import type { CodexItems } from "./codexItems.js";
import { stillRunningNotice, type CodexTerminals } from "./codexTerminals.js";

const itemFrame = z.object({
  itemId: z.string().optional(),
  item: z.object({ id: z.string() }).optional(),
});

/** The programs that go on after the turn that started them, such as a dev server. */
export class CodexBackground {
  /** The items of the turn that started it, by the item of its command. */
  private readonly held = new Map<string, CodexItems>();
  private counted = 0;

  constructor(
    private readonly emit: (event: AdapterEvent) => void,
    private readonly terminals: CodexTerminals,
  ) {}

  /**
   * Takes over the commands whose programs outlive their turn, and resolves with them. A command
   * that Codex does not list is over; Codex did not say how it ended.
   */
  async takeOver(items: CodexItems): Promise<ReadonlySet<string>> {
    const ids = items.runningCommands();
    for (const id of ids) this.held.set(id, items);
    const listed = await this.terminals.running().catch(() => new Map<string, string>());
    for (const id of ids) if (!listed.has(id)) this.held.delete(id);
    this.count();
    return new Set(ids.filter((id) => this.held.has(id)));
  }

  /** True when the frame is about one of these programs, whatever turn is running now. */
  receive(method: string, params: unknown): boolean {
    const frame = itemFrame.safeParse(params).data;
    const id = frame?.item?.id ?? frame?.itemId;
    const items = id === undefined ? undefined : this.held.get(id);
    if (id === undefined || items === undefined) return false;
    // Its output is kept for its end: shown now, it would pass for work of the turn that runs.
    if (method === "item/commandExecution/outputDelta") items.keepOutput(params);
    else items.update(method, params as Record<string, unknown>);
    if (!items.isRunning(id)) {
      this.held.delete(id);
      this.count();
    }
    return true;
  }

  /** Ends all of them. Throws when one may still be running, and goes on counting it. */
  async stop(): Promise<void> {
    if (this.held.size === 0) return;
    const turns = new Set(this.held.values());
    for (const items of turns) items.expectStop(true);
    let refusal: unknown;
    try {
      await this.terminals.stopAll(this.held);
    } catch (error) {
      refusal = error;
    }
    if (this.held.size === 0) return;
    for (const items of turns) items.expectStop(false);
    const commands = [...this.held].map(([id, items]) => items.commandOf(id));
    throw new ProviderError(
      { class: "provider_error", message: stillRunningNotice(commands), retryable: true },
      { cause: refusal },
    );
  }

  /** The app-server is gone, and its programs with it. */
  end(): void {
    for (const [id, items] of this.held) items.interrupt(id);
    this.held.clear();
    this.count();
  }

  private count(): void {
    if (this.held.size === this.counted) return;
    this.counted = this.held.size;
    // They are no agents: nobody waits for what they have to say.
    this.emit({ type: "background.updated", pendingCount: this.counted, agentCount: 0 });
  }
}
