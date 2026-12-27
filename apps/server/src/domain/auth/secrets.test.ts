import { describe, expect, it } from "vitest";

import { isSameSecret, sha256Digest } from "./secrets.js";

describe("secrets", () => {
  it("tells equal secrets from others, also of another length", () => {
    expect(isSameSecret("k".repeat(43), "k".repeat(43))).toBe(true);
    expect(isSameSecret("k".repeat(43), "k".repeat(42))).toBe(false);
    expect(isSameSecret("", "k")).toBe(false);
  });

  it("hashes text as UTF-8", () => {
    expect(sha256Digest("é").toString("hex")).toBe(
      "4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c",
    );
  });
});
