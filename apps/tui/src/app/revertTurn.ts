import type { Run } from "@chorus/core";

import type { Modal } from "./state.js";

/** The question before the files go back to how they were before a turn. */
export function revertTurnQuestion(run: Run): Modal {
  return {
    kind: "confirm",
    title: "Revert the last turn?",
    body: `The workspace files go back to the checkpoint taken before turn ${run.ordinal}.\n\nUncommitted changes made during or after it are undone.`,
    label: "Revert",
    command: "revertDo",
    argument: null,
  };
}
