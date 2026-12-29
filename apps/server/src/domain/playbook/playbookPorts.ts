import type { Lesson, PlaybookSnapshot, Reflection, RpcParams } from "@chorus/core";

/** What the API and both apps can do with the playbook. */
export interface PlaybookServicePort {
  snapshot(): PlaybookSnapshot;
  save(params: RpcParams<"playbook.save">): Lesson;
  decide(params: RpcParams<"playbook.decide">): { ok: true };
  /** Starts looking at one run and returns the reflection while it is still running. */
  reflect(runId: string): Reflection;
  /** Starts waiting trials when the user has just turned automatic mode on. */
  modeChanged(): void;
  /** Settles reflections that a restart cut off. */
  recoverOnStartup(): void;
  shutdown(): Promise<void>;
}
