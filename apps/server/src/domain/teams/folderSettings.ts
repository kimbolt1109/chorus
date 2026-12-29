import { basename } from "node:path";

import type { GivenSettings, TeamRun } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import { changedAgentSettings, readAgentSettings, settingsTouchedSince } from "./agentSettings.js";
import type { TeamPersistence } from "./teamPersistence.js";

const NONE: ReadonlyMap<string, string> = new Map();

interface FreshFolder {
  path: string;
  baseRef: string;
}

/**
 * Tells the agent settings the project itself puts in a run's folders, as a git hook that writes a
 * .env does, from what somebody wrote there later. What each folder was given is kept on the run,
 * so that a restart still knows.
 */
export class FolderSettings {
  constructor(
    private readonly git: WorkspaceGit,
    private readonly runs: Pick<TeamPersistence, "getRun" | "updateRun">,
    /** Whether an agent of the run that can have programs at work has its CLI open. */
    private readonly isAnyoneAtWork: (runId: string) => boolean,
  ) {}

  /**
   * Has `make` make a folder, or answer null when it is there already, and notes the settings in it
   * before anything runs there. All of them are the project's on the commit the run started from,
   * while no agent of the run is at work. One that is can have a program write there at any time, and
   * on any other commit a hook can have made them from what an agent wrote. Then a file counts only
   * when a folder of the run already got the same one; the first of them is made before any worker
   * opens.
   *
   * What git does not ignore never counts: a worker's commit would take it up, and git merges no such
   * work into a folder that got the file as well.
   */
  async noteFresh<T extends FreshFolder | null>(run: TeamRun, make: () => Promise<T>): Promise<T> {
    const wasQuiet = !this.isAnyoneAtWork(run.id);
    const folder = await make();
    if (folder === null) return folder;
    const { path, baseRef } = folder;
    const found = await readAgentSettings(this.git, path, baseRef, { envFile: true });
    const isQuiet = wasQuiet && !this.isAnyoneAtWork(run.id);
    const hasSome = found.size > 0;
    const areAllOwn = hasSome && isQuiet && (await this.git.headCommit(path)) === run.baseRef;
    const taken = new Set(hasSome ? await this.git.uncommittedPaths(path) : []);
    const known = this.runs.getRun(run.id)?.givenSettings ?? [];
    const own = [...found].filter(
      ([file, digest]) =>
        !taken.has(file) && (areAllOwn || known.some(({ files }) => files[file] === digest)),
    );
    const name = basename(path);
    if (own.length === 0 && !known.some(({ folders }) => folders.includes(name))) return folder;
    this.runs.updateRun(run.id, (current) => ({
      ...current,
      givenSettings: withFolder(current.givenSettings ?? [], name, Object.fromEntries(own)),
    }));
    return folder;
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
