import {
  compileGroup,
  type Group,
  type PermissionMode,
  type Project,
  type RpcParams,
} from "@chorus/core";

import { councilTitle } from "@/features/council/councilView";

import type { ModelChoice } from "./todayComposerModel";

/** A thread whose first message is the text and whose title is that message's first sentence. */
export function soloRequest(input: {
  text: string;
  project: Project | null;
  choice: ModelChoice;
  mode: PermissionMode;
}): RpcParams<"threads.create"> {
  const text = input.text.trim();
  return {
    projectId: input.project?.id ?? null,
    profileId: input.choice.profileId,
    model: input.choice.model,
    mode: input.mode,
    title: councilTitle(text),
    worktree: null,
    message: { text, attachments: [] },
  };
}

/** A council in the format the New council sheet starts with. */
export function councilRequest(input: {
  text: string;
  project: Project | null;
  group: Group | undefined;
}): RpcParams<"councils.start"> {
  return {
    question: input.text.trim(),
    projectId: input.project?.id ?? null,
    groupId: input.group?.id ?? null,
    format: "council",
  };
}

/** Without a saved group the server's team defaults apply, as in the New team run dialog. */
export function teamRequest(input: {
  text: string;
  project: Project;
  group: Group | undefined;
}): RpcParams<"teams.create"> {
  return {
    projectId: input.project.id,
    goal: input.text.trim(),
    ...(input.group === undefined ? {} : { options: compileGroup(input.group) }),
  };
}
