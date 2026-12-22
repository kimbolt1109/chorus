import { describe, expect, it } from "vitest";

import { createAnsiStyler, stripAnsi, visibleWidth } from "./ansi.js";
import { gradientMeter, gradientText, mixHex, sampleStops, shimmerText } from "./gradient.js";

const colour = createAnsiStyler(false);
const plain = createAnsiStyler(true);

describe("gradient", () => {
  it("mixes two colours and stops at either end", () => {
    expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mixHex("#000000", "#ffffff", 4)).toBe("#ffffff");
    expect(sampleStops(["#000000", "#ffffff", "#000000"], 0.5)).toBe("#ffffff");
  });

  it("colours text without changing its letters", () => {
    expect(stripAnsi(gradientText(colour, "URIEL", ["#000000", "#ffffff"]))).toBe("URIEL");
    expect(stripAnsi(shimmerText(colour, "Working", 3, "#000000", "#ffffff"))).toBe("Working");
    expect(gradientText(plain, "URIEL", ["#000000", "#ffffff"])).toBe("URIEL");
  });

  it("keeps a meter at its width and shows any use at all", () => {
    for (const ratio of [0, 0.01, 0.5, 1, 7]) {
      expect(visibleWidth(gradientMeter(colour, ratio, 12, ["#ffffff"], "#000000"))).toBe(12);
    }
    expect(gradientMeter(plain, 0.001, 4, ["#ffffff"], "#000000")).toBe("█░░░");
    expect(gradientMeter(plain, 0, 4, ["#ffffff"], "#000000")).toBe("░░░░");
  });
});
