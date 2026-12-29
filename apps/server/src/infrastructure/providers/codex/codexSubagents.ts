import { z } from "zod";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";

import { CodexItems } from "./codexItems.js";
import type { CodexOpenRequests, RpcId } from "./codexOpenRequests.js";
import type { RequestContext } from "./codexRequests.js";
import { CodexTerminals, END_TIMEOUT_MS } from "./codexTerminals.js";

/** An agent can start another one while it is being stopped, so a stop looks again. */
const STOP_ROUNDS = 3;

const frameFields = z.looseObject({ threadId: z.string(), turnId: z.string().optional() });
const turnFields = z.object({ id: z.string().min(1), rootTurnId: z.string().nullish() });
const workFrame = z.object({
  item: z.object({ type: z.enum(["commandExecution", "fileChange"]) }),
});
const resolvedFrame = z.object({ requestId: z.union([z.string(), z.number()]) });
const unloaded = z.object({ status: z.object({ type: z.literal("notLoaded") }) });

export interface SubagentLinks {
  /** The session's own thread; every other one belongs to a subagent. */
  threadId: () => string | null;
  ask: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Keeps what one subagent's turn asks the owner. */
  newRequests: () => CodexOpenRequests;
  /** What goes on in the background may have changed. */
  onChange: () => void;
  endTimeoutMs?: number;
}

/** What subagents still do. */
export interface SubagentWork {
  /** How many of them work. */
  agents: number;
  /** The commands that run for them, also for those whose turn is over. */
  commands: string[];
  /** Those that work, and the programs that the others left running. */
  pending: number;
}

/** One turn of a subagent, the commands it started, and what it asks the owner. */
export class SubagentTurn {
  isWorking = true;
  private isStopping = false;
  readonly items = new CodexItems(
    () => undefined,
    () => "",
  );
  readonly requests: CodexOpenRequests;
  private readonly terminals: CodexTerminals;
  private finish!: () => void;
  private readonly finished = new Promise<void>((resolve) => {
    this.finish = resolve;
  });

  constructor(
    readonly threadId: string,
    private readonly id: string,
    readonly rootTurnId: string,
    private readonly links: SubagentLinks,
  ) {
    this.terminals = new CodexTerminals(
      (method, params) =>
        links.ask(`thread/backgroundTerminals/${method}`, { threadId, ...params }),
      links.endTimeoutMs,
    );
    this.requests = links.newRequests();
  }

  /** Whether the owner's word still reaches it. */
  get canAsk(): boolean {
    return this.isWorking && !this.isStopping;
  }

  receiveRequest(
    method: string,
    params: Record<string, unknown>,
    nativeId: RpcId,
    session: Omit<RequestContext, "item">,
  ): Promise<unknown> {
    const item = typeof params.itemId === "string" ? this.items.get(params.itemId) : undefined;
    return this.requests.ask(method, params, nativeId, { ...session, item });
  }

  get goesOn(): boolean {
    return this.isWorking || this.items.runningCommands().length > 0;
  }

  end(): void {
    this.isWorking = false;
    this.requests.cancelAll();
    this.finish();
  }

  /** Its thread is closed, and its programs with it. */
  close(): void {
    for (const id of this.items.runningCommands()) this.items.interrupt(id);
    this.end();
  }

  /** Lets go of the commands that Codex no longer lists, which it did not report the end of. */
  async dropEnded(): Promise<void> {
    const ids = this.items.runningCommands();
    if (ids.length === 0 || this.isStopping) return;
    try {
      const listed = await this.terminals.running();
      for (const id of ids) if (!listed.has(id)) this.items.interrupt(id);
    } catch {
      // This Codex cannot say what runs, so any of them may.
    }
  }

  async stop(): Promise<void> {
    this.isStopping = true;
    if (this.isWorking) {
      try {
        await this.links.ask("turn/interrupt", { threadId: this.threadId, turnId: this.id });
        await this.untilFinished();
      } catch (error) {
        if (error instanceof JsonRpcError && /no active turn/i.test(error.message)) this.end();
      }
      this.requests.cancelAll();
    }
    const left = new Set(await this.terminals.stop(this.items));
    for (const id of this.items.runningCommands())
      if (!left.has(this.items.commandOf(id))) this.items.interrupt(id);
    this.isStopping = false;
  }

  private async untilFinished(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.links.endTimeoutMs ?? END_TIMEOUT_MS);
      timer.unref();
    });
    await Promise.race([this.finished, late]);
    clearTimeout(timer);
  }
}

/**
 * The subagents of a session. Each works in a thread of its own, which Codex neither stops nor
 * waits for when the turn that started it ends.
 */
