import { z } from "zod";

import { ModelRefSchema } from "../provider/models.js";
import { CouncilFormatSchema, CouncilSchema } from "./councilModel.js";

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

/** The council RPC methods, as [params, result] schema pairs registered by `protocol/rpc.ts`. */
export const CouncilRpc = {
  "councils.start": [CouncilStartParamsSchema, CouncilSchema],
  "councils.list": [
    z.object({ projectId: z.string().min(1).nullable().optional() }),
    z.object({ councils: z.array(CouncilSchema) }),
  ],
  "councils.get": [z.object({ councilId }), z.object({ council: CouncilSchema })],
  "councils.followUp": [
    z.object({ councilId, question: z.string().trim().min(1).max(20_000) }),
    CouncilSchema,
  ],
  "councils.cancel": [z.object({ councilId }), CouncilSchema],
} as const;
