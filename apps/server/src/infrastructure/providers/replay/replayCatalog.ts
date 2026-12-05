import { ValidationError, type ModelInfo, type ProviderStatus } from "@chorus/core";

export const REPLAY_VERSION = "replay-1";

/** replay-slow stretches every simulated delay by this factor. */
const SPEED_FACTORS = new Map<string, number>([
  ["replay-fast", 1],
  ["replay-slow", 4],
]);

export const REPLAY_MODELS: readonly ModelInfo[] = [
  { id: "replay-fast", label: "Replay fast", efforts: [], quotaPool: null },
  { id: "replay-slow", label: "Replay slow (delays x4)", efforts: [], quotaPool: null },
];

/** Delay multiplier for a replay model; throws ValidationError for a model replay does not offer. */
export function speedFactorOf(modelId: string): number {
  const factor = SPEED_FACTORS.get(modelId);
  if (factor === undefined) throw new ValidationError(`replay has no model "${modelId}"`);
  return factor;
}

export function probeStatus(profileId: string, checkedAt: string): ProviderStatus {
  return {
    profileId,
    installed: true,
    version: REPLAY_VERSION,
    signedIn: "yes",
    binaryPath: null,
    models: [...REPLAY_MODELS],
    warnings: [],
    checkedAt,
  };
}
