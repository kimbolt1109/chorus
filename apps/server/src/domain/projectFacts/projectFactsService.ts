import { createHash } from "node:crypto";

import {
  ConflictError,
  NotFoundError,
  PROJECT_FACT_MAX_AGE_DAYS,
  ValidationError,
  type Project,
  type ProjectFactChange,
  type ProjectFactList,
  type ProjectFactProposal,
  type ProjectFactWriteResult,
  type RpcParams,
} from "@chorus/core";

import { screenFact } from "./factScreen.js";
import { addFact, hasLine, readFacts, removeFact, type FileEdit } from "./factsSection.js";
import { encodeText } from "./fileText.js";
import { chooseInstructionFile, type ChosenFile } from "./instructionFile.js";
import type { InstructionFilesPort, ProjectFactsPort, ProjectLookup } from "./projectFactsPorts.js";

const DAY_MS = 24 * 60 * 60_000;

export interface ProjectFactsServiceDeps {
  readonly projects: ProjectLookup;
  readonly files: InstructionFilesPort;
  readonly now?: () => Date;
}

interface PlannedChange {
  readonly file: ChosenFile;
  readonly after: Uint8Array;
  readonly proposal: ProjectFactProposal;
}

/**
 * Keeps short facts in the project's own instruction file, for every CLI to read. A change is worked
 * out, shown to the owner and written only with the revision they confirmed, which stands for the
 * bytes before and after: whatever else changed meanwhile, nothing is written that was not shown.
 */
export class ProjectFactsService implements ProjectFactsPort {
  private readonly now: () => Date;
  private lastWrite: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ProjectFactsServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async list({ projectId }: RpcParams<"projectFacts.list">): Promise<ProjectFactList> {
    const file = await this.chooseFile(this.project(projectId));
    if (file.bytes === null) return { file: null, facts: [] };
    const today = Date.parse(dayOf(this.now()));
    return {
      file: file.name,
      facts: readFacts(file.text).map((fact) => ({
        ...fact,
        isOld:
          fact.addedOn !== null &&
          today - Date.parse(fact.addedOn) > PROJECT_FACT_MAX_AGE_DAYS * DAY_MS,
      })),
    };
  }

  async propose({
    projectId,
    change,
  }: RpcParams<"projectFacts.propose">): Promise<ProjectFactProposal> {
    return (await this.plan(this.project(projectId), change)).proposal;
  }

  apply(params: RpcParams<"projectFacts.apply">): Promise<ProjectFactWriteResult> {
    const written = this.lastWrite.then(() => this.write(params));
    this.lastWrite = written.catch(() => undefined);
    return written;
  }

  private async write({
    projectId,
    change,
    revision,
  }: RpcParams<"projectFacts.apply">): Promise<ProjectFactWriteResult> {
    const project = this.project(projectId);
    const { file, after, proposal } = await this.plan(project, change);
    if (proposal.revision !== revision) return { status: "changed", proposal };
    const isWritten = await this.deps.files.replace(project.path, file.key, {
      before: file.bytes,
      after,
    });
    return isWritten
      ? { status: "written", file: file.name }
      : { status: "changed", proposal: (await this.plan(project, change)).proposal };
  }

  private async plan(project: Project, change: ProjectFactChange): Promise<PlannedChange> {
    const file = await this.chooseFile(project);
    const edit =
      change.type === "add"
        ? this.add(file, screenFact(change.text, project))
        : this.remove(file, change.source);
    const after = encodeText({ text: edit.text, encoding: file.encoding });
    return {
      file,
      after,
      proposal: {
        file: file.name,
        fileExists: file.bytes !== null,
        lines: edit.lines,
        firstLine: edit.firstLine,
        note: change.type === "add" ? file.note : null,
        revision: revisionOf(file, after),
      },
    };
  }

  private add(file: ChosenFile, fact: string): FileEdit {
    if (hasLine(file.text, fact)) throw new ConflictError(`${file.name} already says this.`);
    const edit = addFact(file.text, `${fact} (${dayOf(this.now())})`);
    if (edit === null) {
      throw new ValidationError(
        `${file.name} has a code block or comment that is never closed, and agents would read the line as part of it. Close it first.`,
      );
    }
    return edit;
  }

  private remove(file: ChosenFile, source: string): FileEdit {
    const edit = removeFact(file.text, source);
    if (edit === null) throw new ConflictError(`This fact is no longer in ${file.name}.`);
    return edit;
  }

  private async chooseFile({ path }: Project): Promise<ChosenFile> {
    const [agents, claude] = await Promise.all([
      this.deps.files.read(path, "AGENTS.md"),
      this.deps.files.read(path, "CLAUDE.md"),
    ]);
    return chooseInstructionFile(agents, claude);
  }

  private project(id: string): Project {
    const project = this.deps.projects.getProject(id);
    if (project === null) throw new NotFoundError("Project", id);
    return project;
  }
}

/** The day on this computer's calendar, which is the one the owner goes by. */
function dayOf(date: Date): string {
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function revisionOf(file: ChosenFile, after: Uint8Array): string {
  const digest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
  const before = file.bytes === null ? "none" : digest(file.bytes);
  return createHash("sha256")
    .update(JSON.stringify([file.name, before, digest(after)]))
    .digest("hex");
}