export class CodexSubagents {
  private readonly turns = new Map<string, SubagentTurn>();
  /** The session's own turns that are over. What their subagents still do is background work. */
  private readonly over = new Set<string>();

  constructor(private readonly links: SubagentLinks) {}

  /** True when the frame is about a subagent's thread. */
  receive(method: string, raw: unknown, ownTurnId: string | undefined): boolean {
    const params = frameFields.safeParse(raw).data;
    const own = this.links.threadId();
    if (params === undefined || own === null || params.threadId === own) return false;
    const turn = turnFields.safeParse(params.turn).data;
    if (method === "turn/started" && turn !== undefined) {
      // An older Codex does not name the root.
      const root = turn.rootTurnId ?? ownTurnId ?? "";
      this.turns.set(turn.id, new SubagentTurn(params.threadId, turn.id, root, this.links));
    } else if (method === "turn/completed" && turn !== undefined) {
      void this.finish(this.turns.get(turn.id));
    } else if (workFrame.safeParse(params).success || method === "item/fileChange/patchUpdated") {
      this.turns.get(params.turnId ?? "")?.items.update(method, params);
    } else if (method === "serverRequest/resolved") {
      const { data } = resolvedFrame.safeParse(params);
      for (const each of this.turns.values()) if (data) each.requests.drop(data.requestId);
    } else if (method === "thread/status/changed" && unloaded.safeParse(params).success) {
      for (const each of this.turns.values()) if (each.threadId === params.threadId) each.close();
    } else return true;
    this.sweep();
    return true;
  }

  /** The turn that asks, when it is one that works for a turn of this session. */
  askerOf(raw: unknown, ownTurnId: string | undefined): SubagentTurn | undefined {
    const params = frameFields.safeParse(raw).data;
    const turn = this.turns.get(params?.turnId ?? "");
    if (turn === undefined || turn.threadId !== params?.threadId || !turn.canAsk) return undefined;
    return turn.rootTurnId === ownTurnId || this.over.has(turn.rootTurnId) ? turn : undefined;
  }

  /** The turn that waits for the answer to this request. */
  holderOf(requestId: string): SubagentTurn | undefined {
    return [...this.turns.values()].find(({ requests }) => requests.has(requestId));
  }

  /** From here on, what the subagents of this turn do is background work. */
  leave(rootTurnId: string): void {
    this.over.add(rootTurnId);
  }

  /** What the subagents of this turn still do. */
  workOf(rootTurnId: string): SubagentWork {
    return summary(this.of((turn) => turn.rootTurnId === rootTurnId));
  }

  /** What goes on of turns that are over. */
  background(): SubagentWork {
    return summary(this.of((turn) => this.over.has(turn.rootTurnId)));
  }

  stop(rootTurnId: string): Promise<void> {
    return this.stopAll((turn) => turn.rootTurnId === rootTurnId);
  }

  stopBackground(): Promise<void> {
    return this.stopAll((turn) => this.over.has(turn.rootTurnId));
  }

  /** The app-server is gone, and everything it ran with it. */
  end(): void {
    for (const turn of this.turns.values()) turn.close();
    this.turns.clear();
  }

  private async stopAll(isMeant: (turn: SubagentTurn) => boolean): Promise<void> {
    const tried = new Set<SubagentTurn>();
    for (let round = 0; round < STOP_ROUNDS; round += 1) {
      const next = this.of((turn) => isMeant(turn) && !tried.has(turn));
      if (next.length === 0) break;
      for (const turn of next) tried.add(turn);
      await Promise.all(next.map((turn) => turn.stop()));
    }
    this.sweep();
  }

  private async finish(turn: SubagentTurn | undefined): Promise<void> {
    if (turn === undefined) return;
    turn.end();
    await turn.dropEnded();
    this.sweep();
  }

  private of(isMeant: (turn: SubagentTurn) => boolean): SubagentTurn[] {
    return [...this.turns.values()].filter((turn) => turn.goesOn && isMeant(turn));
  }

  private sweep(): void {
    for (const [id, turn] of this.turns) if (!turn.goesOn) this.turns.delete(id);
    this.links.onChange();
  }
}

function summary(turns: readonly SubagentTurn[]): SubagentWork {
  const commandsOf = ({ items }: SubagentTurn) =>
    items.runningCommands().map((id) => items.commandOf(id));
  const agents = turns.filter((turn) => turn.isWorking).length;
  const programs = turns.filter((turn) => !turn.isWorking).flatMap(commandsOf).length;
  return { agents, commands: turns.flatMap(commandsOf), pending: agents + programs };
}
