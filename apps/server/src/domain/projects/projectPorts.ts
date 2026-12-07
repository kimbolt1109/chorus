import type { Preferences, Project, RpcParams, RpcResult } from "@chorus/core";

export interface WorkspaceFilesPort {
  directoryExists(path: string): Promise<boolean>;
  searchFiles(
    rootDir: string,
    query: string,
    limit: number,
  ): Promise<Array<{ path: string; kind: "file" | "dir" }>>;
  readFile(
    rootDir: string,
    relativePath: string,
  ): Promise<{ text: string; truncated: boolean; binary: boolean }>;
}

export interface ProjectServicePort {
  addProject(params: RpcParams<"projects.add">): Promise<Project>;
  updateProject(params: RpcParams<"projects.update">): Project;
  removeProject(params: RpcParams<"projects.remove">): { ok: true };
  listProjects(): Project[];
  resolveCwd(projectId: string | null, threadId?: string): string;
  searchFiles(params: RpcParams<"files.search">): Promise<RpcResult<"files.search">>;
  readFile(params: RpcParams<"files.read">): Promise<RpcResult<"files.read">>;
  getPreferences(): Preferences;
  updatePreferences(params: RpcParams<"preferences.update">): Preferences | Promise<Preferences>;
}
