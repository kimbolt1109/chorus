import { z } from "zod";

/** The one heading in the project's instruction file under which Uriel writes facts. */
export const PROJECT_FACTS_HEADING = "Project facts";
/** After this many days a fact is marked, because it may no longer hold. */
export const PROJECT_FACT_MAX_AGE_DAYS = 60;

const projectId = z.string().min(1);

export const ProjectFactSchema = z.object({
  /** The instruction file it stands in. A project can have two, CLAUDE.md and AGENTS.md. */
  file: z.string().min(1),
  /** The fact's lines exactly as they stand in the file. This names it when it is removed. */
  source: z.string().min(1),
  text: z.string(),
  /** The day it was written down, YYYY-MM-DD; null for a line somebody typed without a date. */
  addedOn: z.string().nullable(),
  /** Older than sixty days: the owner should check whether it still holds. */
  isOld: z.boolean(),
});
export type ProjectFact = z.infer<typeof ProjectFactSchema>;

export const ProjectFactListSchema = z.object({ facts: z.array(ProjectFactSchema) });
export type ProjectFactList = z.infer<typeof ProjectFactListSchema>;

export const ProjectFactChangeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("add"), text: z.string() }),
  /** `file` and `source` as the list gave them. */
  z.object({
    type: z.literal("remove"),
    file: z.string().min(1),
    source: z.string().min(1),
  }),
]);
export type ProjectFactChange = z.infer<typeof ProjectFactChangeSchema>;

export const ProjectFactLineSchema = z.object({
  kind: z.enum(["same", "added", "removed"]),
  text: z.string(),
});
export type ProjectFactLine = z.infer<typeof ProjectFactLineSchema>;

/** One change of the instruction file, to be shown to the owner before anything is written. */
export const ProjectFactProposalSchema = z.object({
  file: z.string().min(1),
  /** False when confirming would make the file. */
  fileExists: z.boolean(),
  /** Every line that changes, whole, with the lines around it, which can be cut. */
  lines: z.array(ProjectFactLineSchema).min(1),
  /** The number of the first of these lines in the file. */
  firstLine: z.number().int().positive(),
  /** Something to know about the file, such as a tool that does not read it. */
  note: z.string().nullable(),
  /** Stands for this file as it is now and exactly this change of it. */
  revision: z.string().min(1),
});
export type ProjectFactProposal = z.infer<typeof ProjectFactProposalSchema>;

export const ProjectFactWriteResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("written"), file: z.string().min(1) }),
  /** Nothing was written: what was shown is out of date, and this is what it would be now. */
  z.object({ status: z.literal("changed"), proposal: ProjectFactProposalSchema }),
]);
export type ProjectFactWriteResult = z.infer<typeof ProjectFactWriteResultSchema>;

/** The project fact RPC methods, as [params, result] pairs registered by `protocol/rpc.ts`. */
export const ProjectFactsRpc = {
  "projectFacts.list": [z.object({ projectId }), ProjectFactListSchema],
  /** Works out a change and writes nothing. */
  "projectFacts.propose": [
    z.object({ projectId, change: ProjectFactChangeSchema }),
    ProjectFactProposalSchema,
  ],
  /** Writes the change the owner confirmed, and only that: `revision` is the one they were shown. */
  "projectFacts.apply": [
    z.object({ projectId, change: ProjectFactChangeSchema, revision: z.string().min(1) }),
    ProjectFactWriteResultSchema,
  ],
} as const;
