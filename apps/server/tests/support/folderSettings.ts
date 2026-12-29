import type { TeamRun } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { FolderSettings } from "@/domain/teams/folderSettings.js";

import { aTeamRun } from "./entities.js";

/** The settings the folders of one run were given, kept on that run in memory. */
export function folderSettingsFor(git: WorkspaceGit, run: TeamRun = aTeamRun()): FolderSettings {
  let kept = run;
  return new FolderSettings(
    git,
    {
      getRun: () => kept,
      updateRun: (_id, mutate) => (kept = mutate(kept)),
    },
    () => false,
  );
}
