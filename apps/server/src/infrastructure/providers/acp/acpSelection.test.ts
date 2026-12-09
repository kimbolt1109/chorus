import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { parseSessionConfig, withCurrent } from "@/infrastructure/providers/acp/acpConfig.js";
import type { ModeMapping } from "@/infrastructure/providers/acp/acpFlavor.js";
import { SessionSetupSchema } from "@/infrastructure/providers/acp/acpMessages.js";
import { SelectionKeeper, applySelection } from "@/infrastructure/providers/acp/acpSelection.js";
import { recordingLogger } from "@tests/support/loggers.js";

interface Slots {
  model: string;
  effort: string;
  mode: string;
}

const START: Slots = { model: "gemini-4-neon", effort: "high", mode: "default" };
const MODELS = ["gemini-4-neon", "gemini-4-carbon", "claude-sonnet-5-5"];
const DEFAULT_MAPPING: ModeMapping = { level: "strict", sessionModes: ["default"] };

function configOptions(current: Slots) {
  return [
    {
      id: "model",
      category: "model",
      currentValue: current.model,
      options: MODELS.map((value) => ({ value })),
    },
    {
      id: "thought_level",
      category: "thought_level",
      currentValue: current.effort,
      options: [{ value: "low" }, { value: "high" }],
    },
    {
      id: "mode",
      category: "mode",
      currentValue: current.mode,
      options: [{ value: "default" }, { value: "plan" }],
    },
  ];
}

function startingConfig(current: Slots = START) {
  return parseSessionConfig(SessionSetupSchema.parse({ configOptions: configOptions(current) }));
}

interface Call {
  configId: string;
  value: string;
}

interface Gate {
  promise: Promise<void>;
  open: () => void;
  fail: (error: Error) => void;
}

function gate(): Gate {
  let open: () => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  promise.catch(() => undefined);
  return { promise, open, fail };
}

/** An agent that applies set_config_option calls; `hold` can keep a call open or make it fail. */
function agent(options: { hold?: (call: Call) => Promise<void> } = {}) {
  const state = { ...START };
  const calls: Call[] = [];
  const entered = gate();
  const call = async (method: string, params: unknown): Promise<unknown> => {
    if (method !== "session/set_config_option") throw new Error(`unexpected ${method}`);
    const { configId, value } = params as Call;
    const entry = { configId, value };
    calls.push(entry);
    entered.open();
    await options.hold?.(entry);
    const slot = configId === "thought_level" ? "effort" : (configId as "model" | "mode");
    state[slot] = value;
    return { configOptions: configOptions(state) };
  };
  return { call, calls, state, entered: entered.promise };
}

function keeper(
  overrides: { mapping?: ModeMapping; dirty?: boolean; confirm?: boolean } = {},
): SelectionKeeper {
  const mapping = overrides.mapping ?? DEFAULT_MAPPING;
  return new SelectionKeeper(
    startingConfig(),
    { model: { model: "gemini-4-neon", effort: "high" }, sessionModes: mapping.sessionModes },
    mapping,
    overrides.dirty ?? false,
    overrides.confirm ?? false,
  );
}

const { logger } = recordingLogger();

describe("SelectionKeeper.selectModel", () => {
  it("refuses a model the agent does not offer and keeps the selection it had", async () => {
    const selection = keeper();
    const fake = agent();
    expect(() => selection.selectModel({ model: "typo" })).toThrow(ValidationError);

    await selection.apply(fake.call, "s1", logger);
    expect(fake.calls).toEqual([]);
  });

  it("lets the next valid change through after a refused one", async () => {
    const selection = keeper();
    const fake = agent();
    expect(() => selection.selectModel({ model: "typo" })).toThrow(ValidationError);
    selection.selectModel({ model: "gemini-4-carbon", effort: "high" });
    await selection.apply(fake.call, "s1", logger);
    expect(fake.calls).toEqual([{ configId: "model", value: "gemini-4-carbon" }]);
    expect(selection.config.model?.current).toBe("gemini-4-carbon");
  });

  it("sends nothing until apply, and nothing when the selection already matches", async () => {
    const selection = keeper();
    const fake = agent();
    selection.selectModel({ model: "gemini-4-neon", effort: "high" });
    await selection.apply(fake.call, "s1", logger);
    expect(fake.calls).toEqual([]);
  });
});

describe("SelectionKeeper.selectMode", () => {
  it("refuses modes the agent offers none of", () => {
    const selection = keeper();
    expect(() => selection.selectMode({ level: "strict", sessionModes: ["yolo"] })).toThrow(
      ValidationError,
    );
    expect(selection.level).toBe("strict");
  });

  it("applies a mode the agent offers and reports the new permission level", async () => {
    const selection = keeper();
    const fake = agent();
    selection.selectMode({ level: "strict", sessionModes: ["plan"] });
    await selection.apply(fake.call, "s1", logger);
    expect(fake.calls).toEqual([{ configId: "mode", value: "plan" }]);
  });
});

