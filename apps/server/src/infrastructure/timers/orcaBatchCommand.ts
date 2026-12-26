import { basename } from "node:path";

/**
 * Text that cmd.exe or the batch file behind it would change or cut whatever quotes are around it:
 * a double quote ends the quoting, two percent signs name a variable, and a line break ends the
 * command.
 */
const UNSAFE_IN_BATCH = /["\r\n\0]|%[^%]*%/;

/**
 * Arguments for cmd.exe that hand `args` to a .cmd or .bat file unchanged. They are already quoted,
 * so the process must be started with `windowsVerbatimArguments`. Throws for text that cannot be
 * passed on safely, which would otherwise arrive cut or run as a command.
 */
export function orcaBatchArguments(file: string, args: readonly string[]): string[] {
  if (args.some((arg) => UNSAFE_IN_BATCH.test(arg))) {
    throw new Error(
      `${basename(file)} cannot safely pass on text with double quotes, line breaks or two percent ` +
        "signs. Install the Orca version that has orca.exe, or set APP_ORCA_CLI_PATH to orca.exe.",
    );
  }
  return ["/d", "/v:off", "/s", "/c", `"${[file, ...args].map(quoted).join(" ")}"`];
}

/** A backslash right before the closing quote would escape it, so those at the end are doubled. */
function quoted(text: string): string {
  return `"${text.replace(/\\+$/, "$&$&")}"`;
}
