import { basename } from "node:path";

import type { GivenSettings, TeamRun } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import { changedAgentSettings, readAgentSettings, settingsTouchedSince } from "./agentSettings.js";
import type { TeamPersistence } from "./teamPersistence.js";

const NONE: ReadonlyMap<string, string> = new Map();

/**
 * Tells the agent settings the project itself puts in a run's folders, as a git hook that writes a
 * .env does, from what somebody wrote there later. What each folder was given is kept on the run,
 * so that a restart still knows.
 */
export class FolderSettings {
  constructor(
    private readonly git: WorkspaceGit,
    private readonly runs: Pick<TeamPersistence, "getRun" | "updateRun">,
  ) {}

  /**
   * Notes the settings in a folder. Call it as soon as git has made the folder, before anything runs
   * in it. On the commit the run started from, all of them are the project's. On any other commit a
   * hook can have made them from what an agent wrote, so there a file counts only when a folder of
   * the run already got the same one.
   */
  async noteFresh(run: TeamRun, folder: { path: string; baseRef: string }): Promise<void> {
    const { path, baseRef } = folder;
    const found = await readAgentSettings(this.git, path, baseRef, { envFile: true });
    const isAtStart = found.size > 0 && (await this.git.headCommit(path)) === run.baseRef;
    const known = this.runs.getRun(run.id)?.givenSettings ?? [];
    const own = [...found].filter(
      ([file, digest]) => isAtStart || known.some(({ files }) => files[file] === digest),
    );
    const name = basename(path);
    if (own.length === 0 && !known.some(({ folders }) => folders.includes(name))) return;
    this.runs.updateRun(run.id, (current) => ({
      ...current,
      givenSettings: withFolder(current.givenSettings ?? [], name, Object.fromEntries(own)),
    }));
  }

  /** The settings the folder was given, each with a digest of what was in it. */
  given(runId: string, path: string): ReadonlyMap<string, string> {
    const name = basename(path);
    const record = this.runs.getRun(runId)?.givenSettings?.find(({ folders }) => {
      return folders.includes(name);
    });
    return record === undefined ? NONE : new Map(Object.entries(record.files));
  }

  /**
   * The settings files in the folder that differ from its `baseRef`, but for those that are still as
   * the project gave them. `envFile` adds the project .env, which only some CLIs load.
   */
  changed(
    runId: string | null,
    { path, baseRef }: { path: string; baseRef: string },
    envFile: boolean,
  ): Promise<string[]> {
    const given = runId === null ? NONE : this.given(runId, path);
    if (given.size === 0) return changedAgentSettings(this.git, path, baseRef, { envFile });
    return settingsTouchedSince(this.git, path, baseRef, given, { envFile });
  }
}

/** Folders that got the same files share a record. One no folder has any more still says what is known. */
function withFolder(
  known: readonly GivenSettings[],
  folder: string,
  files: Record<string, string>,
): GivenSettings[] {
  const records = known.map((record) => ({
    ...record,
    folders: record.folders.filter((name) => name !== folder),
  }));
  if (Object.keys(files).length === 0) return records;
  const same = records.find((record) => isSame(record.files, files));
  if (same === undefined) return [...records, { folders: [folder], files }];
  same.folders.push(folder);
  return records;
}

function isSame(one: Record<string, string>, other: Record<string, string>): boolean {
  const files = Object.keys(one);
  return (
    files.length === Object.keys(other).length && files.every((file) => one[file] === other[file])
  );
}
