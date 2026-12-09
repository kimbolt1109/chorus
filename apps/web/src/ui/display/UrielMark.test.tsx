import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { UrielMark } from "./UrielMark";

afterEach(cleanup);

describe("UrielMark", () => {
  it("is announced as Uriel unless it is decorative", () => {
    render(<UrielMark />);
    expect(screen.getByRole("img", { name: "Uriel" })).toBeTruthy();
    cleanup();
    const { container } = render(<UrielMark decorative />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("gives every copy its own gradients, so two marks on one page both paint", () => {
    const { container } = render(
      <>
        <UrielMark decorative />
        <UrielMark decorative />
      </>,
    );
    const ids = [...container.querySelectorAll("linearGradient, radialGradient")].map(
      (node) => node.id,
    );
    expect(ids).toHaveLength(8);
    expect(new Set(ids).size).toBe(8);
    for (const fill of [...container.querySelectorAll("[fill^='url(']")].map((node) =>
      node.getAttribute("fill"),
    )) {
      expect(ids).toContain(fill?.slice("url(#".length, -1));
    }
  });

  it("draws the flame larger at 32 px and below, as the small Windows icons do", () => {
    const { container } = render(
      <>
        <UrielMark size={28} decorative />
        <UrielMark size={64} decorative />
      </>,
    );
    const [small, large] = [...container.querySelectorAll("svg > g")];
    expect(small?.getAttribute("transform")).toContain("scale(1.14)");
    expect(large?.getAttribute("transform")).toBeNull();
  });

  it("draws the same flame as the app icon in public/uriel.svg", () => {
    const icon = readFileSync(join(process.cwd(), "public", "uriel.svg"), "utf8");
    const { container } = render(<UrielMark size={64} decorative />);
    for (const path of container.querySelectorAll("path")) {
      expect(icon).toContain(`d="${path.getAttribute("d") ?? "missing"}"`);
    }
  });
});
