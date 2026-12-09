import { describe, expect, it } from "vitest";

import { panelPosition } from "./panelPosition";

const viewport = { width: 1280, height: 800 };

describe("panelPosition", () => {
  it("opens above a trigger near the bottom when above is preferred", () => {
    const placed = panelPosition({ left: 100, top: 700, bottom: 732 }, viewport, "above");
    expect(placed.side).toBe("above");
    expect(placed.bottom).toBe(800 - 700 + 8);
    expect(placed.top).toBeUndefined();
    expect(placed.maxHeight).toBe(440);
  });

  it("flips below when the preferred side is cramped and the other has more room", () => {
    const placed = panelPosition({ left: 100, top: 90, bottom: 122 }, viewport, "above");
    expect(placed.side).toBe("below");
    expect(placed.top).toBe(122 + 8);
  });

  it("stays on a cramped preferred side when the other is no roomier", () => {
    const short = { width: 1280, height: 300 };
    const placed = panelPosition({ left: 10, top: 200, bottom: 232 }, short, "above");
    expect(placed.side).toBe("above");
    expect(placed.maxHeight).toBe(200);
  });

  it("keeps the panel inside the viewport sideways and narrows it on a small screen", () => {
    const wide = panelPosition({ left: 1200, top: 100, bottom: 132 }, viewport, "below");
    expect(wide.left + wide.width).toBeLessThanOrEqual(1280 - 12);
    const phone = panelPosition(
      { left: 200, top: 100, bottom: 132 },
      { width: 390, height: 800 },
      "below",
    );
    expect(phone.width).toBe(390 - 24);
    expect(phone.left).toBe(12);
  });
});
