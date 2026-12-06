import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  mergeConfigOptions,
  nextConfigCall,
  parseSessionConfig,
  resolveModel,
  validateSelection,
  withCurrent,
  type ConfigSelect,
  type DesiredSelection,
} from "@/infrastructure/providers/acp/acpConfig.js";
import { SessionSetupSchema } from "@/infrastructure/providers/acp/acpMessages.js";
import { recordingLogger } from "@tests/support/loggers.js";

const AGY_OPTIONS = [
  {
    id: "model",
    category: "model",
    type: "select",
    currentValue: "gemini-4-neon",
    options: [
      { value: "gemini-4-neon" },
      { value: "gemini-4-carbon" },
      { value: "claude-sonnet-5-5" },
    ],
  },
  {
    id: "thought_level",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }],
  },
  {
    id: "mode",
    category: "mode",
    type: "select",
    currentValue: "default",
    options: [
      { value: "default", name: "Default" },
      { value: "accept-edits" },
      { value: "auto" },
      { value: "plan" },
    ],
  },
];

const OPENCODE_OPTIONS = [
  { id: "model", category: "model", currentValue: "p/m1", options: [{ value: "p/m1" }] },
  {
    id: "effort",
    category: "thought_level",
    currentValue: "default",
    options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "default" }],
  },
  {
    id: "mode",
    category: "mode",
    currentValue: "build",
    options: [{ value: "build" }, { value: "plan" }],
  },
];

function setup(raw: Record<string, unknown>) {
  return SessionSetupSchema.parse(raw);
}

const agy = () => parseSessionConfig(setup({ configOptions: AGY_OPTIONS }));
const quiet = () => recordingLogger();

describe("parseSessionConfig", () => {
  it("splits configOptions into model, effort and mode by category", () => {
    const config = agy();
    expect(config.model).toMatchObject({ id: "model", via: "option", current: "gemini-4-neon" });
    expect(config.effort).toMatchObject({ id: "thought_level", current: "high" });
    expect(config.mode?.options.map((option) => option.value)).toEqual([
      "default",
      "accept-edits",
      "auto",
      "plan",
    ]);
  });

  it("finds opencode's effort option by its category, not its id", () => {
    expect(parseSessionConfig(setup({ configOptions: OPENCODE_OPTIONS })).effort).toMatchObject({
      id: "effort",
      current: "default",
    });
  });

  it("falls back to the models and modes blocks and drives them with the legacy calls", () => {
    const config = parseSessionConfig(
      setup({
        models: { currentModelId: "m-high", availableModels: [{ modelId: "m-high", name: "M" }] },
        modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "plan" }] },
      }),
    );
    expect(config.model).toMatchObject({ via: "legacy", current: "m-high" });
    expect(config.mode).toMatchObject({ via: "legacy", current: "default" });
    expect(config.effort).toBeNull();
  });

  it("flattens grouped options and skips options it cannot read", () => {
    const config = parseSessionConfig(
      setup({
        configOptions: [
          {
            id: "model",
            category: "model",
            currentValue: "a",
            options: [{ group: "G", options: [{ value: "a" }, { value: "b", name: "B" }] }, 42],
          },
          { nonsense: true },
        ],
      }),
    );
    expect(config.model?.options).toEqual([
      { value: "a", name: "a" },
      { value: "b", name: "B" },
    ]);
  });

  it("identifies an uncategorised option by its id and ignores an unknown category", () => {
    const config = parseSessionConfig(
      setup({
        configOptions: [
          { id: "mode", currentValue: "x", options: [{ value: "x" }] },
          { id: "model", category: "other", currentValue: "y", options: [{ value: "y" }] },
        ],
      }),
    );
    expect(config.mode?.current).toBe("x");
    expect(config.model).toBeNull();
  });
});

