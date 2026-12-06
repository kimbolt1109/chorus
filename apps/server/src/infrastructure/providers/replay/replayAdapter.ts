import { isAbsolute } from "node:path";

import {
  ProviderError,
  ValidationError,
  type ProviderAdapter,
  type ProviderProfile,
} from "@chorus/core";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

import { BUILTIN_SCENARIOS } from "./builtinScenarios.js";
import { probeStatus, speedFactorOf } from "./replayCatalog.js";
import { replayCapabilities } from "./replayCapabilities.js";
import { replayUsage } from "./replayQuota.js";
import { resolveNativeSession } from "./replaySessionIds.js";
import { ReplaySession } from "./replaySession.js";
import { ScenarioMemories } from "./scenarioMemories.js";
import { parseScenarios, type ReplayScenario, type ScenarioEntry } from "./scenarios.js";

export const DEFAULT_STEP_DELAY_MS = 40;

export interface ReplayAdapterOptions {
  /** Pause per streamed piece, in ms. 0 makes every simulated delay instant. */
  stepDelayMs?: number;
  /** Scenarios tried before the built-ins, in list order. */
  scenarios?: ReplayScenario[];
}

/** Scripted, free, deterministic provider: the full ProviderSession contract with no CLI behind it. */
export function createReplayAdapter(
  profile: ProviderProfile,
  deps: AdapterDeps,
  options: ReplayAdapterOptions = {},
): ProviderAdapter {
  if (profile.kind !== "replay") {
    throw new ValidationError(`profile "${profile.id}" is not a replay profile`);
  }
  const stepDelayMs = options.stepDelayMs ?? DEFAULT_STEP_DELAY_MS;
  if (!Number.isInteger(stepDelayMs) || stepDelayMs < 0) {
    throw new ValidationError("stepDelayMs must be a non-negative integer");
  }
  const entries: ScenarioEntry[] = [
    ...parseScenarios(options.scenarios ?? []),
    ...BUILTIN_SCENARIOS,
  ];
  const memories = new ScenarioMemories();
  return {
    profile,
    capabilities: () => replayCapabilities(),
    probe: async () => probeStatus(profile.id, deps.clock()),
    readQuota: async () => replayUsage(profile.id, deps.clock()),
    open: async (openOptions) => {
      if (openOptions.signal?.aborted === true) {
        throw new ProviderError({
          class: "transport_error",
          message: "Replay session start was aborted before it began",
          retryable: true,
        });
      }
      if (!isAbsolute(openOptions.cwd)) {
        throw new ValidationError("cwd must be an absolute path");
      }
      speedFactorOf(openOptions.model.model);
      const nativeSessionId = resolveNativeSession(openOptions.resume, deps.newId);
      return new ReplaySession({
        profileId: profile.id,
        nativeSessionId,
        capabilities: replayCapabilities(),
        deps,
        stepDelayMs,
        entries,
        memory: memories.open(nativeSessionId, openOptions.resume),
        cwd: openOptions.cwd,
        model: openOptions.model,
        mode: openOptions.mode,
        role: openOptions.systemPromptAppend ?? null,
      });
    },
  };
}
