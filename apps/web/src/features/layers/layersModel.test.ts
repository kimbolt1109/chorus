import type { LayerStatus, OrchestrationTopologySnapshot } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { violationHeadline } from "./handoffLabels";
import { countOf, layerNumber, layersMode, orderedLayers } from "./layersModel";

function snapshot(
  overrides: Partial<OrchestrationTopologySnapshot> = {},
): OrchestrationTopologySnapshot {
  return { layers: [], activeHandoffs: [], connectedConnectors: [], ...overrides };
}

describe("layersMode", () => {
  it("shows the off page as soon as preferences say GrokBot is off, before any reading", () => {
    expect(layersMode({ ready: true, grokBotEnabled: false, topology: null })).toBe("off");
  });

  it("keeps the off page when a stale reading still says on", () => {
    expect(layersMode({ ready: true, grokBotEnabled: false, topology: snapshot() })).toBe("off");
  });

  it("waits for a fresh reading after the switch is turned on, instead of showing the empty one", () => {
    const off = snapshot({ enabled: false });
    expect(layersMode({ ready: true, grokBotEnabled: true, topology: off })).toBe("loading");
  });

  it("treats a missing enabled flag as on", () => {
    expect(layersMode({ ready: true, grokBotEnabled: true, topology: snapshot() })).toBe("on");
    expect(
      layersMode({ ready: true, grokBotEnabled: true, topology: snapshot({ enabled: true }) }),
    ).toBe("on");
  });

  it("loads until the first reading arrives", () => {
    expect(layersMode({ ready: true, grokBotEnabled: true, topology: null })).toBe("loading");
    expect(layersMode({ ready: false, grokBotEnabled: true, topology: null })).toBe("loading");
  });

  it("trusts the server's off answer while preferences are still loading", () => {
    const off = snapshot({ enabled: false });
    expect(layersMode({ ready: false, grokBotEnabled: true, topology: off })).toBe("off");
  });
});

describe("orderedLayers", () => {
  it("puts the layers in pipeline order whatever order the server sent", () => {
    const status = (layer: LayerStatus["layer"]): LayerStatus => ({
      layer,
      label: layer,
      healthy: true,
      activeCount: 0,
      detail: "",
    });
    const sorted = orderedLayers([
      status("connector"),
      status("chief"),
      status("runtime"),
      status("specialist"),
    ]);
    expect(sorted.map((entry) => entry.layer)).toEqual([
      "chief",
      "specialist",
      "runtime",
      "connector",
    ]);
    expect(sorted.map((entry) => layerNumber(entry.layer))).toEqual([1, 2, 3, 4]);
  });
});

describe("countOf", () => {
  it("uses the singular for one and the plural otherwise", () => {
    expect(countOf(1, "path")).toBe("1 path");
    expect(countOf(0, "path")).toBe("0 paths");
    expect(countOf(1_200, "path")).toBe("1,200 paths");
    expect(countOf(2, "more path")).toBe("2 more paths");
  });
});

describe("violationHeadline", () => {
  it("says a clean handoff stayed inside its boundary", () => {
    expect(violationHeadline([])).toBe("Stayed inside its boundary");
  });

  it("counts the paths that went outside it", () => {
    expect(violationHeadline([{ path: "a.ts", reason: "forbidden" }])).toBe(
      "1 path outside the boundary",
    );
    expect(
      violationHeadline([
        { path: "a.ts", reason: "forbidden" },
        { path: "b.ts", reason: "read_only" },
      ]),
    ).toBe("2 paths outside the boundary");
  });
});
