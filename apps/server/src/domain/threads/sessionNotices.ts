import type { TurnItem } from "@chorus/core";

type NoticeItem = Extract<TurnItem, { type: "notice" }>;

/** Says that the CLI lost the session, and whether the new one was told what was said before. */
export function lostSessionNotice(runId: string, told: boolean): NoticeItem {
  return warning(
    `lost-session-${runId}`,
    `The earlier session could not be resumed, so a new one was started${
      told ? " with the conversation so far" : ""
    }.`,
  );
}

export function forkParentMissingNotice(runId: string): NoticeItem {
  return warning(
    `fork-parent-missing-${runId}`,
    "The thread this was forked from was deleted, so this session starts without its messages.",
  );
}

function warning(id: string, text: string): NoticeItem {
  return { id, type: "notice", status: "completed", level: "warning", text };
}
