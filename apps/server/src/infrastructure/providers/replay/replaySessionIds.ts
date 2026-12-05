import { ProviderError, type OpenSessionOptions } from "@chorus/core";

type ResumeOption = NonNullable<OpenSessionOptions["resume"]>;

/**
 * Picks the native session id for a new session. Ids come from `newId` and are remembered in
 * `known`, which lives only as long as this process: resume and fork need a known id.
 */
export function resolveNativeSession(
  resume: ResumeOption | undefined,
  known: Set<string>,
  newId: () => string,
): string {
  if (resume === undefined) return mintSessionId(known, newId);
  if (!known.has(resume.nativeSessionId)) {
    throw new ProviderError({
      class: "validation_error",
      message: `Replay has no in-memory history for session "${resume.nativeSessionId}"; start a new session instead.`,
      code: "unknown_session",
      retryable: false,
    });
  }
  return resume.fork ? mintSessionId(known, newId) : resume.nativeSessionId;
}

function mintSessionId(known: Set<string>, newId: () => string): string {
  const id = newId();
  known.add(id);
  return id;
}
