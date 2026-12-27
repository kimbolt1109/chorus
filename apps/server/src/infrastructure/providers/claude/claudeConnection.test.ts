import { describe, expect, it } from "vitest";

import { readInitialization } from "./claudeConnection.js";

describe("Claude initialization", () => {
  it("reads only the initialization fields safe to expose", () => {
    const account = { email: "account@example.invalid", apiKeySource: "none" };
    expect(
      readInitialization({
        claude_code_version: "2.1.337",
        current_permission_mode: "default",
        account,
        models: [
          {
            value: "haiku",
            displayName: "Haiku",
            resolvedModel: "claude-haiku-test",
            supportedEffortLevels: ["low", "unsupported"],
          },
          {},
        ],
      }),
    ).toEqual({
      version: "2.1.337",
      permissionMode: "default",
      sessionId: undefined,
      models: [
        {
          id: "haiku",
          label: "Haiku",
          quotaPool: null,
          efforts: ["low"],
          resolvedModel: "claude-haiku-test",
        },
      ],
    });
  });
});
