import { describe, expect, it } from "vitest";

import { buildGreeting, InvalidNameError } from "./greeting.js";

describe("buildGreeting", () => {
  it("greets a person by name", () => {
    expect(buildGreeting("Ada")).toBe("Hello, Ada!");
  });

  it("trims surrounding whitespace before greeting", () => {
    expect(buildGreeting("  Ada  ")).toBe("Hello, Ada!");
  });

  it("throws InvalidNameError for an empty name", () => {
    expect(() => buildGreeting("")).toThrow(InvalidNameError);
  });

  it("throws InvalidNameError for a whitespace-only name", () => {
    expect(() => buildGreeting("   ")).toThrow(InvalidNameError);
  });
});
