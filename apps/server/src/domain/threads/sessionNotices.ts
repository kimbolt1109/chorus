import type { TurnItem } from "@chorus/core";

import { tellOfLinks } from "@/domain/git/restoreLinks.js";
import type { RestoreResult } from "@/domain/git/workspaceGit.js";

import { namesOf, type AgentsAtWork } from "./idleGuard.js";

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

/** Says what a turn ended by starting a new session: agents and commands in the background. */
export function endedWorkNotice(runId: string, agents: AgentsAtWork, commands: number): NoticeItem {
  const parts = [
    agents.count === 0 ? [] : [`${counted(agents.count, "agent")}${namesOf(agents)}`],
    commands === 0 ? [] : [counted(commands, "command")],
  ].flat();
  return warning(
    `ended-work-${runId}`,
    `The settings of this chat changed, which takes a new session. That ended what still ran in the background: ${parts.join(" and ")}.`,
  );
}

function counted(count: number, noun: "agent" | "command"): string {
  if (count > 1) return `${count} ${noun}s`;
  return noun === "agent" ? "an agent" : "a command";
}

/** `copy` is the commit with the files as they were just before. */
export function fileRestoreNotice(
  id: string,
  ordinal: number,
  copy: string,
  links: RestoreResult,
): NoticeItem {
  const told = ["Commits were not undone.", ...tellOfLinks(links), whereCopyIs(copy)].join(" ");
  return {
    ...warning(id, `Files were put back to their state before turn ${ordinal}. ${told}`),
    level: "info",
  };
}

/** Says that putting the files back broke off, after which they can be of either state. */
export function brokenRestoreNotice(
  id: string,
  ordinal: number,
  copy: string,
  why: string,
): NoticeItem {
  return warning(
    id,
    `Putting the files back to their state before turn ${ordinal} broke off: ${withoutStop(why)}. Some files may have changed. Commits were not undone. ${whereCopyIs(copy)}`,
  );
}

function whereCopyIs(copy: string): string {
  const commit = copy.slice(0, 12);
  return `A copy of the files as they were is in commit ${commit}. To get one of them back, run: git restore --source=${commit} -- <file>`;
}

/** Says that a message meant to stop the turn at work has to wait for it after all. */
export function unstoppedTurnNotice(messageRunId: string, why: string): NoticeItem {
  return warning(
    `not-stopped-for-${messageRunId}`,
    `The turn at work could not be stopped: ${withoutStop(why)}. The message sent after it runs once that turn has ended.`,
  );
}

/** Shown while the database refuses a chat's writes. The one that says it is over takes its place. */
export function notSavedNotice(runId: string, because: string): NoticeItem {
  return warning(
    notSavedId(runId),
    `Uriel cannot save this chat, because ${because}. It keeps the newest part in memory and goes on trying, so do not close Uriel before that is over.`,
  );
}

export function savedAgainNotice(runId: string, because: string, lateMs: number): NoticeItem {
  const minutes = Math.max(1, Math.round(lateMs / 60_000));
  const time = minutes === 1 ? "a minute" : `${minutes} minutes`;
  return {
    ...warning(
      notSavedId(runId),
      `For ${time} Uriel could not save this chat, because ${because}. Everything is saved now.`,
    ),
    level: "info",
  };
}

/** What went wrong, for a sentence that goes on after it. */
export function withoutStop(why: string): string {
  return why.replace(/[.\s]+$/, "");
}

function notSavedId(runId: string): string {
  return `not-saved-${runId}`;
}

function warning(id: string, text: string): NoticeItem {
  return { id, type: "notice", status: "completed", level: "warning", text };
}
