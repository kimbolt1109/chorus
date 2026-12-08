import { describe, expect, it } from "vitest";

import {
  DOT_SPRITES,
  DOT_SPRITE_GRID_SIZE,
  DOT_SPRITE_IDS,
  dotSpriteForProfile,
  dotSpritePoints,
  renderDotSpriteBraille,
  renderDotSpriteInline,
  resolveDotSpriteId,
} from "./dotSprites.js";

describe("dotSprites", () => {
  it("defines a valid 7x7 dot grid with unique silhouettes for every sprite", () => {
    const signatures = new Set<string>();
    for (const id of DOT_SPRITE_IDS) {
      const spec = DOT_SPRITES[id];
      expect(spec.id).toBe(id);
      expect(spec.grid).toHaveLength(DOT_SPRITE_GRID_SIZE);
      for (const row of spec.grid) {
        expect(row).toHaveLength(DOT_SPRITE_GRID_SIZE);
        expect(row).toMatch(/^[.#o*]+$/);
      }
      const sig = spec.grid.join("\n");
      expect(signatures.has(sig), `duplicate dot sprite grid for ${id}`).toBe(false);
      signatures.add(sig);
    }
  });

  it("produces non-empty SVG dot points with eyes for every character", () => {
    for (const id of DOT_SPRITE_IDS) {
      const points = dotSpritePoints(id);
      expect(points.length).toBeGreaterThan(8);
      expect(points.some((p) => p.kind === "eye")).toBe(true);
      for (const p of points) {
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThan(DOT_SPRITE_GRID_SIZE);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThan(DOT_SPRITE_GRID_SIZE);
      }
    }
  });

  it("marks eyes as accent and adds a notification pip in needs_you state", () => {
    const idle = dotSpritePoints("claude", "idle");
    const needsYou = dotSpritePoints("claude", "needs_you");
    expect(idle.some((p) => p.x === 6 && p.y === 0)).toBe(false);
    expect(needsYou.some((p) => p.x === 6 && p.y === 0 && p.kind === "accent")).toBe(true);
    expect(needsYou.some((p) => p.kind === "eye")).toBe(false);
  });

  it("resolves provider profiles to their distinct dot sprites without initials", () => {
    expect(resolveDotSpriteId("claude")).toBe("claude");
    expect(resolveDotSpriteId("codex")).toBe("codex");
    expect(resolveDotSpriteId("acp", "agy")).toBe("agy");
    expect(resolveDotSpriteId("acp", "opencode")).toBe("opencode");
    expect(resolveDotSpriteId("acp", "generic", "qwen-main")).toBe("qwen");
    expect(resolveDotSpriteId("acp", "generic", "hermes-1")).toBe("hermes");
    expect(resolveDotSpriteId("acp", "generic", "other")).toBe("acp");
    expect(dotSpriteForProfile({ id: "opencode", kind: "acp", flavor: "opencode" }).sprite).toBe(
      "opencode",
    );
  });

  it("renders crisp 2x4 Unicode Braille characters for terminal UI display", () => {
    for (const id of DOT_SPRITE_IDS) {
      const [top, bottom] = renderDotSpriteBraille(id);
      expect(top).toHaveLength(4);
      expect(bottom).toHaveLength(4);
      for (const ch of top + bottom) {
        const code = ch.charCodeAt(0);
        expect(code).toBeGreaterThanOrEqual(0x2800);
        expect(code).toBeLessThanOrEqual(0x28ff);
      }
      expect(renderDotSpriteInline(id)).toBe(top);
    }
  });
});
