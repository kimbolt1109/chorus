import { ValidationError, type Effort, type ModelSelection } from "@chorus/core";
import { z } from "zod";

import type { SessionSetup } from "@/infrastructure/providers/acp/acpMessages.js";
import type { Logger } from "@/lib/logger.js";

export type ConfigSlot = "model" | "effort" | "mode";
export type EffortPolicy = "fallback" | "exact";

interface SelectOption {
  value: string;
  name: string;
}

export interface ConfigSelect {
  /** The configId for session/set_config_option; unused for the legacy set_model / set_mode. */
  id: string;
  via: "option" | "legacy";
  current: string;
  options: SelectOption[];
}

/** One internal view of an agent's model, effort and mode choices (ACP configOptions by category). */
export interface SessionConfig {
  model: ConfigSelect | null;
  effort: ConfigSelect | null;
  mode: ConfigSelect | null;
}

/** What Chorus wants the session to run; re-applied after every new, resume, load and fork. */
export interface DesiredSelection {
  model: ModelSelection;
  /** Candidate session-mode ids in order of preference; null leaves the agent's mode alone. */
  sessionModes: string[] | null;
}

interface ConfigCall {
  slot: ConfigSlot;
  value: string;
  method: "session/set_config_option" | "session/set_model" | "session/set_mode";
  params: Record<string, unknown>;
}

const SlotByCategory: Record<string, ConfigSlot> = {
  model: "model",
  thought_level: "effort",
  mode: "mode",
};
const SlotById: Record<string, ConfigSlot> = {
  model: "model",
  thought_level: "effort",
  effort: "effort",
  mode: "mode",
};
const EFFORT_SUFFIX = /^(.+)-(low|medium|high|xhigh)$/;
const EFFORT_FALLBACKS: Record<Effort, readonly string[]> = {
  none: ["none"],
  minimal: ["minimal"],
  low: ["low"],
  medium: ["medium"],
  high: ["high"],
  xhigh: ["xhigh", "high"],
  max: ["max", "xhigh", "high"],
  thinking: ["thinking"],
};
const MODEL_LIST_LIMIT = 20;

const OptionEntrySchema = z.looseObject({
  value: z.string(),
  name: z.string().optional(),
});
const GroupEntrySchema = z.looseObject({ options: z.array(z.unknown()) });
const ConfigOptionSchema = z.looseObject({
  id: z.string(),
  category: z.string().optional(),
  currentValue: z.string(),
  options: z.array(z.unknown()),
});

export const EMPTY_CONFIG: SessionConfig = { model: null, effort: null, mode: null };

export function parseSessionConfig(setup: SessionSetup): SessionConfig {
  const fromOptions = readConfigOptions(setup.configOptions ?? []);
  return {
    model: fromOptions.model ?? legacyModels(setup),
    effort: fromOptions.effort,
    mode: fromOptions.mode ?? legacyModes(setup),
  };
}

/** Updates the reported slots. An exact-effort agent's catalogue may drop the effort control. */
export function mergeConfigOptions(
  config: SessionConfig,
  rawOptions: unknown[],
  effortPolicy: EffortPolicy = "fallback",
): SessionConfig {
  const fromOptions = readConfigOptions(rawOptions);
  return {
    model: fromOptions.model ?? config.model,
    effort: effortPolicy === "exact" ? fromOptions.effort : (fromOptions.effort ?? config.effort),
    mode: fromOptions.mode ?? config.mode,
  };
}

/** Records a legacy set_model / set_mode, which answers with an empty result. */
export function withCurrent(config: SessionConfig, slot: ConfigSlot, value: string): SessionConfig {
  const select = config[slot];
  return select === null ? config : { ...config, [slot]: { ...select, current: value } };
}

/**
 * The next call that moves the session towards `desired`, or null when it already matches.
 * Model first (the effort choices depend on it), then effort, then mode. A slot named in `resend`
 * is sent even when the agent already reports the wanted value. Throws ValidationError when the
 * requested model or mode does not exist, or the exact effort is unavailable.
 */
export function nextConfigCall(
  config: SessionConfig,
  desired: DesiredSelection,
  log: Logger,
  resend: ReadonlySet<ConfigSlot> = NO_SLOTS,
  effortPolicy: EffortPolicy = "fallback",
): ConfigCall | null {
  const model = resolveModel(config.model, desired.model.model);
  if (
    config.model !== null &&
    model !== null &&
    (model.value !== config.model.current || resend.has("model"))
  ) {
    return buildCall("model", config.model, model.value);
  }
  const requestedEffort = desired.model.effort ?? model?.effort;
  const effort =
    effortPolicy === "exact"
      ? chooseExactEffort(config.effort, requestedEffort, desired.model.model)
      : chooseEffort(config.effort, requestedEffort, log);
  if (config.effort !== null && effort !== null && effort !== config.effort.current) {
    return buildCall("effort", config.effort, effort);
  }
  const mode = chooseMode(config.mode, desired.sessionModes, log);
  if (
    config.mode !== null &&
    mode !== null &&
    (mode !== config.mode.current || resend.has("mode"))
  ) {
    return buildCall("mode", config.mode, mode);
  }
  return null;
}

const NO_SLOTS: ReadonlySet<ConfigSlot> = new Set();

/**
 * Throws ValidationError when `desired` names a model or modes the agent does not offer, without
 * sending anything; lets a bad selection be refused before it is stored.
 */