describe("mergeConfigOptions and withCurrent", () => {
  it("replaces only the slots a set_config_option answer carries", () => {
    const merged = mergeConfigOptions(agy(), [
      {
        id: "model",
        category: "model",
        currentValue: "gemini-4-carbon",
        options: [{ value: "gemini-4-carbon" }],
      },
    ]);
    expect(merged.model?.current).toBe("gemini-4-carbon");
    expect(merged.effort?.current).toBe("high");
  });

  it("records a legacy change on the matching slot and ignores a missing one", () => {
    expect(withCurrent(agy(), "effort", "low").effort?.current).toBe("low");
    expect(withCurrent({ model: null, effort: null, mode: null }, "model", "x").model).toBeNull();
  });
});

describe("resolveModel", () => {
  const select = (): ConfigSelect => ({
    id: "model",
    via: "option",
    current: "gemini-4-neon",
    options: [
      { value: "gemini-4-neon", name: "Neon" },
      { value: "claude-sonnet-5-5", name: "Sonnet" },
    ],
  });

  it("accepts an offered model as it is", () => {
    expect(resolveModel(select(), "claude-sonnet-5-5")).toEqual({ value: "claude-sonnet-5-5" });
  });

  it("accepts the model the agent reports running even when its list omits it", () => {
    const running = { ...select(), current: "provider/custom" };
    expect(resolveModel(running, "provider/custom")).toEqual({ value: "provider/custom" });
  });

  it("splits a legacy id with the effort baked in into family and effort", () => {
    expect(resolveModel(select(), "claude-sonnet-5-5-low")).toEqual({
      value: "claude-sonnet-5-5",
      effort: "low",
    });
  });

  it("rejects an unknown model and names what the agent offers", () => {
    expect(() => resolveModel(select(), "no-such-model")).toThrow(ValidationError);
    expect(() => resolveModel(select(), "no-such-model")).toThrow(
      /gemini-4-neon, claude-sonnet-5-5/,
    );
  });

  it("has nothing to resolve when the agent has no model setting", () => {
    expect(resolveModel(null, "anything")).toBeNull();
  });
});

describe("validateSelection", () => {
  const desired = (overrides: Partial<DesiredSelection> = {}): DesiredSelection => ({
    model: { model: "claude-sonnet-5-5", effort: "low" },
    sessionModes: ["default"],
    ...overrides,
  });

  it("accepts a selection the agent offers, without logging or sending anything", () => {
    expect(() => validateSelection(agy(), desired())).not.toThrow();
  });

  it("rejects a model the agent does not offer", () => {
    expect(() => validateSelection(agy(), desired({ model: { model: "typo" } }))).toThrow(
      ValidationError,
    );
  });

  it("rejects modes the agent offers none of, and accepts a list with one it offers", () => {
    expect(() => validateSelection(agy(), desired({ sessionModes: ["yolo"] }))).toThrow(
      /offers none of the modes yolo/,
    );
    expect(() =>
      validateSelection(agy(), desired({ sessionModes: ["yolo", "plan"] })),
    ).not.toThrow();
  });

  it("has nothing to check when the agent has no such setting or the mode is left alone", () => {
    const bare = { model: null, effort: null, mode: null };
    expect(() =>
      validateSelection(bare, desired({ model: { model: "typo" }, sessionModes: ["yolo"] })),
    ).not.toThrow();
    expect(() => validateSelection(agy(), desired({ sessionModes: null }))).not.toThrow();
  });
});

