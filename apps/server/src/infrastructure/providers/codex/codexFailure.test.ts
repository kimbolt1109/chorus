import { describe, expect, it } from "vitest";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";

import { codexFailure, redactText, resetTime, safePreview } from "./codexFailure.js";

describe("Codex failure and credential redaction", () => {
  it("strips tracing escapes and redacts authorization, cookies and command options", () => {
    const input =
      "\x1b[31mERROR\x1b[0m\nAuthorization: Bearer opaque-auth\nCookie: opaque-cookie; session=opaque-session\ncodex --api-key opaque-key\nOPENAI_API_KEY=sk-private-example";
    const safe = redactText(input);
    expect(safe).toContain("ERROR\nAuthorization: [redacted]");
    expect(safe).not.toMatch(/opaque-|sk-private|\[31m/);
  });

  it("removes structured credential values before previewing tool payloads", () => {
    const safe = safePreview({
      name: "test",
      data: [{ refreshToken: "private-refresh", Authorization: { Bearer: "private-auth" } }],
    });
    expect(safe).toContain('"name":"test"');
    expect(safe).not.toMatch(/private-refresh|private-auth/);
    expect(safePreview("x".repeat(18_000))).toHaveLength(16_384);
  });

  it("classifies usage limits and retains the known reset time", () => {
    const reset = "2026-12-05T17:28:47.000Z";
    expect(
      codexFailure({ message: "Try again", codexErrorInfo: "usageLimitExceeded" }, reset),
    ).toMatchObject({ class: "usage_limit", retryable: true, resetsAt: reset });
    const rpc = new JsonRpcError(-32600, "Request rejected", {
      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } },
      resetsAt: 1796491727,
    });
    expect(codexFailure(rpc)).toMatchObject({
      class: "usage_limit",
      retryable: true,
      resetsAt: reset,
    });
    expect(codexFailure({ message: "Other", codexErrorInfo: {} }).class).toBe("provider_error");
  });

  it("caps provider messages and classifies a missing rollout or expired login", () => {
    expect(codexFailure(new JsonRpcError(-32600, "no rollout found for thread id abc")).class).toBe(
      "validation_error",
    );
    expect(codexFailure({ message: "Sign-in needed", codexErrorInfo: "unauthorized" }).class).toBe(
      "auth",
    );
    const failure = codexFailure(new Error(`access_token=private-value ${"x".repeat(5000)}`));
    expect(failure.message).toHaveLength(4096);
    expect(failure.message).not.toContain("private-value");
  });

  it("accepts an epoch in seconds or an ISO time and ignores invalid reset times", () => {
    expect(resetTime(1796491727)).toBe("2026-12-05T17:28:47.000Z");
    expect(resetTime("2026-12-05T17:28:47Z")).toBe("2026-12-05T17:28:47.000Z");
    expect(resetTime(Infinity)).toBeUndefined();
    expect(resetTime("soon")).toBeUndefined();
  });
});
