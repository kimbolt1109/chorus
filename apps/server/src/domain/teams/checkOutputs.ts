import { shortenCheck, withoutFolders, type CheckOutput } from "@chorus/core";

import type { CheckRunResult } from "./teamPorts.js";

/** For the one who has to fix it, and the last word on a run. */
export const FULL_CHECK_CHARS = 16 * 1024;

/**
 * A run of the check as it is stored or quoted: at most `budget` characters of its output, in which
 * the names of `folders` do not appear.
 */
export function checkOutputOf(
  result: CheckRunResult,
  budget: number,
  folders: readonly string[],
): CheckOutput {
  const { command, passed, truncated: cut, tail, output = tail } = result;
  const stderrStart = result.output === undefined ? 0 : (result.stderrStart ?? 0);
  const clean = (text: string): string => withoutFolders(text, folders);
  if (passed) return shortenCheck({ command, passed, tail: clean(tail) }, budget);
  // Taking a name out moves what follows it, so each stream is cleaned on its own.
  const stdout = clean(output.slice(0, stderrStart));
  const stderr = clean(output.slice(stderrStart));
  return shortenCheck(
    { command, passed, tail: stdout + stderr, cut, stderrStart: stdout.length },
    budget,
  );
}
