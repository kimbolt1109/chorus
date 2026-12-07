import type { Preferences, Project, RpcParams, RpcResult } from "@chorus/core";

import type { RpcCallerContext } from "@/domain/auth/authPort.js";

export interface WorkspaceFilesPort {
  directoryExists(path: string): Promise<boolean>;
  searchFiles(
    rootDir: string,
    query: string,
    limit: number,
  ): Promise<Array<{ path: string; kind: "file" | "dir" }>>;
  /** `mtimeMs` is floor-ed so a later write can detect a concurrent change. */
  readFile(
    rootDir: string,
    relativePath: string,
  ): Promise<{ text: string; truncated: boolean; binary: boolean; mtimeMs: number }>;
  /** Sandboxed atomic UTF-8 write; `expectedMtimeMs` turns a stale save into a conflict. */
  writeFile(
    rootDir: string,
    relativePath: string,
    text: string,
    options?: { expectedMtimeMs?: number },
  ): Promise<{ mtimeMs: number }>;
}

export interface ProjectServicePort {
  addProject(params: RpcParams<"projects.add">): Promise<Project>;
  updateProject(params: RpcParams<"projects.update">): Project;
  removeProject(params: RpcParams<"projects.remove">): { ok: true };
  listProjects(): Project[];
  resolveCwd(projectId: string | null, threadId?: string): string;
  searchFiles(params: RpcParams<"files.search">): Promise<RpcResult<"files.search">>;
  readFile(params: RpcParams<"files.read">): Promise<RpcResult<"files.read">>;
  writeFile(
    params: RpcParams<"files.write">,
    caller: RpcCallerContext,
  ): Promise<RpcResult<"files.write">>;
  getPreferences(): Preferences;
  updatePreferences(params: RpcParams<"preferences.update">): Preferences | Promise<Preferences>;
}
