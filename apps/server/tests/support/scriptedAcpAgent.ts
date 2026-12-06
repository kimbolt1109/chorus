import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";

export interface AgentFrame {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

export type FrameHandler = (frame: AgentFrame, agent: ScriptedAcpAgent) => void;

/**
 * An in-process stand-in for an ACP agent: every line the adapter writes goes to `handler`, which
 * answers through `reply`, `fail` and `notify`. Unlike the replay transcripts it lets a test
 * decide when an answer arrives, so it can race a call against an interrupt or an abort.
 */
export class ScriptedAcpAgent implements CliProcess {
  readonly pid = 4242;
  readonly sent: AgentFrame[] = [];
  readonly exited: Promise<CliExit>;
  stderr = "";

  private readonly out = new AsyncQueue<string>();
  private resolveExit: (exit: CliExit) => void = () => undefined;
  private ended = false;
  private termination: Promise<void> | null = null;
  private releaseTermination: () => void = () => undefined;

  constructor(private readonly handler: FrameHandler) {
    this.exited = new Promise<CliExit>((resolve) => {
      this.resolveExit = resolve;
    });
  }

  get lines(): AsyncIterable<string> {
    return this.out;
  }

  write(line: string): void {
    const frame = JSON.parse(line) as AgentFrame;
    this.sent.push(frame);
    this.handler(frame, this);
  }

  closeStdin(): void {}

  stderrTail(): string {
    return this.stderr;
  }

  reply(id: number | string | undefined, result: unknown): void {
    this.emit({ jsonrpc: "2.0", id, result });
  }

  fail(id: number | string | undefined, code: number, message: string): void {
    this.emit({ jsonrpc: "2.0", id, error: { code, message } });
  }

  notify(method: string, params: unknown): void {
    this.emit({ jsonrpc: "2.0", method, params });
  }

  /** An agent-originated request, such as session/request_permission. */
  ask(id: string, method: string, params: unknown): void {
    this.emit({ jsonrpc: "2.0", id, method, params });
  }

  /** From now on, terminate() only returns once `finishTermination()` is called. */
  holdTermination(): void {
    this.termination = new Promise<void>((resolve) => {
      this.releaseTermination = resolve;
    });
  }

  finishTermination(): void {
    this.releaseTermination();
  }

  async terminate(): Promise<CliExit> {
    await this.termination;
    this.finish();
    return { code: 0, signal: null };
  }

  /** The process exits by itself. */
  finish(code = 0): void {
    if (this.ended) return;
    this.ended = true;
    this.out.end();
    this.resolveExit({ code, signal: null });
  }

  requests(method: string): AgentFrame[] {
    return this.sent.filter((frame) => frame.method === method);
  }

  private emit(frame: Record<string, unknown>): void {
    if (!this.ended) this.out.push(JSON.stringify(frame));
  }
}

export const AGY_LIKE_INITIALIZE = {
  protocolVersion: 1,
  agentCapabilities: {
    sessionCapabilities: { resume: {}, fork: {} },
    promptCapabilities: { image: true },
  },
  agentInfo: { name: "Scripted agent", version: "1.0.0" },
};

export function agyLikeConfigOptions(current: { model: string; effort: string; mode: string }) {
  return [
    {
      id: "model",
      category: "model",
      currentValue: current.model,
      options: [{ value: "model-a" }, { value: "model-b" }],
    },
    {
      id: "thought_level",
      category: "thought_level",
      currentValue: current.effort,
      options: [{ value: "low" }, { value: "high" }],
    },
    {
      id: "mode",
      category: "mode",
      currentValue: current.mode,
      options: [{ value: "default" }, { value: "plan" }],
    },
  ];
}

export const SCRIPTED_START = { model: "model-a", effort: "high", mode: "default" };
