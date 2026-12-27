import type {
  Project,
  ProjectFactList,
  ProjectFactProposal,
  ProjectFactWriteResult,
  RpcParams,
} from "@chorus/core";

/** The rules files that the CLIs read by themselves, at the top of a project. */
export type InstructionFileName = "AGENTS.md" | "CLAUDE.md";

export type InstructionFile =
  | { readonly state: "missing" }
  /** `name` is spelled as the folder has it. */
  | { readonly state: "found"; readonly name: string; readonly bytes: Uint8Array }
  /** Not a plain file of this folder, or too large: Uriel neither reads nor writes it. */
  | { readonly state: "refused"; readonly reason: string };

export interface InstructionFilesPort {
  read(folder: string, name: InstructionFileName): Promise<InstructionFile>;
  /**
   * Puts `after` in place of the file in one step. False, with nothing written, when the file is no
   * longer `before`; null stands for no file.
   */
  replace(
    folder: string,
    name: InstructionFileName,
    change: { readonly before: Uint8Array | null; readonly after: Uint8Array },
  ): Promise<boolean>;
}

export interface ProjectLookup {
  getProject(id: string): Project | null;
}

/** What the API can do with the facts in a project's own instruction file. */
export interface ProjectFactsPort {
  list(params: RpcParams<"projectFacts.list">): Promise<ProjectFactList>;
  propose(params: RpcParams<"projectFacts.propose">): Promise<ProjectFactProposal>;
  apply(params: RpcParams<"projectFacts.apply">): Promise<ProjectFactWriteResult>;
}
