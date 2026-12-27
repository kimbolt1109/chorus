import { describe, expect, it } from "vitest";

import { claudeFailure, controlFailure, redactDiagnostic, resultFailure } from "./claudeFailure.js";
import { usageTime } from "./claudeUsage.js";

describe("Claude diagnostics", () => {
  it("redacts authorization headers, token formats, assignments and JSON credential values", () => {
    const diagnostic = [
      "Authorization: Bearer demo-auth",
      "X-Api-Key: api-header",
      "ANTHROPIC_API_KEY=sk-ant-demo",
      "Authorization=Bearer inline-auth",
      "client_secret='hidden secret' password=tiny",
      'response {"credentials":{"apiKey":"hidden-value"},"refreshToken":"hidden-token","nested":{"password":"hidden-password"}}',
      "Returned sk-ant-a-secret-value and Bearer other-auth",
      "interface Login { password: string; }",
    ].join("\r\n");
    const redacted = redactDiagnostic(diagnostic);
    expect(redacted).toBe(
      [
        "Authorization: [redacted]",
        "X-Api-Key: [redacted]",
        "ANTHROPIC_API_KEY=[redacted]",
        "Authorization=[redacted]",
        "client_secret=[redacted] password=[redacted]",
        'response {"credentials":{"apiKey":"[redacted]"},"refreshToken":"[redacted]","nested":{"password":"[redacted]"}}',
        "Returned [redacted] and Bearer [redacted]",
        "interface Login { password: string; }",
      ].join("\r\n"),
    );
    expect(redactDiagnostic(redacted)).toBe(redacted);
    expect(claudeFailure("transport_error", diagnostic).message).toBe(redacted);
    expect(claudeFailure("transport_error", "x".repeat(5000)).message).toHaveLength(4096);
  });

  it("preserves token counters and redacts whole credential key words", () => {
    expect(
      redactDiagnostic(
        '{"input_tokens":12,"max_tokens":64,"access_token":"x","myAPIKey":"y"} max_tokens=64 access_token=z',
      ),
    ).toBe(
      '{"input_tokens":12,"max_tokens":64,"access_token":"[redacted]","myAPIKey":"[redacted]"} max_tokens=64 access_token=[redacted]',
    );
    expect(redactDiagnostic("url=https://example.invalid?access_token=x&max_tokens=64")).toBe(
      "url=https://example.invalid?access_token=[redacted]&max_tokens=64",
    );
  });

  it.each([500, 502, 503, 504, 529])(
    "marks an outage, status %i, as worth trying again",
    (status) => {
      const failure = resultFailure({ subtype: "success", api_error_status: status });
      expect(failure).toMatchObject({ class: "provider_error", retryable: true, outage: true });
    },
  );

  it.each([400, 402, 413, 501])("does not try again after status %i", (status) => {
    const failure = resultFailure({ subtype: "success", api_error_status: status });
    expect(failure).toMatchObject({ class: "provider_error", retryable: false });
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
