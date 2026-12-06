import type { OpenSessionOptions } from "@chorus/core";

type ResumeOption = NonNullable<OpenSessionOptions["resume"]>;

/**
 * Picks the native session id for a new session. Resuming any id, including one a previous
 * process issued, keeps that same id (what the session remembers is `ScenarioMemories`' job). A
 * fork mints a new id from `newId`.
 */
export function resolveNativeSession(
  resume: ResumeOption | undefined,
  newId: () => string,
): string {
  if (resume === undefined || resume.fork) return newId();
  return resume.nativeSessionId;
}
