/** cmd.exe expands `%VAR%` (also `%VAR:~0,5%` and `%%VAR%%`) before it parses the command line. */
const CMD_ENV_REFERENCE = /%CHORUS_/i;

const READ_INSIDE_THE_PROGRAM =
  'read it inside the program: PowerShell $env:CHORUS_INPUT, Node env.CHORUS_INPUT (import { env } from "node:process"), or Python os.environ["CHORUS_INPUT"]';

/**
 * Why a command step cannot run on this platform, or null when it can. Workflow data (webhook
 * text, earlier step output) reaches a command only through CHORUS_* environment variables, and
 * cmd.exe would paste those into the command line before parsing, so `x & calc` would execute.
 */
export function commandStepProblem(command: string, platform: NodeJS.Platform): string | null {
  if (platform === "win32" && CMD_ENV_REFERENCE.test(command)) {
    return `cmd.exe expands %VAR% before it parses the command, so workflow data in %CHORUS_...% could run as commands; ${READ_INSIDE_THE_PROGRAM}.`;
  }
  return null;
}

/** The failure note for a command that interpolates `{{...}}` placeholders into the shell string. */
export function placeholderNote(platform: NodeJS.Platform): string {
  const instead =
    platform === "win32"
      ? `${READ_INSIDE_THE_PROGRAM} (CHORUS_INPUT, CHORUS_PREV_OUTPUT, CHORUS_STEP_<ID>_OUTPUT)`
      : 'read it from the environment, quoted: "$CHORUS_INPUT", "$CHORUS_PREV_OUTPUT", or "$CHORUS_STEP_<ID>_OUTPUT"';
  return `Command steps cannot interpolate {{...}} placeholders into a shell string; ${instead}.`;
}
