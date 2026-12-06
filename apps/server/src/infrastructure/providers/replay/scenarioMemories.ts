import type { OpenSessionOptions } from "@chorus/core";

import type { ScenarioMemory } from "./scenarios.js";

type ResumeOption = NonNullable<OpenSessionOptions["resume"]>;

function emptyMemory(): ScenarioMemory {
  return { lastTaskId: null };
}

/**
 * What the replay sessions of one adapter remember, keyed by native session id. A resumed session
 * continues the memory its id already has; a fork starts from a copy and then diverges. An id this
 * process never issued starts empty, because Replay keeps nothing across a restart.
 */
export class ScenarioMemories {
  private readonly bySession = new Map<string, ScenarioMemory>();

  /** The memory for a session opened as `nativeSessionId`, as resolved from `resume`. */
  open(nativeSessionId: string, resume: ResumeOption | undefined): ScenarioMemory {
    const source = resume === undefined ? undefined : this.bySession.get(resume.nativeSessionId);
    const memory =
      resume?.fork === true ? { ...(source ?? emptyMemory()) } : (source ?? emptyMemory());
    this.bySession.set(nativeSessionId, memory);
    return memory;
  }
}
