import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import { parseWireLine, type WireObject } from "@/infrastructure/providers/claude/claudeWire.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";

/**
 * Claude Code's stream-json wire without a process: it accepts every control request and otherwise
 * says only what the test says. The task frames copy a capture of the CLI 2.1.358.
 */
export class ScriptedClaude implements CliProcess {
  readonly pid = -1;
  readonly received: WireObject[] = [];
  private readonly queue = new AsyncQueue<string>();
  readonly lines: AsyncIterable<string> = this.queue;
  private markExited: (exit: CliExit) => void = () => undefined;
  readonly exited = new Promise<CliExit>((resolve) => {
    this.markExited = resolve;
  });
  private results = 0;
  private backgroundTasks: WireObject[] = [];

  say(...frames: WireObject[]): void {
    for (const frame of frames) {
      this.queue.push(JSON.stringify({ ...frame, session_id: "claude-session" }));
    }
  }

  write(line: string): void {
    const frame = parseWireLine(line);
    if (frame === undefined) throw new Error("The host wrote a line that is not a JSON object");
    this.received.push(frame);
    if (frame.type !== "control_request") return;
    this.say({
      type: "control_response",
      response: { subtype: "success", request_id: frame.request_id, response: {} },
    });
  }

  /** What the host answered to one of the CLI's own requests. */
  answersTo(requestId: string): unknown[] {
    return this.received
      .filter((frame) => frame.type === "control_response")
      .map((frame) => frame.response as WireObject)
      .filter((response) => response.request_id === requestId);
  }

  /** The control requests of this subtype that the host sent. */
  controls(subtype: string): WireObject[] {
    return this.received.filter(
      (frame) =>
        frame.type === "control_request" && (frame.request as WireObject).subtype === subtype,
    );
  }

  prompts(): number {
    return this.received.filter((frame) => frame.type === "user").length;
  }

  closeStdin(): void {}

  stderrTail(): string {
    return "";
  }

  terminate(): Promise<CliExit> {
    this.queue.end();
    this.markExited({ code: 0, signal: null });
    return this.exited;
  }

  init(): void {
    this.say({ type: "system", subtype: "init", model: "haiku" });
  }

  endTurn(text: string): void {
    this.results += 1;
    this.say(
      {
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          id: `msg-${this.results}`,
          role: "assistant",
          model: "haiku",
          content: [{ type: "text", text }],
        },
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: text,
        result_index: this.results,
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    );
  }

  /** The main agent starts an agent that goes on by itself. */
  startAgent(taskId: string, toolUseId: string): void {
    this.launchAgent(taskId, toolUseId, null, true);
  }

  /** An agent starts one of its own, and waits for it or lets it go on by itself. */
  startInnerAgent(
    taskId: string,
    toolUseId: string,
    outerToolUseId: string,
    inBackground: boolean,
  ): void {
    this.launchAgent(taskId, toolUseId, outerToolUseId, inBackground);
  }

  /** That agent wants to write a file, which needs the owner's yes. */
  askToWrite(
    taskId: string,
    toolUseId: string,
    requestId: string,
    suggestions: WireObject[] = [],
  ): void {
    const input = { file_path: "made.txt", content: "hello" };
    this.say(toolUse("write-1", "Write", input, toolUseId), {
      type: "control_request",
      request_id: requestId,
      request: {
        subtype: "can_use_tool",
        tool_name: "Write",
        display_name: "Write",
        input,
        permission_suggestions: suggestions,
        tool_use_id: "write-1",
        agent_id: taskId,
      },
    });
  }

  /** The write the agent asked for is done. */
  writeDone(toolUseId: string): void {
    this.say({
      type: "user",
      parent_tool_use_id: toolUseId,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "write-1", content: "File created" }],
      },
    });
  }

  endAgent(taskId: string, toolUseId: string, status: "completed" | "stopped"): void {
    this.say({
      type: "system",
      subtype: "task_notification",
      task_id: taskId,
      tool_use_id: toolUseId,
      status,
      summary: "file written",
    });
    this.setBackgroundTasks(this.backgroundTasks.filter((task) => task.task_id !== taskId));
  }

  /** The CLI lists what goes on by itself, and nothing else about it. */
  setBackgroundTasks(tasks: WireObject[]): void {
    this.backgroundTasks = tasks;
    this.say({ type: "system", subtype: "background_tasks_changed", tasks });
  }

  private launchAgent(
    taskId: string,
    toolUseId: string,
    parent: string | null,
    inBackground: boolean,
  ): void {
    this.say(
      toolUse(toolUseId, "Agent", { description: "Write the file", prompt: "write it" }, parent),
    );
    if (inBackground) {
      this.setBackgroundTasks([
        ...this.backgroundTasks,
        { task_id: taskId, task_type: "local_agent", subagent_type: "general-purpose" },
      ]);
    }
    this.say({
      type: "system",
      subtype: "task_started",
      task_id: taskId,
      tool_use_id: toolUseId,
      description: "Write the file",
      subagent_type: "general-purpose",
      is_backgrounded: inBackground,
      task_type: "local_agent",
    });
  }
}

function toolUse(id: string, name: string, input: WireObject, parent: string | null): WireObject {
  return {
    type: "assistant",
    parent_tool_use_id: parent,
    message: {
      id: `msg-${id}`,
      role: "assistant",
      model: "haiku",
      content: [{ type: "tool_use", id, name, input }],
    },
  };
}
