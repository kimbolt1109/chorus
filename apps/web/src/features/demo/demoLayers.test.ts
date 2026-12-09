import {
  DEFAULT_PREFERENCES,
  OrchestrationTopologySnapshotSchema,
  evaluateWriteBoundary,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "./demoData";
import { demoLayersCall } from "./demoLayers";

const on = DEFAULT_PREFERENCES;
const off = { ...DEFAULT_PREFERENCES, grokBotEnabled: false };

describe("demoLayersCall", () => {
  it("answers only orchestration.topology", () => {
    expect(demoLayersCall("usage.history", createDemoData().shell, on)).toBeUndefined();
  });

  it("answers a schema-valid snapshot with a live handoff and recent ones", () => {
    const topology = OrchestrationTopologySnapshotSchema.parse(
      demoLayersCall("orchestration.topology", createDemoData().shell, on),
    );
    expect(topology.enabled).toBe(true);
    expect(topology.layers.map((layer) => layer.layer)).toEqual([
      "chief",
      "specialist",
      "runtime",
      "connector",
    ]);
    expect(topology.activeHandoffs.length).toBeGreaterThan(0);
    expect(topology.connectedConnectors.some((connector) => !connector.connected)).toBe(true);
    expect(topology.connectedConnectors.some((connector) => connector.readOnlyCapable)).toBe(true);
  });

  it("shows one recent handoff that stayed inside its boundary and one that did not", () => {
    const topology = OrchestrationTopologySnapshotSchema.parse(
      demoLayersCall("orchestration.topology", createDemoData().shell, on),
    );
    const recent = topology.recentHandoffs ?? [];
    expect(recent.some((entry) => entry.violations.length === 0)).toBe(true);
    expect(recent.some((entry) => entry.violations.length > 0)).toBe(true);
  });

  it("records only violations the boundary policy would find", () => {
    const topology = OrchestrationTopologySnapshotSchema.parse(
      demoLayersCall("orchestration.topology", createDemoData().shell, on),
    );
    for (const entry of topology.recentHandoffs ?? []) {
      for (const violation of entry.violations) {
        expect(evaluateWriteBoundary(entry.handoff.writeBoundary, [violation.path])).toContainEqual(
          violation,
        );
      }
    }
  });

  it("answers empty lists and enabled false while GrokBot is off", () => {
    expect(demoLayersCall("orchestration.topology", createDemoData().shell, off)).toEqual({
      enabled: false,
      layers: [],
      activeHandoffs: [],
      recentHandoffs: [],
      connectedConnectors: [],
    });
  });

  it("keeps a handoff's start time between reads so its age grows", () => {
    const { shell } = createDemoData();
    const first = demoLayersCall("orchestration.topology", shell, on);
    const second = demoLayersCall("orchestration.topology", shell, on);
    expect(second?.activeHandoffs[0]?.createdAt).toBe(first?.activeHandoffs[0]?.createdAt);
  });
});