describe("nextConfigCall", () => {
  const desired = (overrides: Partial<DesiredSelection> = {}): DesiredSelection => ({
    model: { model: "claude-sonnet-5-5", effort: "low" },
    sessionModes: ["default"],
    ...overrides,
  });

  it("changes the model first, then the effort, then the mode", () => {
    let config = agy();
    const calls = [];
    for (let step = 0; step < 4; step += 1) {
      const call = nextConfigCall(config, desired({ sessionModes: ["plan"] }), quiet().logger);
      if (call === null) break;
      calls.push(call);
      config = withCurrent(config, call.slot, call.value);
    }
    expect(calls.map((call) => [call.slot, call.value])).toEqual([
      ["model", "claude-sonnet-5-5"],
      ["effort", "low"],
      ["mode", "plan"],
    ]);
    expect(calls[0]).toMatchObject({
      method: "session/set_config_option",
      params: { configId: "model", value: "claude-sonnet-5-5" },
    });
  });

  it("is done when the session already matches", () => {
    const config = withCurrent(withCurrent(agy(), "model", "claude-sonnet-5-5"), "effort", "low");
    expect(nextConfigCall(config, desired(), quiet().logger)).toBeNull();
  });

  it("takes the effort from a legacy model id that has one baked in", () => {
    const config = agy();
    const call = nextConfigCall(
      withCurrent(config, "model", "claude-sonnet-5-5"),
      desired({ model: { model: "claude-sonnet-5-5-medium" } }),
      quiet().logger,
    );
    expect(call).toMatchObject({ slot: "effort", value: "medium" });
  });

  it("uses the nearest lower effort when the agent lacks xhigh and warns when it has none", () => {
    const noExtra = mergeConfigOptions(agy(), [
      {
        id: "thought_level",
        category: "thought_level",
        currentValue: "low",
        options: [{ value: "low" }, { value: "high" }],
      },
    ]);
    const sonnet = withCurrent(noExtra, "model", "claude-sonnet-5-5");
    expect(
      nextConfigCall(
        sonnet,
        desired({ model: { model: "claude-sonnet-5-5", effort: "max" } }),
        quiet().logger,
      ),
    ).toMatchObject({ slot: "effort", value: "high" });

    const log = quiet();
    const medium = desired({ model: { model: "claude-sonnet-5-5", effort: "medium" } });
    expect(nextConfigCall(sonnet, medium, log.logger)).toBeNull();
    expect(log.entries.map((entry) => entry.level)).toEqual(["warn"]);
  });

  it("falls back to the next candidate mode and says so", () => {
    const log = quiet();
    const withoutAuto = mergeConfigOptions(agy(), [
      {
        id: "mode",
        category: "mode",
        currentValue: "plan",
        options: [{ value: "default" }, { value: "plan" }],
      },
    ]);
    const call = nextConfigCall(
      withCurrent(withoutAuto, "model", "claude-sonnet-5-5"),
      desired({ model: { model: "claude-sonnet-5-5" }, sessionModes: ["auto", "default"] }),
      log.logger,
    );
    expect(call).toMatchObject({ slot: "mode", value: "default" });
    expect(log.entries[0]?.level).toBe("warn");
  });

  it("rejects a mode the agent offers none of", () => {
    expect(() =>
      nextConfigCall(
        withCurrent(agy(), "model", "claude-sonnet-5-5"),
        desired({ model: { model: "claude-sonnet-5-5" }, sessionModes: ["yolo"] }),
        quiet().logger,
      ),
    ).toThrow(ValidationError);
  });

  it("leaves the agent's mode alone when none is requested", () => {
    expect(
      nextConfigCall(
        withCurrent(withCurrent(agy(), "model", "claude-sonnet-5-5"), "effort", "low"),
        desired({ sessionModes: null }),
        quiet().logger,
      ),
    ).toBeNull();
  });

  it("uses set_model and set_mode when the agent only has the legacy blocks", () => {
    const config = parseSessionConfig(
      setup({
        models: {
          currentModelId: "a",
          availableModels: [{ modelId: "a" }, { modelId: "b" }],
        },
        modes: { currentModeId: "build", availableModes: [{ id: "build" }, { id: "plan" }] },
      }),
    );
    const first = nextConfigCall(
      config,
      desired({ model: { model: "b" }, sessionModes: ["plan"] }),
      quiet().logger,
    );
    expect(first).toEqual({
      slot: "model",
      value: "b",
      method: "session/set_model",
      params: { modelId: "b" },
    });
    const second = nextConfigCall(
      withCurrent(config, "model", "b"),
      desired({ model: { model: "b" }, sessionModes: ["plan"] }),
      quiet().logger,
    );
    expect(second).toMatchObject({ method: "session/set_mode", params: { modeId: "plan" } });
  });
});
