import { z } from "zod";

import { ModelRefSchema } from "../provider/models.js";
import {
  CouncilFormatSchema,
  CouncilSchema,
  CouncilSeatSchema,
  CouncilStatusSchema,
} from "./councilModel.js";

const councilId = z.string().min(1);

export const CouncilVoiceSpecSchema = z.object({
  model: ModelRefSchema,
  /** An optional angle for this voice, for example "security" or "argue against". */
  lens: z.string().trim().max(400).nullable().optional(),
});
export type CouncilVoiceSpec = z.infer<typeof CouncilVoiceSpecSchema>;

/**
 * Starting a council. Seats come from `voices`/`chair`/`thinker`/`verifier` when given, else from
 * the group (`groupId`, or the default group), else from the available models.
 */
export const CouncilStartParamsSchema = z.object({
  question: z.string().trim().min(1).max(20_000),
  context: z.string().max(200_000).nullable().optional(),
  projectId: z.string().min(1).nullable().optional(),
  groupId: z.string().min(1).nullable().optional(),
  format: CouncilFormatSchema.optional(),
  maxVerificationRounds: z.number().int().min(1).max(4).optional(),
  voices: z.array(CouncilVoiceSpecSchema).min(1).max(8).optional(),
  chair: ModelRefSchema.optional(),
  thinker: ModelRefSchema.optional(),
  verifier: ModelRefSchema.optional(),
});
export type CouncilStartParams = z.infer<typeof CouncilStartParamsSchema>;

/** The most councils one page of the list holds. */
export const COUNCIL_PAGE_SIZE = 50;

/** One line of the council list; `councils.get` has the answers and the decision. */
export const CouncilSummarySchema = z.object({
  id: councilId,
  /** At most 200 characters; a longer question ends in "…". */
  question: z.string(),
  format: CouncilFormatSchema,
  status: CouncilStatusSchema,
  seats: z.array(CouncilSeatSchema.pick({ role: true, model: true })),
  createdAt: z.string(),
});
export type CouncilSummary = z.infer<typeof CouncilSummarySchema>;

/** The council RPC methods, as [params, result] schema pairs registered by `protocol/rpc.ts`. */
export const CouncilRpc = {
  "councils.start": [CouncilStartParamsSchema, CouncilSchema],
  /**
   * A caller that sends `limit` or `cursor` gets a page of summaries. Clients up to 0.2.11 send
   * neither and accept whole councils only, so without both the answer is every council, whole.
   */
  "councils.list": [
    z.object({
      projectId: z.string().min(1).nullable().optional(),
      limit: z.number().int().min(1).max(COUNCIL_PAGE_SIZE).optional(),
      /** The `nextCursor` of the page before; the newest councils when left out. */
      cursor: councilId.optional(),
    }),
    z.object({
      /** Newest first. */
      councils: z.array(CouncilSummarySchema),
      /** Null on the last page. A page can hold fewer than `limit` councils before that. */
      nextCursor: z.string().nullable().default(null),
    }),
  ],
  "councils.get": [z.object({ councilId }), z.object({ council: CouncilSchema })],
  "councils.followUp": [
    z.object({ councilId, question: z.string().trim().min(1).max(20_000) }),
    CouncilSchema,
  ],
  "councils.cancel": [z.object({ councilId }), CouncilSchema],
} as const;