describe("SelectionKeeper.apply", () => {
  it("returns to the last accepted selection when the agent refuses a change", async () => {
    const selection = keeper();
    const refusing = async (): Promise<unknown> => {
      throw new Error("agent said no");
    };
    selection.selectModel({ model: "gemini-4-carbon", effort: "high" });
    await expect(selection.apply(refusing, "s1", logger)).rejects.toThrow("agent said no");

    const fake = agent();
    await selection.apply(fake.call, "s1", logger);
    expect(fake.calls).toEqual([]);
    expect(selection.config.model?.current).toBe("gemini-4-neon");
  });

  it("puts the agent back when a change failed part-way", async () => {
    const selection = keeper();
    const fake = agent({
      hold: async (call) => {
        if (call.configId === "thought_level") throw new Error("effort refused");
      },
    });
    selection.selectModel({ model: "gemini-4-carbon", effort: "low" });
    await expect(selection.apply(fake.call, "s1", logger)).rejects.toThrow("effort refused");
    expect(selection.config.model?.current).toBe("gemini-4-carbon");

    const healthy = agent();
    healthy.state.model = "gemini-4-carbon";
    await selection.apply(healthy.call, "s1", logger);
    expect(healthy.calls).toEqual([{ configId: "model", value: "gemini-4-neon" }]);
    expect(selection.config.model?.current).toBe("gemini-4-neon");
  });

  it("applies a selection made while the previous one is still being sent", async () => {
    const selection = keeper();
    const held = gate();
    const fake = agent({
      hold: async (call) => {
        if (call.value === "gemini-4-carbon") await held.promise;
      },
    });
    selection.selectModel({ model: "gemini-4-carbon", effort: "high" });
    const first = selection.apply(fake.call, "s1", logger);
    await fake.entered;
    selection.selectModel({ model: "claude-sonnet-5-5", effort: "high" });
    held.open();
    await first;

    expect(fake.state.model).toBe("claude-sonnet-5-5");
    expect(selection.config.model?.current).toBe("claude-sonnet-5-5");
    expect(fake.calls.map((call) => call.value)).toEqual(["gemini-4-carbon", "claude-sonnet-5-5"]);
  });

  it("sends the calls of two overlapping applies once, in order", async () => {
    const selection = keeper();
    const fake = agent();
    selection.selectModel({ model: "gemini-4-carbon", effort: "high" });
    const both = [
      selection.apply(fake.call, "s1", logger),
      selection.apply(fake.call, "s1", logger),
    ];
    await Promise.all(both);
    expect(fake.calls).toEqual([{ configId: "model", value: "gemini-4-carbon" }]);
  });

  it("keeps a selection made during a failing apply and sends it next time", async () => {
    const selection = keeper();
    const held = gate();
    const stuck = agent({ hold: () => held.promise });
    selection.selectModel({ model: "gemini-4-carbon", effort: "high" });
    const first = selection.apply(stuck.call, "s1", logger);
    first.catch(() => undefined);
    await stuck.entered;
    selection.selectModel({ model: "claude-sonnet-5-5", effort: "high" });
    held.fail(new Error("agent said no"));
    await expect(first).rejects.toThrow("agent said no");

    const fake = agent();
    await selection.apply(fake.call, "s1", logger);
    expect(fake.calls).toEqual([{ configId: "model", value: "claude-sonnet-5-5" }]);
  });

  it("applies the whole stored selection on the first apply when the session starts dirty", async () => {
    const selection = keeper({ dirty: true });
    const fake = agent();
    selection.selectModel({ model: "claude-sonnet-5-5", effort: "low" });
    await selection.apply(fake.call, "s1", logger);
    expect(fake.calls).toEqual([
      { configId: "model", value: "claude-sonnet-5-5" },
      { configId: "thought_level", value: "low" },
    ]);
  });
});

