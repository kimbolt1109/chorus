import { StringDecoder } from "node:string_decoder";

/** What a desktop shell tells the server, one JSON object per line on the server's stdin. */
export type ShellInbound =
  { type: "chorus.shutdown" } | { type: "chorus.window"; focused: boolean };

/** What the server tells the shell, one JSON object per line on the server's stdout. */
export type ShellOutbound =
  /** Another server has the data folder; this one waits a few seconds for it to end. */
  | { type: "chorus.waiting" }
  /** The folder stayed in use and this one ends; `byUriel` is false for a server without a lock. */
  | { type: "chorus.inUse"; byUriel: boolean }
  | { type: "chorus.ready"; port: number }
  | { type: "chorus.notify"; id: string; title: string; body: string; route: string }
  | { type: "chorus.busy"; working: number };

export interface ShellStdio {
  send(message: ShellOutbound): void;
  /** Stops listening. Does not end the streams. */
  close(): void;
}

export interface ShellStdioOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  /** "closed" means the shell is gone: its input ended or one of the streams failed. */
  onShutdown(reason: "requested" | "closed"): void;
  onWindowFocus(focused: boolean): void;
}

/** Returns null for anything that is not a known, well-formed message. Never throws. */
export function parseShellInbound(line: string): ShellInbound | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.type === "chorus.shutdown") return { type: "chorus.shutdown" };
  if (record.type === "chorus.window" && typeof record.focused === "boolean") {
    return { type: "chorus.window", focused: record.focused };
  }
  return null;
}

/** One line of JSON ending in "\n". */
export function formatShellOutbound(message: ShellOutbound): string {
  return `${JSON.stringify(message)}\n`;
}

export function attachShellStdio(options: ShellStdioOptions): ShellStdio {
  const { input, output, onShutdown, onWindowFocus } = options;
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  let stopped = false;
  let shutdownReported = false;

  const reportShutdown = (reason: "requested" | "closed"): void => {
    if (shutdownReported) return;
    shutdownReported = true;
    onShutdown(reason);
  };

  const handleLine = (rawLine: string): void => {
    if (stopped || shutdownReported) return;
    const message = parseShellInbound(rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine);
    if (message === null) return;
    if (message.type === "chorus.shutdown") reportShutdown("requested");
    else onWindowFocus(message.focused);
  };

  const handleData = (chunk: string | Buffer): void => {
    if (stopped) return;
    buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) handleLine(line);
  };

  // The shell is gone: act on a last line that never got its line break, then shut down.
  const handleInputEnd = (): void => {
    if (stopped) return;
    buffer += decoder.end();
    const rest = buffer;
    buffer = "";
    if (rest.length > 0) handleLine(rest);
    reportShutdown("closed");
  };

  const handleStreamError = (): void => {
    if (stopped) return;
    reportShutdown("closed");
  };

  input.on("data", handleData);
  input.on("end", handleInputEnd);
  input.on("close", handleInputEnd);
  input.on("error", handleStreamError);
  // A broken output pipe would otherwise surface as an uncaught error before an orderly shutdown.
  output.on("error", handleStreamError);

  return {
    send(message) {
      output.write(formatShellOutbound(message));
    },
    close() {
      stopped = true;
      input.removeListener("data", handleData);
      input.removeListener("end", handleInputEnd);
      input.removeListener("close", handleInputEnd);
      // The error listeners stay attached (they do nothing once stopped) so that a late failure on
      // either stream is never an unhandled error event.
    },
  };
}
