import type { McpChild } from "./mcpHubPorts.js";
import type { McpMessage, McpResponse } from "./mcpMessages.js";

interface Question {
  resolve(result: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

/** One life of a server's process, and what Uriel itself asked it. */
export class McpServerRun {
  ended = false;
  private readonly questions = new Map<number, Question>();

  /** `failure` makes the error for a question that gets no answer. */
  constructor(
    private readonly child: McpChild,
    private readonly failure: (what: string) => Error,
  ) {}

  get messages(): AsyncIterable<McpMessage> {
    return this.child.messages;
  }

  /** False when the process no longer takes input. */
  write(message: McpMessage): boolean {
    if (this.ended) return false;
    try {
      this.child.send(message);
      return true;
    } catch {
      return false;
    }
  }

  ask(
    id: number,
    method: string,
    params: Record<string, unknown>,
    limitMs: number,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(id, "did not answer in time"), limitMs);
      timer.unref();
      this.questions.set(id, { resolve, reject, timer });
      if (!this.write({ jsonrpc: "2.0", id, method, params })) this.fail(id, "stopped");
    });
  }

  /** True when the message answers one of Uriel's own questions. */
  takeAnswer(message: McpResponse): boolean {
    const id = Number(message.id);
    const question = this.questions.get(id);
    if (question === undefined) return false;
    if (message.error !== undefined) {
      this.fail(id, `answered with an error: ${String(message.error.message)}`);
      return true;
    }
    clearTimeout(question.timer);
    this.questions.delete(id);
    question.resolve(message.result);
    return true;
  }

  failQuestions(what: string): void {
    for (const id of [...this.questions.keys()]) this.fail(id, what);
  }

  stop(): Promise<void> {
    return this.child.stop();
  }

  private fail(id: number, what: string): void {
    const question = this.questions.get(id);
    if (question === undefined) return;
    clearTimeout(question.timer);
    this.questions.delete(id);
    question.reject(this.failure(what));
  }
}
