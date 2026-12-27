import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";

/** A command that prints `text` and ends with `code`. */
export function answeringCli(text: string, code = 0): CliProcess {
  const exited: Promise<CliExit> = Promise.resolve({ code, signal: null });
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
    terminate: () => exited,
  };
}
