import type { Failure } from "@chorus/core";

/** The code of a failure that says the CLI no longer has the session it was asked to continue. */
export const LOST_SESSION_CODE = "resume_target_not_found";

/** A thread that gets this starts over on a new session, so it must mean the session is gone. */
export function lostSessionFailure(message: string): Failure {
  return { class: "validation_error", code: LOST_SESSION_CODE, message, retryable: false };
}
