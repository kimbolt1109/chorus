import { describe, expect, it } from "vitest";

import {
  claudeFailure,
  controlFailure,
  parseWireLine,
  readInitialization,
  resultFailure,
  safeText,
  textPreview,
  usageTime,
  wireObject,
  wireObjects,
  wireString,
} from "./claudeWire.js";

describe("Claude wire fields", () => {
  it("accepts JSON objects and ignores malformed lines and incompatible fields", () => {
    expect(parseWireLine('{"text":"hello\u2028world"}')).toEqual({ text: "hello\u2028world" });
    expect(parseWireLine("{not JSON")).toBeUndefined();
    expect(parseWireLine("[]")).toBeUndefined();
    expect(wireObject(null)).toBeUndefined();
    expect(wireObjects([null, [], { ok: true }, "sample"])).toEqual([{ ok: true }]);
    expect(wireString("")).toBeUndefined();
  });

  it("redacts credential fields and authorization headers in text and structured previews", () => {
    expect(safeText("Authorization: Bearer demo-auth\r\nANTHROPIC_API_KEY=sk-ant-demo")).toBe(
      "Authorization: [redacted]\r\nANTHROPIC_API_KEY=[redacted]",
    );
    expect(
      textPreview({
        cmd: "hello",
        credentials: { apiKey: "hidden-value" },
        token: "hidden-token",
        nested: { password: "hidden-password" },
      }),
    ).not.toMatch(/hidden|demo-auth/);
    expect(textPreview({ cmd: "hello", text: "sk-ant-a-secret-value" })).toContain("[redacted]");
    expect(claudeFailure("transport_error", "x".repeat(5000)).message).toHaveLength(4096);
  });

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
          info: { id: "haiku", label: "Haiku", quotaPool: null, efforts: ["low"] },
          resolved: "claude-haiku-test",
        },
      ],
    });
  });

  it("classifies control errors and uses the API status in successful result envelopes", () => {
    expect(
      controlFailure({ error_code: "bypass_not_launched", error: "Mode unavailable" }),
    ).toMatchObject({
      code: "provider",
      failure: { class: "permission_error", code: "bypass_not_launched" },
    });
    expect(resultFailure({ subtype: "success", is_error: false })).toBeUndefined();
    expect(resultFailure({ subtype: "success", api_error_status: 529 })).toMatchObject({
      class: "provider_error",
      retryable: true,
    });
    expect(resultFailure({ subtype: "success", terminal_reason: "prompt_too_long" })).toMatchObject(
      { class: "provider_error" },
    );
    expect(
      resultFailure({
        subtype: "success",
        api_error_status: 429,
        resets_at: "2026-12-06T08:00:00+09:00",
      }),
    ).toMatchObject({
      class: "usage_limit",
      resetsAt: "2026-12-05T23:00:00.000Z",
    });
    expect(usageTime(0)).toBe("1970-01-01T00:00:00.000Z");
    expect(usageTime("unparseable")).toBeUndefined();
  });
});
