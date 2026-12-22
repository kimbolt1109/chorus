import type { UrielClient } from "@/client/urielClient.js";
import { CURSOR_HIDE, CURSOR_SHOW, leaveAltScreen } from "@/ui/ansi.js";

export interface TerminalIO {
  readonly stdin: NodeJS.ReadStream;
  readonly stdout: NodeJS.WriteStream;
}

export interface TerminalTarget {
  readonly projectId: string | null;
  readonly threadId?: string;
}

export interface TerminalOptions extends TerminalIO, TerminalTarget {
  readonly client: UrielClient;
  readonly cols: number;
  readonly rows: number;
  /** Set while the session runs; clearing it from outside ends the session too. */
  readonly shouldStop?: () => boolean;
}

/** Ctrl+] leaves the pty and returns to the workbench. */
const DETACH = "\x1d";

/**
 * Runs a server pty in the real terminal: the alternate screen is left, every keystroke goes to the
 * shell, and output is written straight to stdout. Ctrl+] detaches. This is the same model as
 * `uriel attach`, without spawning a provider.
 */
export async function runTerminal(options: TerminalOptions): Promise<string> {
  const { client, stdin, stdout } = options;
  const opened = await client.request("terminals.open", {
    projectId: options.projectId,
    ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
    cols: Math.max(2, options.cols),
    rows: Math.max(1, options.rows),
  });
  const terminalId = opened.terminalId;

  stdout.write(CURSOR_SHOW);
  stdout.write(leaveAltScreen());

  let resolveExit: ((reason: string) => void) | null = null;
  let finished = false;
  let exitTimer: ReturnType<typeof setInterval> | null = null;

  const unsubscribe = client.subscribe(
    { kind: "terminal", terminalId },
    {
      onSnapshot: () => {},
      onEvent: () => {},
      onOutput: (_mode, text) => {
        stdout.write(text);
      },
      onEnd: () => {
        stdout.write("\r\n\x1b[2mterminal closed\x1b[22m\r\n");
        resolveExit?.("closed");
      },
    },
  );

  const onData = (chunk: Buffer | string): void => {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    if (text.includes(DETACH)) {
      const before = text.slice(0, text.indexOf(DETACH));
      if (before !== "") {
        void client.request("terminals.input", { terminalId, data: before }).catch(() => undefined);
      }
      resolveExit?.("detached");
      return;
    }
    void client.request("terminals.input", { terminalId, data: text }).catch(() => undefined);
  };

  const onResize = (): void => {
    void client
      .request("terminals.resize", {
        terminalId,
        cols: Math.max(2, stdout.columns ?? options.cols),
        rows: Math.max(1, stdout.rows ?? options.rows),
      })
      .catch(() => undefined);
  };

  stdin.on("data", onData);
  stdout.on("resize", onResize);
  if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(true);
  stdin.resume();

  const reason = await new Promise<string>((resolve) => {
    const exit = (why: string): void => {
      if (finished) return;
      finished = true;
      resolve(why);
    };
    resolveExit = exit;
    exitTimer = setInterval(() => {
      if (options.shouldStop?.() === true) exit("stopped");
    }, 250);
    exitTimer.unref?.();
  });

  if (exitTimer !== null) clearInterval(exitTimer);
  stdin.off("data", onData);
  stdout.off("resize", onResize);
  unsubscribe();
  await client.request("terminals.close", { terminalId }).catch(() => undefined);
  stdout.write(CURSOR_HIDE);
  return reason;
}