describe("SelectionKeeper.observe", () => {
  it("learns a mode the agent switched to itself, so the next apply sets it back", async () => {
    const selection = keeper();
    selection.observe({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
    expect(selection.config.mode?.current).toBe("plan");

    selection.selectMode({ level: "strict", sessionModes: ["default"] });
    const fake = agent();
    await selection.apply(fake.call, "s1", logger);
    expect(fake.calls).toEqual([{ configId: "mode", value: "default" }]);
  });

  it("takes in a full config_option_update", () => {
    const selection = keeper();
    selection.observe({
      sessionUpdate: "config_option_update",
      configOptions: configOptions({ model: "claude-sonnet-5-5", effort: "low", mode: "plan" }),
    });
    expect(selection.config.model?.current).toBe("claude-sonnet-5-5");
    expect(selection.config.effort?.current).toBe("low");
    expect(selection.config.mode?.current).toBe("plan");
  });

  it("skips a malformed update and kinds it does not use", () => {
    const selection = keeper();
    selection.observe({ sessionUpdate: "config_option_update", configOptions: "nope" });
    selection.observe({ sessionUpdate: "current_mode_update" });
    selection.observe({ sessionUpdate: "usage_update", used: 1 });
    expect(selection.config).toEqual(startingConfig());
  });

  it("ignores an update that trails a call in flight, because the answers are newer", async () => {
    const selection = keeper();
    const held = gate();
    const fake = agent({ hold: () => held.promise });
    selection.selectModel({ model: "gemini-4-carbon", effort: "high" });
    const running = selection.apply(fake.call, "s1", logger);
    await fake.entered;
    selection.observe({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
    held.open();
    await running;
    expect(selection.config.mode?.current).toBe("default");
  });
});

describe("SelectionKeeper that confirms its selection", () => {
  it("sends the model and the mode on the first apply even though the agent already reports them", async () => {
    const selection = keeper({ dirty: true, confirm: true });
    const fake = agent();
    await selection.apply(fake.call, "s1", logger);
    expect(fake.calls).toEqual([
      { configId: "model", value: "gemini-4-neon" },
      { configId: "mode", value: "default" },
    ]);
  });

  it("does not send them again when nothing changed since", async () => {
    const selection = keeper({ dirty: true, confirm: true });
    const fake = agent();
    await selection.apply(fake.call, "s1", logger);
    await selection.apply(fake.call, "s1", logger);
    expect(fake.calls).toHaveLength(2);
  });

  it("leaves a keeper that does not confirm alone when the agent already matches", async () => {
    const selection = keeper({ dirty: true });
    const fake = agent();
    await selection.apply(fake.call, "s1", logger);
    expect(fake.calls).toEqual([]);
  });
});

describe("applySelection", () => {
  it("with confirm, sends the model and then the mode once each when the agent already matches", async () => {
    const fake = agent();
    const result = await applySelection(
      fake.call,
      "s1",
      startingConfig(),
      { model: { model: "gemini-4-neon", effort: "high" }, sessionModes: ["default"] },
      logger,
      undefined,
      true,
    );
    expect(fake.calls).toEqual([
      { configId: "model", value: "gemini-4-neon" },
      { configId: "mode", value: "default" },
    ]);
    expect(result.model?.current).toBe("gemini-4-neon");
    expect(result.mode?.current).toBe("default");
  });

  it("with confirm, still only sends the mode the agent does not report, plus the model", async () => {
    const fake = agent();
    await applySelection(
      fake.call,
      "s1",
      startingConfig(),
      { model: { model: "gemini-4-neon", effort: "high" }, sessionModes: ["plan"] },
      logger,
      undefined,
      true,
    );
    expect(fake.calls).toEqual([
      { configId: "model", value: "gemini-4-neon" },
      { configId: "mode", value: "plan" },
    ]);
  });

  it("with confirm, sends no mode when the selection names none", async () => {
    const fake = agent();
    await applySelection(
      fake.call,
      "s1",
      startingConfig(),
      { model: { model: "gemini-4-neon", effort: "high" }, sessionModes: null },
      logger,
      undefined,
      true,
    );
    expect(fake.calls).toEqual([{ configId: "model", value: "gemini-4-neon" }]);
  });

  it("without confirm, sends nothing when the agent already matches", async () => {
    const fake = agent();
    await applySelection(
      fake.call,
      "s1",
      startingConfig(),
      { model: { model: "gemini-4-neon", effort: "high" }, sessionModes: ["default"] },
      logger,
    );
    expect(fake.calls).toEqual([]);
  });

  it("stops, with a warning, when the agent does not apply a change", async () => {
    const { logger: quiet, entries } = recordingLogger();
    const calls: string[] = [];
    const stubborn = (method: string, params: unknown) => {
      calls.push(`${method} ${JSON.stringify(params)}`);
      return Promise.resolve({ configOptions: configOptions(START) });
    };
    const result = await applySelection(
      stubborn,
      "s1",
      startingConfig(),
      { model: { model: "claude-sonnet-5-5" }, sessionModes: null },
      quiet,
    );
    expect(calls).toHaveLength(1);
    expect(result.model?.current).toBe("gemini-4-neon");
    expect(entries.map((entry) => entry.message)).toEqual(["the agent did not apply a setting"]);
  });

  it("records a legacy change locally because set_model answers with an empty result", async () => {
    const config = parseSessionConfig(
      SessionSetupSchema.parse({
        models: { currentModelId: "a", availableModels: [{ modelId: "a" }, { modelId: "b" }] },
      }),
    );
    const result = await applySelection(
      () => Promise.resolve({}),
      "s1",
      config,
      { model: { model: "b" }, sessionModes: null },
      logger,
    );
    expect(result.model?.current).toBe("b");
    expect(withCurrent(config, "model", "b")).toEqual(result);
  });

  it("reports each completed call, so a later failure leaves the earlier ones visible", async () => {
    const steps: string[] = [];
    const fake = agent({
      hold: async (call) => {
        if (call.configId === "thought_level") throw new Error("effort refused");
      },
    });
    await expect(
      applySelection(
        fake.call,
        "s1",
        startingConfig(),
        { model: { model: "gemini-4-carbon", effort: "low" }, sessionModes: null },
        logger,
        (config) => steps.push(config.model?.current ?? "?"),
      ),
    ).rejects.toThrow("effort refused");
    expect(steps).toEqual(["gemini-4-carbon"]);
  });
});
