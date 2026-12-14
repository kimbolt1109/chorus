import type { ModelSelection } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { performHandshake, type RequestFn } from "./acpHandshake.js";
import { opencodeFlavor } from "./opencodeFlavor.js";
import { recordingLogger } from "@tests/support/loggers.js";

const MUSE = "opencode-go/muse-ember-1.1-free";
const PLAIN = "opencode-go/longcat-2.5";
const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max", "default"];

function session(levels: string[] = LEVELS, ignoreEffort = false) {
  const { logger } = recordingLogger();
  const sent: string[] = [];
  const state = { model: MUSE, mode: "build", effort: "default" };
  function config() {
    const option = (id: keyof typeof state, choices: string[]) => ({
      id,
      category: id === "effort" ? "thought_level" : id,
      currentValue: state[id],
      options: choices.map((value) => ({ value })),
    });
    return {
      configOptions: [
        option("model", [MUSE, PLAIN]),
        ...(state.model === PLAIN ? [] : [option("effort", levels)]),
        option("mode", ["build", "plan"]),
      ],
    };
  }
  const request: RequestFn = async (method, params) => {
    if (method === "initialize") return { agentInfo: { name: "OpenCode", version: "2.5.1" } };
    if (method === "session/new") return { sessionId: "s", ...config() };
    if (method !== "session/set_config_option") throw new Error(method);
    const { configId, value } = params as { configId: keyof typeof state; value: string };
    sent.push(`${configId}=${value}`);
    if (configId === "model" && value !== state.model) state.effort = "default";
    if (configId !== "effort" || !ignoreEffort) state[configId] = value;
    return config();
  };
  const open = (model: ModelSelection) =>
    performHandshake({
      request,
      flavor: opencodeFlavor,
      options: { cwd: "/work", model, mode: "plan" },
      mapping: { level: "read-only", sessionModes: ["plan"], readOnly: true },
      profileId: "opencode",
      startupMs: 1000,
      requestMs: 1000,
      log: logger,
    });
  return {
    open,
    sent,
    logger,
    call: (method: string, params: unknown) => request(method, params, 1000),
  };
}

describe("OpenCode effort selection", () => {
  it("applies native Max before Plan and can clear it on the same model", async () => {
    const agent = session();
    const { selection } = await agent.open({ model: MUSE, effort: "max" });
    expect(agent.sent).toEqual([`model=${MUSE}`, "effort=max", "mode=plan"]);
    selection.selectModel({ model: MUSE });
    await selection.apply(agent.call, "s", agent.logger);
    expect(agent.sent).toContain("effort=default");
    expect(selection.config.effort?.current).toBe("default");
  });

  it("drops the old levels when the selected model has no effort control", async () => {
    const agent = session();
    const { selection } = await agent.open({ model: MUSE, effort: "high" });
    selection.selectModel({ model: PLAIN });
    await selection.apply(agent.call, "s", agent.logger);
    expect(selection.config.effort).toBeNull();
    selection.selectModel({ model: MUSE, effort: "low" });
    await selection.apply(agent.call, "s", agent.logger);
    expect(selection.config.effort?.current).toBe("low");
  });

  it("rejects a stale choice instead of running a lower effort", async () => {
    const agent = session(["high", "xhigh", "default"]);
    await expect(agent.open({ model: MUSE, effort: "max" })).rejects.toThrow(/effort/i);
    expect(agent.sent).toEqual([`model=${MUSE}`]);
  });

  it("does not send effort to a model that omits the control", async () => {
    const agent = session();
    await expect(agent.open({ model: PLAIN, effort: "high" })).rejects.toThrow(/effort/i);
    expect(agent.sent).toEqual([`model=${PLAIN}`]);
  });

  it("does not report a ready session when OpenCode ignores an explicit choice", async () => {
    const agent = session(LEVELS, true);
    await expect(agent.open({ model: MUSE, effort: "low" })).rejects.toThrow(/effort/i);
  });
});
