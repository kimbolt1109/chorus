import { describe, expect, it } from "vitest";

import { BackendDraftSchema, BackendRpc, BackendViewSchema } from "./backendContract.js";

const draft = {
  name: "GLM",
  baseUrl: "https://api.example.com/anthropic",
  modelName: "glm-example",
  authToken: "made-up-token",
  maxContextLength: 200000,
};

describe("backend contract", () => {
  it("accepts a draft with one tool option", () => {
    expect(BackendDraftSchema.parse({ ...draft, claudeAuthMode: "api_key" }).claudeAuthMode).toBe(
      "api_key",
    );
  });

  it("accepts an empty token, which keeps the stored one when editing", () => {
    expect(BackendDraftSchema.parse({ ...draft, authToken: "" }).authToken).toBe("");
  });

  it("rejects a draft without a name or with an unknown option value", () => {
    expect(BackendDraftSchema.safeParse({ ...draft, name: "" }).success).toBe(false);
    expect(BackendDraftSchema.safeParse({ ...draft, codexWireApi: "soap" }).success).toBe(false);
  });

  it("has no unmasked token field in what clients see", () => {
    expect(Object.keys(BackendViewSchema.shape)).not.toContain("authToken");
    expect(Object.keys(BackendViewSchema.shape)).toContain("authTokenMasked");
  });

  it("only the reveal method returns a token", () => {
    const withToken = Object.entries(BackendRpc)
      .filter(([, [, result]]) => "authToken" in result.shape)
      .map(([name]) => name);
    expect(withToken).toEqual(["backends.reveal"]);
  });
});
