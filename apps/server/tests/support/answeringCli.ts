import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";

/** A command that prints `text` and ends with `code`, or only when it is made to with `hangs`. */
export function answeringCli(text: string, code = 0, hangs = false): CliProcess {
  let end: (exit: CliExit) => void = () => undefined;
  const exited = new Promise<CliExit>((resolve) => (end = resolve));
  if (!hangs) end({ code, signal: null });
  async function* lines(): AsyncGenerator<string> {
    await exited;
    yield* text === "" ? [] : text.split("\n");
  }
  return {
    pid: 1,
    lines: lines(),
    write: () => undefined,
    closeStdin: () => undefined,
    stderrTail: () => "",
    exited,
    terminate: () => {
      end({ code, signal: null });
      return exited;
    },
  };
}
