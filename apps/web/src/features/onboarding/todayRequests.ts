import type { PermissionMode, Project, RpcParams } from "@chorus/core";

import type { CouncilSeats } from "@/features/council/councilSeats";
import { seatParams } from "@/features/council/councilStart";
import { councilTitle } from "@/features/council/councilView";
import { setupToOptions, type TeamSetup } from "@/features/team-setup/teamSetup";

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

/** A council in the format the New council sheet starts with, on the seats given. */
export function councilRequest(input: {
  text: string;
  project: Project | null;
  seats: CouncilSeats;
}): RpcParams<"councils.start"> {
  return {
    question: input.text.trim(),
    projectId: input.project?.id ?? null,
    format: "council",
    ...seatParams(input.seats, "council"),
  };
}

/** A team run with the team given; null while that team has no lead or no builder. */
export function teamRequest(input: {
  text: string;
  project: Project;
  setup: TeamSetup;
}): RpcParams<"teams.create"> | null {
  const options = setupToOptions(input.setup);
  return options === null
    ? null
    : { projectId: input.project.id, goal: input.text.trim(), options };
}
