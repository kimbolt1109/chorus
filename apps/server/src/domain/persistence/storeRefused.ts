import { AppError } from "@chorus/core";

export type RefusalReason = "full" | "locked" | "readOnly" | "diskError";

const CAUSES = {
  full: { now: "the disk is full", then: "the disk was full" },
  locked: {
    now: "another program keeps its database locked",
    then: "another program kept its database locked",
  },
  readOnly: { now: "its database may only be read", then: "its database could only be read" },
  diskError: { now: "the disk reports an error", then: "the disk reported an error" },
} satisfies Record<RefusalReason, { now: string; then: string }>;

/** The database took nothing of a write, for a reason that can pass: the same write can work later. */
export class StoreRefusedError extends AppError {
  constructor(
    readonly reason: RefusalReason,
    options?: { cause?: unknown },
  ) {
    super("internal", `Uriel cannot save this now, because ${CAUSES[reason].now}.`, options);
  }

  /** The reason as the end of a sentence, for while it lasts and for afterwards. */
  get because(): { now: string; then: string } {
    return CAUSES[this.reason];
  }
}
