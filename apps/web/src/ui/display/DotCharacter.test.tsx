import {
  DOT_SPRITES,
  DOT_SPRITE_GRID_SIZE,
  DOT_SPRITE_IDS,
  dotSpritePoints,
  type DotSpriteState,
} from "@chorus/core";
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { DotCharacter } from "./DotCharacter";

afterEach(cleanup);

const STATES: readonly DotSpriteState[] = [
  "idle",
  "thinking",
  "speaking",
  "needs_you",
  "done",
  "error",
];

describe("DotCharacter", () => {
  it.each(DOT_SPRITE_IDS)("renders the 7x7 dot-matrix SVG circles for %s", (sprite) => {
    const { container } = render(<DotCharacter sprite={sprite} />);
    const root = screen.getByRole("img", { name: DOT_SPRITES[sprite].label });
    expect(root.getAttribute("data-sprite")).toBe(sprite);
    expect(root.getAttribute("data-state")).toBe("idle");
    expect(root.textContent).toBe("");

    const circles = container.querySelectorAll("svg circle.dot-char__dot");
    const expectedPoints = dotSpritePoints(sprite, "idle");
    expect(circles).toHaveLength(expectedPoints.length);
    for (const circle of circles) {
      const cx = Number(circle.getAttribute("cx"));
      const cy = Number(circle.getAttribute("cy"));
      expect(cx).toBeGreaterThan(0);
      expect(cx).toBeLessThan(24);
      expect(cy).toBeGreaterThan(0);
      expect(cy).toBeLessThan(24);
    }
    expect(DOT_SPRITE_GRID_SIZE).toBe(7);
  });

  it.each(STATES)("applies state=%s and updates dot points accordingly", (state) => {
    const { container } = render(<DotCharacter sprite="claude" state={state} />);
    const root = screen.getByRole("img", { name: "Claude" });
    expect(root.getAttribute("data-state")).toBe(state);
    expect(container.querySelectorAll("svg circle")).toHaveLength(
      dotSpritePoints("claude", state).length,
    );
  });

  it("supports decorative mode and numeric or named sizes", () => {
    const { container } = render(<DotCharacter sprite="uriel" size={28} decorative />);
    expect(screen.queryByRole("img")).toBeNull();
    const root = container.querySelector<HTMLElement>(".dot-char");
    expect(root?.getAttribute("aria-hidden")).toBe("true");
    expect(root?.style.getPropertyValue("--dot-char-size")).toBe("28px");
    expect(root?.style.getPropertyValue("--dot-char-from")).toBe(DOT_SPRITES.uriel.gradient[0]);
    expect(root?.style.getPropertyValue("--dot-char-to")).toBe(DOT_SPRITES.uriel.gradient[1]);
  });

  it("moves as a whole, so a working character is one endless animation", () => {
    const cssPath = join(dirname(fileURLToPath(import.meta.url)), "DotCharacter.css");
    const css = readFileSync(cssPath, "utf8").replace(/\/\*.*?\*\//gs, "");
    const endless = [...css.matchAll(/([^{}]+)\{[^{}]*\binfinite\b[^{}]*\}/g)].flatMap((rule) =>
      rule[1]!.split(",").map((selector) => selector.trim()),
    );
    expect(endless).toEqual([
      '.dot-char[data-state="thinking"] .dot-char__svg',
      '.dot-char[data-state="speaking"] .dot-char__svg',
      '.dot-char[data-state="needs_you"] .dot-char__svg',
    ]);
  });

  it("honors prefers-reduced-motion in DotCharacter.css", () => {
    const cssPath = join(dirname(fileURLToPath(import.meta.url)), "DotCharacter.css");
    const css = readFileSync(cssPath, "utf8");
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    expect(css).toContain("animation: none");
  });
});
