import type { OpenSessionOptions } from "@chorus/core";

type ResumeOption = NonNullable<OpenSessionOptions["resume"]>;

/**
 * Picks the native session id for a new session. Replay keeps no history outside the process, so
 * resuming any id, including one a previous process issued, starts with empty history under that
 * same id. A fork mints a new id from `newId`.
 */
export function resolveNativeSession(
  resume: ResumeOption | undefined,
  newId: () => string,
): string {
  if (resume === undefined || resume.fork) return newId();
  return resume.nativeSessionId;
}