export function validateSelection(config: SessionConfig, desired: DesiredSelection): void {
  resolveModel(config.model, desired.model.model);
  modeChoice(config.mode, desired.sessionModes);
}

/** Maps a model id to an option value; a legacy id with an effort suffix is split in two. */
export function resolveModel(
  select: ConfigSelect | null,
  requested: string,
): { value: string; effort?: Effort } | null {
  if (select === null) return null;
  if (requested === select.current) return { value: requested };
  if (select.options.some((option) => option.value === requested)) return { value: requested };
  const match = EFFORT_SUFFIX.exec(requested);
  const family = match?.[1];
  const level = match?.[2];
  if (family !== undefined && level !== undefined) {
    if (select.options.some((option) => option.value === family)) {
      return { value: family, effort: level as Effort };
    }
  }
  const offered = select.options.slice(0, MODEL_LIST_LIMIT).map((option) => option.value);
  throw new ValidationError(
    `model "${requested}" is not offered by this agent (offered: ${offered.join(", ")})`,
  );
}

function chooseEffort(
  select: ConfigSelect | null,
  requested: Effort | undefined,
  log: Logger,
): string | null {
  if (select === null || requested === undefined) return null;
  const offered = new Set(select.options.map((option) => option.value));
  const pick = EFFORT_FALLBACKS[requested].find((candidate) => offered.has(candidate));
  if (pick === undefined) {
    log.warn("the agent does not offer the requested effort; leaving it unchanged", { requested });
    return null;
  }
  return pick;
}

function chooseExactEffort(
  select: ConfigSelect | null,
  requested: Effort | undefined,
  model: string,
): string | null {
  const value = requested ?? "default";
  if (select?.options.some((option) => option.value === value)) return value;
  if (requested === undefined) return null;
  throw new ValidationError(`effort "${requested}" is not offered for model "${model}"`);
}

function chooseMode(
  select: ConfigSelect | null,
  candidates: string[] | null,
  log: Logger,
): string | null {
  if (candidates === null || candidates.length === 0) return null;
  if (select === null) {
    log.warn("the agent has no mode setting; the requested mode is left to the agent", {
      candidates,
    });
    return null;
  }
  const choice = modeChoice(select, candidates);
  if (choice !== null && choice.index > 0) {
    log.warn("the preferred session mode is missing; using a fallback", { pick: choice.pick });
  }
  return choice === null ? null : choice.pick;
}

/** The first candidate the agent offers; throws when it offers none. Null when there is nothing to pick. */
function modeChoice(
  select: ConfigSelect | null,
  candidates: string[] | null,
): { pick: string; index: number } | null {
  if (select === null || candidates === null || candidates.length === 0) return null;
  const offered = new Set(select.options.map((option) => option.value));
  const index = candidates.findIndex((candidate) => offered.has(candidate));
  const pick = index < 0 ? undefined : candidates[index];
  if (pick === undefined) {
    throw new ValidationError(`the agent offers none of the modes ${candidates.join(", ")}`);
  }
  return { pick, index };
}

function buildCall(slot: ConfigSlot, select: ConfigSelect, value: string): ConfigCall {
  if (select.via === "option") {
    return {
      slot,
      value,
      method: "session/set_config_option",
      params: { configId: select.id, value },
    };
  }
  return slot === "mode"
    ? { slot, value, method: "session/set_mode", params: { modeId: value } }
    : { slot, value, method: "session/set_model", params: { modelId: value } };
}

function readConfigOptions(raw: unknown[]): SessionConfig {
  const config: SessionConfig = { model: null, effort: null, mode: null };
  for (const entry of raw) {
    const parsed = ConfigOptionSchema.safeParse(entry);
    if (!parsed.success) continue;
    const option = parsed.data;
    const slot = slotOf(option.category, option.id);
    if (slot === undefined || config[slot] !== null) continue;
    config[slot] = {
      id: option.id,
      via: "option",
      current: option.currentValue,
      options: flattenOptions(option.options),
    };
  }
  return config;
}

function slotOf(category: string | undefined, id: string): ConfigSlot | undefined {
  if (category !== undefined) {
    const byCategory = SlotByCategory[category];
    if (byCategory !== undefined) return byCategory;
  }
  return category === undefined ? SlotById[id] : undefined;
}

function flattenOptions(raw: unknown[]): SelectOption[] {
  const options: SelectOption[] = [];
  for (const entry of raw) {
    const group = GroupEntrySchema.safeParse(entry);
    if (group.success) {
      options.push(...flattenOptions(group.data.options));
      continue;
    }
    const option = OptionEntrySchema.safeParse(entry);
    if (option.success) {
      options.push({ value: option.data.value, name: option.data.name ?? option.data.value });
    }
  }
  return options;
}

function legacyModels(setup: SessionSetup): ConfigSelect | null {
  if (setup.models === undefined) return null;
  return {
    id: "model",
    via: "legacy",
    current: setup.models.currentModelId,
    options: setup.models.availableModels.map((model) => ({
      value: model.modelId,
      name: model.name ?? model.modelId,
    })),
  };
}

function legacyModes(setup: SessionSetup): ConfigSelect | null {
  if (setup.modes === undefined) return null;
  return {
    id: "mode",
    via: "legacy",
    current: setup.modes.currentModeId,
    options: setup.modes.availableModes.map((mode) => ({
      value: mode.id,
      name: mode.name ?? mode.id,
    })),
  };
}
