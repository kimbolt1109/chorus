import { ProviderError, type AdapterEvent } from "@chorus/core";
import { z } from "zod";

import type { CodexItems } from "./codexItems.js";
import type { CodexSubagents } from "./codexSubagents.js";
import { stillRunningNotice, type CodexTerminals } from "./codexTerminals.js";

const itemFrame = z.object({
  itemId: z.string().optional(),
  item: z.object({ id: z.string() }).optional(),
});

/** What goes on after the turn that started it: programs such as a dev server, and subagents. */
export class CodexBackground {
  /** The items of the turn that started it, by the item of its command. */
  private readonly held = new Map<string, CodexItems>();
  private pending = 0;
  private agents = 0;

  constructor(
    private readonly emit: (event: AdapterEvent) => void,
    private readonly terminals: CodexTerminals,
    private readonly subagents: CodexSubagents,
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
    const [refusal] = await Promise.all([this.stopHeld(), this.subagents.stopBackground()]);
    const { agents, commands } = this.subagents.background();
    const left = [...[...this.held].map(([id, items]) => items.commandOf(id)), ...commands];
    if (left.length === 0 && agents === 0) return;
    throw new ProviderError(
      { class: "provider_error", message: stillRunningNotice(left, agents), retryable: true },
      { cause: refusal },
    );
  }

  /** Resolves with what Codex said when it refused. */
  private async stopHeld(): Promise<unknown> {
    if (this.held.size === 0) return undefined;
    const turns = new Set(this.held.values());
    for (const items of turns) items.expectStop(true);
    let refusal: unknown;
    try {
      await this.terminals.stopAll(this.held);
    } catch (error) {
      refusal = error;
    }
    for (const items of turns) items.expectStop(false);
    return refusal;
  }

  /** The app-server is gone, and its programs with it. */
  end(): void {
    for (const [id, items] of this.held) items.interrupt(id);
    this.held.clear();
    this.subagents.end();
    this.count();
  }

  /** Tells how much goes on, when that has changed. Nobody waits for what a program has to say. */
  count(): void {
    const { agents, pending } = this.subagents.background();
    if (this.held.size + pending === this.pending && agents === this.agents) return;
    this.pending = this.held.size + pending;
    this.agents = agents;
    this.emit({ type: "background.updated", pendingCount: this.pending, agentCount: agents });
  }
}
